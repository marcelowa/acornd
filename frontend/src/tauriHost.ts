export interface HostLocation {
	protocol: string;
	hostname: string;
}

export type BridgeKind = "preview" | "tauri" | "web";

export function isTauriRuntime(): boolean {
	if (typeof window === "undefined") return false;
	return "__TAURI_INTERNALS__" in window;
}

/** True when the webview is showing the bundled app assets rather than a gateway origin. */
export function isTauriAssetLocation(
	location: HostLocation = typeof window === "undefined"
		? { protocol: "", hostname: "" }
		: window.location,
): boolean {
	return location.protocol === "tauri:" || location.hostname === "tauri.localhost";
}

/** True on the Tauri iOS/Android shell, including the remote gateway webview (ADR 0043). */
export function isTauriMobileHost(
	location: HostLocation = typeof window === "undefined"
		? { protocol: "", hostname: "" }
		: window.location,
): boolean {
	if (!isTauriRuntime()) return false;
	const flag = (window as unknown as { __ACORND_MOBILE_HOST__?: unknown }).__ACORND_MOBILE_HOST__;
	if (flag === true) return true;
	// Remote mobile pages are https; desktop never loads a remote https origin.
	return !isTauriAssetLocation(location) && location.protocol === "https:";
}

export function isTauriMobileAssetSetup(location: HostLocation = window.location): boolean {
	return isTauriMobileHost(location) && isTauriAssetLocation(location);
}

export function shouldUseMobileGatewayBridge(input: {
	tauri: boolean;
	mobile: boolean;
	asset: boolean;
}): boolean {
	return input.tauri && input.mobile && !input.asset;
}

export function shouldShowMobileSetup(input: {
	tauri: boolean;
	mobile: boolean;
	asset: boolean;
}): boolean {
	return input.tauri && input.mobile && input.asset;
}

export function selectBridgeKind(input: {
	tauri: boolean;
	mobile: boolean;
	asset: boolean;
	preview: boolean;
}): BridgeKind {
	if (input.tauri) {
		return shouldUseMobileGatewayBridge(input) ? "web" : "tauri";
	}
	if (input.preview) return "preview";
	return "web";
}
