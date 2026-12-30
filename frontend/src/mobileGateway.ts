import { tauriInvoke } from "./tauriIpc";

export type MobileGatewayOrigin = { ok: true; origin: string } | { ok: false; error: string };

/** How long the bundled page waits for a saved gateway to answer before showing Retry. */
export const MOBILE_GATEWAY_PROBE_TIMEOUT_MS = 8_000;

/** Validate the mobile gateway address and return its https origin, matching core's rules. */
export function normalizeGatewayOrigin(input: string): MobileGatewayOrigin {
	const trimmed = input.trim();
	if (trimmed === "") return { ok: false, error: "Gateway address is required" };
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return { ok: false, error: "Gateway address must start with https://" };
	}
	if (url.protocol !== "https:") {
		return { ok: false, error: "Gateway address must use https://" };
	}
	if (url.hostname === "") return { ok: false, error: "Gateway address needs a host" };
	if (url.username !== "" || url.password !== "") {
		return { ok: false, error: "Gateway address must not include a username or password" };
	}
	if (url.search !== "" || url.hash !== "") {
		return { ok: false, error: "Gateway address must not include a query or fragment" };
	}
	if (url.pathname !== "/" && url.pathname !== "") {
		return { ok: false, error: "Gateway address must not include a path" };
	}
	return { ok: true, origin: url.origin };
}

/** The root URL the main webview opens for a normalized gateway origin. */
export function gatewayStartUrl(origin: string): string {
	return `${origin}/`;
}

/** One gateway the app keeps (ADR 0048). An empty name means the view shows the host. */
export interface SavedGateway {
	origin: string;
	name: string;
}

/** The app's saved gateways and the origin a cold start opens. */
export interface SavedGateways {
	gateways: SavedGateway[];
	active: string | null;
}

export function gatewayHost(origin: string): string {
	return new URL(origin).host;
}

export function gatewayLabel(gateway: SavedGateway): string {
	return gateway.name === "" ? gatewayHost(gateway.origin) : gateway.name;
}

function parseSavedGateways(raw: unknown): SavedGateways {
	const invalid = (): Error => new Error("The saved gateway list is invalid");
	if (typeof raw !== "object" || raw === null) throw invalid();
	const { gateways, active } = raw as { gateways?: unknown; active?: unknown };
	if (!Array.isArray(gateways)) throw invalid();
	return {
		gateways: gateways.map((item: unknown): SavedGateway => {
			if (typeof item !== "object" || item === null) throw invalid();
			const { origin, name } = item as { origin?: unknown; name?: unknown };
			if (typeof origin !== "string" || typeof name !== "string") throw invalid();
			return { origin, name };
		}),
		active: typeof active === "string" ? active : null,
	};
}

/**
 * Read the saved gateways through the async Tauri command. This runs off the Android main thread;
 * reading the file from a page-load callback on that thread deadlocked the UI. A missing file is
 * an empty list; a read or validation failure throws so the page can surface it instead of
 * treating damage as a new install. The page passes its own address so that a gateway page can
 * send the app back to it.
 */
export async function readSavedGateways(): Promise<SavedGateways> {
	const home = window.location.href.replace(/#.*$/, "");
	return parseSavedGateways(await tauriInvoke<unknown>("mobile_gateway_list", { home }));
}

/** Save a gateway, make it the one a cold start opens, and move the webview to it. */
export async function openSavedGateway(origin: string, name = ""): Promise<void> {
	await tauriInvoke<unknown>("mobile_gateway_set", { address: origin, name });
}

export async function updateSavedGateway(
	origin: string,
	next: string,
	name: string,
): Promise<SavedGateways> {
	return parseSavedGateways(
		await tauriInvoke<unknown>("mobile_gateway_update", { address: origin, next, name }),
	);
}

/** Forget a saved gateway only after an explicit Forget. Sign-out and expiry keep it. */
export async function forgetSavedGateway(origin: string): Promise<SavedGateways> {
	return parseSavedGateways(
		await tauriInvoke<unknown>("mobile_gateway_forget", { address: origin }),
	);
}

async function inspectProbeResponse(response: Response): Promise<boolean | null> {
	if (response.type === "opaque") return null;
	if (!response.ok) return false;
	const contentType = response.headers?.get("content-type") ?? "";
	if (contentType.toLowerCase().includes("text/html")) return false;
	if (typeof response.text === "function") {
		try {
			const text = (await response.text()).trimStart().toLowerCase();
			if (text.startsWith("<!doctype html") || text.startsWith("<html")) return false;
		} catch {
			// An unreadable body is not proof that the gateway answered.
		}
	}
	return true;
}

/**
 * Check that the saved gateway origin answers as acornd before the webview navigates to it.
 * A no-cors request catches DNS, TLS and connection failures, but it resolves opaque for every
 * HTTP answer, including Cloudflare's 530 error page. When the response is opaque, ask the native
 * probe for the public session document: HTML from a proxy is not JSON, so it reads as down and
 * the bundled page keeps its Retry and Change gateway controls.
 */
export async function probeMobileGateway(
	origin: string,
	timeoutMs = MOBILE_GATEWAY_PROBE_TIMEOUT_MS,
	signal?: AbortSignal,
): Promise<boolean> {
	const controller = new AbortController();
	const abort = (): void => controller.abort();
	if (signal?.aborted === true) controller.abort();
	else signal?.addEventListener("abort", abort, { once: true });
	const timer = setTimeout(abort, timeoutMs);
	try {
		const response = await fetch(gatewayStartUrl(origin), {
			method: "GET",
			mode: "no-cors",
			cache: "no-store",
			redirect: "follow",
			signal: controller.signal,
		});
		const inspected = await inspectProbeResponse(response);
		if (inspected !== null) return inspected;
		if (controller.signal.aborted) return false;
		const nativeProbe = tauriInvoke<unknown>("probe_gateway", { address: origin }).then(
			(value) => value !== null,
			() => false,
		);
		const stopped = new Promise<boolean>((resolve) => {
			if (controller.signal.aborted) {
				resolve(false);
				return;
			}
			controller.signal.addEventListener("abort", () => resolve(false), { once: true });
		});
		return await Promise.race([nativeProbe, stopped]);
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", abort);
	}
}
