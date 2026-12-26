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
