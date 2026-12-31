import type {
	LifecycleEvent,
	RunFinishedNotice,
	SecretNeededNotice,
	SupportBundleReceipt,
} from "./bridgeContract";
import { contentDispositionFilename, failureMessage } from "./bridgeWeb";
import { normalizeLifecycleEvent } from "./capabilities";
import { parseHttpUrl } from "./lib/httpUrl";
import { tauriInvoke, tauriListen } from "./tauriIpc";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export async function listenNativeLifecycle(
	handler: (event: LifecycleEvent) => void,
): Promise<() => void> {
	await tauriInvoke<unknown>("subscribe_lifecycle");
	return await tauriListen<unknown>("lifecycle-event", (payload) => {
		const event = normalizeLifecycleEvent(payload);
		if (event !== null) handler(event);
	});
}

export async function listenNativeBack(handler: () => void): Promise<() => void> {
	const stopBack = await tauriListen<unknown>("back", () => handler());
	const stopNavBack = await tauriListen<unknown>("navigation-back", () => handler());
	return () => {
		stopBack();
		stopNavBack();
	};
}

async function notificationPermission(): Promise<boolean> {
	try {
		const granted = await tauriInvoke<boolean | null>(
			"plugin:notification|is_permission_granted",
		);
		if (granted === true) return true;
		if (granted === false) return false;
	} catch {
		// Fall back to the webview Notification API and the raw plugin command.
	}
	try {
		if (
			typeof Notification !== "undefined" &&
			typeof Notification.requestPermission === "function"
		) {
			const result = await Notification.requestPermission();
			if (result === "granted") return true;
			if (result === "denied") return false;
		}
	} catch {
		// Refusal is tolerated; no notification is shown.
	}
	try {
		const state = await tauriInvoke<unknown>("plugin:notification|request_permission");
		return state === "granted" || state === true;
	} catch {
		return false;
	}
}

export async function notifyNativeRunFinished(run: RunFinishedNotice): Promise<void> {
	if (!(await notificationPermission())) return;
	const args: Record<string, unknown> = {
		workspace: run.workspace,
		conversation: run.conversation,
		sessionTitle: run.sessionTitle,
		outcome: run.outcome,
	};
	if (run.durationSeconds !== undefined && Number.isFinite(run.durationSeconds)) {
		args.durationSeconds = Math.max(0, Math.round(run.durationSeconds));
	}
	try {
		await tauriInvoke<unknown>("notify_run_finished", args);
	} catch {
		// A refused or failed local notification must not break the console.
	}
}

export async function notifyNativeSecretNeeded(notice: SecretNeededNotice): Promise<void> {
	if (!(await notificationPermission())) return;
	try {
		await tauriInvoke<unknown>("notify_secret_needed", {
			workspace: notice.workspace,
			conversation: notice.conversation,
			sessionTitle: notice.sessionTitle,
		});
	} catch {
		// A refused or failed local notification must not break the console.
	}
}

export async function downloadSupportBundleViaWebview(
	workspace: string,
): Promise<SupportBundleReceipt> {
	const response = await fetch(
		`/api/workspaces/${encodeURIComponent(workspace)}/support/bundle`,
		{ method: "GET", credentials: "include" },
	);
	if (!response.ok) throw new Error(await failureMessage(response));
	const disposition = response.headers.get("content-disposition") ?? "";
	const filename =
		contentDispositionFilename(disposition) ?? `acornd-support-${workspace}.tar.gz`;
	const buffer = await response.arrayBuffer();
	const raw = await tauriInvoke<unknown>("download_workspace_support", {
		workspace,
		filename,
		bytes: Array.from(new Uint8Array(buffer)),
	});
	if (isRecord(raw) && raw.kind === "shared") return { kind: "shared" };
	if (isRecord(raw) && typeof raw.path === "string" && raw.path !== "") {
		return { path: raw.path };
	}
	throw new Error("share sheet: invalid bundle receipt");
}

export async function openNativeUrl(url: string): Promise<void> {
	const parsed = parseHttpUrl(url);
	if (!parsed.ok) throw new Error(parsed.error);
	await tauriInvoke<unknown>("open_url", { url: parsed.url.href });
}
