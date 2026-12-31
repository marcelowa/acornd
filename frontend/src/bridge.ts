import type { AppBridge } from "./bridgeContract";
import { createMobileBridge } from "./bridgeMobile";
import { createPreviewBridge } from "./bridgePreview";
import { createTauriBridge } from "./bridgeTauri";
import { createWebBridge } from "./bridgeWeb";
import {
	isTauriAssetLocation,
	isTauriMobileHost,
	isTauriRuntime,
	selectBridgeKind,
} from "./tauriHost";
import { withStepUp } from "./stepUp";

export * from "./bridgeContract";
export * from "./capabilities";
export * from "./routes";

export {
	isTauriAssetLocation,
	isTauriMobileAssetSetup,
	isTauriMobileHost,
	isTauriRuntime,
	shouldShowMobileSetup,
	shouldUseMobileGatewayBridge,
} from "./tauriHost";

export function errorSentence(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	if (typeof error === "object" && error !== null) {
		const record = error as Record<string, unknown>;
		if (typeof record.message === "string") return record.message;
		if (typeof record.error === "string") return record.error;
	}
	return String(error);
}

let activeBridge: AppBridge | null = null;
let activeSource: AppBridge | "host" | null = null;

function previewRequested(): boolean {
	if (typeof window === "undefined") return true;
	const params = new URLSearchParams(window.location.search);
	return params.get("preview") === "1";
}

export function desktopBridge(): AppBridge {
	const injected = typeof window === "undefined" ? undefined : window.__ACORND_TEST_BRIDGE__;
	// Storybook and tests swap the injected bridge when an axis changes. Cache by its identity so
	// the old preview state cannot leak into the next story or test.
	const source: AppBridge | "host" = injected ?? "host";
	if (activeBridge !== null && activeSource === source) return activeBridge;
	let base: AppBridge;
	if (injected !== undefined) {
		base = injected;
	} else {
		const tauri = isTauriRuntime();
		const asset = typeof window !== "undefined" && isTauriAssetLocation(window.location);
		const mobile = tauri && isTauriMobileHost(window.location);
		const kind = selectBridgeKind({ tauri, mobile, asset, preview: previewRequested() });
		if (kind === "tauri") base = createTauriBridge();
		else if (kind === "preview") base = createPreviewBridge();
		else if (tauri) base = createMobileBridge();
		else base = createWebBridge();
	}
	activeSource = source;
	activeBridge = withStepUp(base);
	return activeBridge;
}
