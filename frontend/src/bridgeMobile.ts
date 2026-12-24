import type {
	AppBridge,
	GatewayBridge,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
} from "./bridgeContract";
import { createWebBridge } from "./bridgeWeb";
import { defaultInputCapabilities, normalizeHostCapabilities } from "./capabilities";
import { normalizeGatewayOrigin } from "./mobileGateway";
import {
	downloadSupportBundleViaWebview,
	listenNativeBack,
	listenNativeLifecycle,
	notifyNativeRunFinished,
	openNativeUrl,
} from "./tauriNative";
import { tauriInvoke } from "./tauriIpc";

function errorText(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	if (typeof error === "object" && error !== null) {
		const record = error as Record<string, unknown>;
		if (typeof record.message === "string") return record.message;
		if (typeof record.error === "string") return record.error;
	}
	return String(error);
}

/**
 * Tauri mobile at the gateway origin (ADR 0043): the gateway-served view talks to the gateway
 * through the web bridge (same-origin fetch, cookies, SSE); only native work goes through Tauri
 * commands. Desktop gateway commands are never called on this bridge.
 */
export function createMobileBridge(): AppBridge {
	const web = createWebBridge("mobile");
	const layoutHandlers = new Set<(mode: LayoutMode) => void>();
	const input: InputCapabilities = defaultInputCapabilities("mobile");

	async function capabilities(): Promise<HostCapabilities> {
		return normalizeHostCapabilities(await tauriInvoke<unknown>("platform_capabilities"));
	}

	async function saveOrigin(address: string): Promise<void> {
		const parsed = normalizeGatewayOrigin(address);
		if (!parsed.ok) throw new Error(parsed.error);
		await tauriInvoke<unknown>("mobile_gateway_set", {
			address: parsed.origin,
		});
	}

	const gateways: GatewayBridge = {
		...web.gateways,
		async add(input) {
			try {
				await saveOrigin(input.address);
				return { ok: true, id: "web" };
			} catch (error) {
				return { ok: false, error: errorText(error) };
			}
		},
		async update(_id, patch) {
			if (patch.address !== undefined && patch.address.trim() !== "") {
				await saveOrigin(patch.address);
			}
		},
		async forget() {
			await tauriInvoke<unknown>("mobile_gateway_clear");
		},
	};

	return {
		...web,
		kind: "web",
		capabilities,
		async passkeysAvailable(): Promise<boolean> {
			if (!(await web.passkeysAvailable())) return false;
			try {
				// iOS WKWebView runs WebAuthn only for the app's associated domains. A self-hosted
				// gateway host cannot be listed there, so hide passkey controls instead of failing.
				return (await capabilities()).secureStore !== "keychain";
			} catch {
				return false;
			}
		},
		async inputCapabilities(): Promise<InputCapabilities> {
			return { ...input };
		},
		onInputCapabilitiesChange(): () => void {
			return () => {};
		},
		layoutMode(): LayoutMode {
			return "compact";
		},
		onLayoutChange(handler: (mode: LayoutMode) => void): () => void {
			layoutHandlers.add(handler);
			return () => {
				layoutHandlers.delete(handler);
			};
		},
		async onLifecycle(handler): Promise<() => void> {
			return await listenNativeLifecycle(handler);
		},
		async onBack(handler): Promise<() => void> {
			return await listenNativeBack(handler);
		},
		async notifyRunFinished(run): Promise<void> {
			await notifyNativeRunFinished(run);
		},
		async openUrl(url: string): Promise<void> {
			await openNativeUrl(url);
		},
		async downloadWorkspaceSupport(workspace: string) {
			return await downloadSupportBundleViaWebview(workspace);
		},
		gateways,
	};
}
