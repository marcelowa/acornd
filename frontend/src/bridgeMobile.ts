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
 * commands. Desktop gateway commands are never called on this bridge, and the saved gateway list
 * belongs to the app (ADR 0048).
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

	// The name the app saved for this gateway. The app tells the page nothing about the others.
	let savedName = "";
	const gateways: GatewayBridge = {
		...web.gateways,
		read() {
			const store = web.gateways.read();
			if (savedName === "") return store;
			return {
				...store,
				gateways: store.gateways.map((gateway) => ({ ...gateway, name: savedName })),
			};
		},
		async add(input) {
			try {
				await saveOrigin(input.address);
				return { ok: true, id: "web" };
			} catch (error) {
				return { ok: false, error: errorText(error) };
			}
		},
	};

	return {
		...web,
		kind: "web",
		capabilities,
		async initialize(): Promise<void> {
			await web.initialize();
			try {
				const name = await tauriInvoke<unknown>("mobile_gateway_current");
				savedName = typeof name === "string" ? name : "";
				gateways.openList = async () => {
					await tauriInvoke<unknown>("mobile_gateway_choose");
				};
			} catch {
				// An app from before the list refuses the command: this page keeps its own
				// Gateways screen there.
			}
		},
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
		async notifySecretNeeded(): Promise<void> {},
		async openUrl(url: string): Promise<void> {
			await openNativeUrl(url);
		},
		async downloadWorkspaceSupport(workspace: string) {
			return await downloadSupportBundleViaWebview(workspace);
		},
		gateways,
	};
}
