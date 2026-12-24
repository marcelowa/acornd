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

/**
 * Read the saved gateway origin through the async Tauri command. This runs off the Android main
 * thread; reading the file from a page-load callback on that thread deadlocked the UI. A missing
 * file returns null; a read or validation failure throws so the page can surface it instead of
 * treating damage as a new install.
 */
export async function readSavedMobileGateway(): Promise<string | null> {
	const raw = await tauriInvoke<unknown>("mobile_gateway_get");
	if (raw === null) return null;
	if (typeof raw !== "string") {
		throw new Error("Gateway address in the saved file is invalid");
	}
	const parsed = normalizeGatewayOrigin(raw);
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.origin;
}

/** Forget the saved gateway origin only after an explicit Change gateway action. */
export async function clearSavedMobileGateway(): Promise<void> {
	await tauriInvoke<unknown>("mobile_gateway_clear");
}

/**
 * Check that the saved gateway origin answers before the webview commits a navigation to it.
 * A no-cors request still fails on DNS, TLS, timeout or connection errors; it resolves with an
 * opaque response for any HTTP answer because the gateway's `/` is public.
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
		await fetch(gatewayStartUrl(origin), {
			method: "GET",
			mode: "no-cors",
			cache: "no-store",
			redirect: "follow",
			signal: controller.signal,
		});
		return true;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", abort);
	}
}
