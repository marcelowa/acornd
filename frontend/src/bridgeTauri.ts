import type {
	AccountPasskeysAnswer,
	AgentsData,
	AppBridge,
	ApplyUpdateOptions,
	ConnectInput,
	ConnectResult,
	ConversationAgentChange,
	DefaultsState,
	DesktopHandoffAction,
	DesktopHandoffDecision,
	DesktopHandoffInfo,
	DesktopHandoffStart,
	DraftAttachment,
	DoorReport,
	EntryPage,
	Gateway,
	GatewayEvent,
	GatewayEventKind,
	GatewayInfo,
	GatewayPatch,
	GatewayState,
	GatewayStore,
	Host,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
	PeopleAnswer,
	PasskeyCredentialOptions,
	PasskeyHandoffPoll,
	PasskeyHandoffRequest,
	PersonLinkAnswer,
	RunFinishedNotice,
	ProviderAuthPayload,
	ProviderAuthType,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RunsAnswer,
	SecretsAnswer,
	SecretAnswerInput,
	SecretAnswerResult,
	SecretWrite,
	SlashCommand,
	SessionDevicesAnswer,
	SessionInfo,
	ShellSnapshot,
	SupportBundleReceipt,
	UpdateRelease,
	UpdateSettingsInput,
	UpdateStatus,
	WindowName,
	WorkspacesListing,
	WorkspaceSupportPreview,
} from "./bridgeContract";
import { isGatewayDownError } from "./bridgeContract";
import { normalizeAttachment, readJson, responseError } from "./bridgeWeb";
import { defaultInputCapabilities, normalizeHostCapabilities } from "./capabilities";
import { normalizeGatewayOrigin } from "./mobileGateway";
import { isTauriMobileAssetSetup } from "./tauriHost";
import { tauriInvoke, tauriListen } from "./tauriIpc";
import {
	downloadSupportBundleViaWebview,
	listenNativeBack,
	listenNativeLifecycle,
	notifyNativeRunFinished,
} from "./tauriNative";
import {
	parseDesktopHandoffStart,
	parseDoorReport,
	parseRemoteEnable,
	parseRemotePreview,
	parseRemoteStatus,
	parseSessionDevicesAnswer,
	parseSessionInfo,
} from "./onboardingData";
import { normalizeProviderAuthPayload } from "./providerData";
import { parseUpdateNotes, parseUpdateRelease, parseUpdateReleases } from "./updatesData";
import { parseCommands } from "./slashData";
import {
	parseAgentsData,
	parseDefaultsState,
	parsePeopleAnswer,
	parsePersonLinkAnswer,
	parseRunsAnswer,
	parseSecretsAnswer,
	parseUpdateStatus,
	parseWorkspacesListing,
	parseWorkspaceSupportPreview,
} from "./slice8Data";

const NEW_FLAG = "acornd.gateways.new";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

const DESKTOP_PASSKEY_ERROR =
	"passkeys are not available in the desktop app: use your password or install token";

function rejectDesktopPasskey<T>(): Promise<T> {
	return Promise.reject(new Error(DESKTOP_PASSKEY_ERROR));
}

function errorText(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	if (isRecord(error)) {
		if (typeof error.message === "string") return error.message;
		if (typeof error.error === "string") return error.error;
	}
	return String(error);
}

function labelForAddress(address: string): string {
	try {
		const url = new URL(address.includes("://") ? address : `http://${address}`);
		const host = url.hostname;
		if (host === "") return "gateway";
		if (/^\d/.test(host)) return host;
		return host.split(".")[0] || "gateway";
	} catch {
		return "gateway";
	}
}

function slug(text: string): string {
	return (
		text
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "gateway"
	);
}

function normalizeGatewayState(value: unknown): GatewayState {
	switch (value) {
		case "connected":
		case "connecting":
		case "saved":
		case "offline":
		case "unauthorized":
			return value;
		default:
			return "saved";
	}
}

function normalizeGateway(raw: unknown): Gateway | null {
	if (!isRecord(raw)) return null;
	const address = typeof raw.address === "string" ? raw.address : "";
	const name =
		typeof raw.name === "string" && raw.name !== "" ? raw.name : labelForAddress(address);
	const rawId = raw.id;
	const id =
		typeof rawId === "string" && rawId !== ""
			? rawId
			: typeof rawId === "number" && Number.isFinite(rawId)
				? String(rawId)
				: slug(name);
	const email = typeof raw.email === "string" && raw.email !== "" ? raw.email : undefined;
	return {
		id,
		name,
		address,
		state: normalizeGatewayState(raw.state),
		...(email === undefined ? {} : { email }),
	};
}

export function normalizeGatewayStore(raw: unknown): GatewayStore {
	const record = isRecord(raw) ? raw : {};
	const rawGateways = Array.isArray(record.gateways) ? record.gateways : [];
	const gateways: Gateway[] = [];
	const seen = new Set<string>();
	for (const item of rawGateways) {
		const gateway = normalizeGateway(item);
		if (gateway === null || seen.has(gateway.id)) continue;
		seen.add(gateway.id);
		gateways.push(gateway);
	}
	let activeId = typeof record.activeId === "string" ? record.activeId : "";
	if (activeId !== "" && !gateways.some((gateway) => gateway.id === activeId)) activeId = "";
	return { gateways, activeId };
}

function normalizeGatewayInfo(raw: unknown): GatewayInfo | null {
	if (!isRecord(raw)) return null;
	const address = typeof raw.address === "string" ? raw.address : "";
	const name =
		typeof raw.name === "string" && raw.name !== "" ? raw.name : labelForAddress(address);
	const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : slug(name);
	const email = typeof raw.email === "string" ? raw.email : "";
	return {
		id,
		name,
		address,
		email,
		setup: raw.setup === true,
	};
}

function normalizePasskeyHandoffPoll(raw: unknown): PasskeyHandoffPoll {
	if (!isRecord(raw)) throw new Error("gateway: invalid desktop sign-in response");
	if (raw.status === "pending") {
		const expiresAt = typeof raw.expiresAt === "string" ? raw.expiresAt : "";
		if (expiresAt === "") throw new Error("gateway: invalid desktop sign-in response");
		return { status: "pending", expiresAt };
	}
	if (raw.status === "cancelled") return { status: "cancelled" };
	if (raw.status === "connected") {
		const gateway = normalizeGatewayInfo(raw.gateway);
		if (gateway === null) throw new Error("gateway: invalid desktop sign-in response");
		return { status: "connected", gateway };
	}
	throw new Error("gateway: invalid desktop sign-in response");
}

function normalizeEntryPage(raw: unknown): EntryPage {
	if (!isRecord(raw)) return { entries: [], hasMore: false };
	const entries = Array.isArray(raw.entries) ? raw.entries : [];
	const hasMore = raw.hasMore === true;
	if (hasMore && typeof raw.next === "string" && raw.next !== "") {
		return { entries, hasMore, next: raw.next };
	}
	return { entries, hasMore };
}

function normalizeGatewayEvent(raw: unknown): GatewayEvent | null {
	if (!isRecord(raw)) return null;
	const kindValue = raw.kind;
	const kinds: GatewayEventKind[] = ["state", "frame", "ping", "secret", "error", "closed"];
	if (typeof kindValue !== "string" || !kinds.includes(kindValue as GatewayEventKind)) {
		return null;
	}
	let kind = kindValue as GatewayEventKind;
	let data = raw.data;
	if (kind === "frame" && isRecord(data) && data.type === "secret") {
		kind = "secret";
		data = data.secret ?? data;
	} else if (kind === "secret" && isRecord(data) && isRecord(data.secret)) {
		data = data.secret;
	}
	return {
		kind,
		workspace: typeof raw.workspace === "string" ? raw.workspace : "",
		conversation: typeof raw.conversation === "string" ? raw.conversation : "",
		data,
	};
}

export function createTauriBridge(): AppBridge {
	let store: GatewayStore = { gateways: [], activeId: "" };
	const storeListeners = new Set<() => void>();
	const gatewayChangedHandlers = new Set<(info: GatewayInfo | null) => void>();
	let initialized: Promise<void> | null = null;
	let streamCounter = 0;
	let streamQueue: Promise<void> = Promise.resolve();
	let activeUnlisten: (() => void) | null = null;
	let authSubscriptionCounter = 0;
	let authUnlisten: (() => void) | null = null;
	let authQueue: Promise<void> = Promise.resolve();
	let layout: LayoutMode = "wide";
	const layoutHandlers = new Set<(mode: LayoutMode) => void>();
	const inputHandlers = new Set<(input: InputCapabilities) => void>();
	let lastHost: Host | undefined;
	let lastInput: InputCapabilities = defaultInputCapabilities("desktop");

	function readStore(): GatewayStore {
		return {
			activeId: store.activeId,
			gateways: store.gateways.map((gateway) => ({ ...gateway })),
		};
	}

	function notify(): void {
		for (const listener of [...storeListeners]) listener();
	}

	function activeGatewayInfo(): GatewayInfo | null {
		const gateway = store.gateways.find((item) => item.id === store.activeId);
		if (gateway === undefined) return null;
		return {
			id: gateway.id,
			name: gateway.name,
			address: gateway.address,
			email: gateway.email ?? "",
			setup: false,
		};
	}

	function applyStore(next: GatewayStore): void {
		store = next;
		notify();
		const info = activeGatewayInfo();
		for (const handler of [...gatewayChangedHandlers]) handler(info);
	}

	function markActiveOffline(): void {
		const active = store.gateways.find((item) => item.id === store.activeId);
		if (active === undefined || active.state === "offline" || active.state === "unauthorized") {
			return;
		}
		applyStore({
			activeId: store.activeId,
			gateways: store.gateways.map((gateway) =>
				gateway.id === store.activeId ? { ...gateway, state: "offline" } : gateway,
			),
		});
	}

	async function refreshGatewayState(): Promise<GatewayStore> {
		try {
			const raw = await tauriInvoke<unknown>("gateways_state");
			const next = normalizeGatewayStore(raw);
			applyStore(next);
			return next;
		} catch {
			return store;
		}
	}

	function initialize(): Promise<void> {
		if (initialized !== null) return initialized;
		if (isTauriMobileAssetSetup()) {
			initialized = Promise.resolve();
			return initialized;
		}
		initialized = (async () => {
			try {
				await tauriListen<unknown>("gateways-changed", (payload) => {
					applyStore(normalizeGatewayStore(payload));
				});
			} catch {
				// Event wiring unavailable: direct command responses still update the cache.
			}
			await refreshGatewayState();
			try {
				await tauriInvoke<unknown>("restore_gateway");
			} catch {
				// The saved list stays; the authoritative state marks the active row offline/unauthorized.
			}
			await refreshGatewayState();
		})();
		return initialized;
	}

	async function switchGateway(id: string): Promise<void> {
		if (!store.gateways.some((gateway) => gateway.id === id)) return;
		applyStore({
			activeId: id,
			gateways: store.gateways.map((gateway) => {
				if (gateway.id === id) return { ...gateway, state: "connecting" };
				if (gateway.state === "connected" || gateway.state === "connecting") {
					return { ...gateway, state: "saved" };
				}
				return gateway;
			}),
		});
		try {
			const raw = await tauriInvoke<unknown>("switch_gateway", { id });
			applyStore(normalizeGatewayStore(raw));
		} catch {
			await refreshGatewayState();
		}
	}

	async function checkGateway(id: string): Promise<GatewayState> {
		try {
			const raw = await tauriInvoke<unknown>("check_gateway", { id });
			const next = normalizeGatewayStore(raw);
			applyStore(next);
			return next.gateways.find((gateway) => gateway.id === id)?.state ?? "saved";
		} catch {
			const next = await refreshGatewayState();
			return next.gateways.find((gateway) => gateway.id === id)?.state ?? "saved";
		}
	}

	function applyConnectedGateway(info: GatewayInfo): void {
		const gateways: Gateway[] = store.gateways.map((gateway) =>
			gateway.id === info.id
				? {
						...gateway,
						name: info.name,
						address: info.address,
						state: "connected" as const,
						...(info.email === "" ? {} : { email: info.email }),
					}
				: gateway,
		);
		if (!gateways.some((gateway) => gateway.id === info.id)) {
			gateways.push({
				id: info.id,
				name: info.name,
				address: info.address,
				state: "connected",
				...(info.email === "" ? {} : { email: info.email }),
			});
		}
		applyStore({ gateways, activeId: info.id });
	}

	async function passkeyBegin(input: PasskeyHandoffRequest): Promise<DesktopHandoffStart> {
		const address = input.address.trim();
		const name = input.name.trim();
		try {
			const raw = await tauriInvoke<unknown>("passkey_handoff_begin", {
				address,
				label: name === "" ? null : name,
			});
			const start = parseDesktopHandoffStart(raw);
			try {
				await tauriInvoke<unknown>("open_url", { url: start.url });
			} catch (error) {
				try {
					await tauriInvoke<unknown>("passkey_handoff_cancel", { id: start.id });
				} catch {
					// The server request expires on its own if cancellation cannot be sent.
				}
				throw error;
			}
			return start;
		} catch (error) {
			throw new Error(errorText(error));
		}
	}

	async function passkeyPoll(id: string): Promise<PasskeyHandoffPoll> {
		try {
			const raw = await tauriInvoke<unknown>("passkey_handoff_poll", { id });
			const poll = normalizePasskeyHandoffPoll(raw);
			if (poll.status === "connected") applyConnectedGateway(poll.gateway);
			return poll;
		} catch (error) {
			throw new Error(errorText(error));
		}
	}

	async function passkeyCancel(id: string): Promise<void> {
		try {
			await tauriInvoke<unknown>("passkey_handoff_cancel", { id });
		} catch (error) {
			throw new Error(errorText(error));
		}
	}

	async function addGateway(input: ConnectInput): Promise<ConnectResult> {
		if (isTauriMobileAssetSetup()) {
			const parsed = normalizeGatewayOrigin(input.address);
			if (!parsed.ok) return { ok: false, error: parsed.error };
			try {
				const saved = await tauriInvoke<unknown>("mobile_gateway_set", {
					address: parsed.origin,
				});
				const address = typeof saved === "string" && saved !== "" ? saved : parsed.origin;
				const id = "mobile";
				const gateways: Gateway[] = [
					{
						id,
						name: new URL(address).hostname || "gateway",
						address,
						state: "connected",
					},
				];
				applyStore({ gateways, activeId: id });
				return { ok: true, id };
			} catch (error) {
				return { ok: false, error: errorText(error) };
			}
		}
		const label = input.name.trim();
		const passwordConnect = input.email !== undefined || input.password !== undefined;
		const args: Record<string, unknown> = passwordConnect
			? {
					address: input.address.trim(),
					email: (input.email ?? "").trim(),
					password: input.password ?? "",
					label: label === "" ? null : label,
				}
			: {
					address: input.address.trim(),
					token: input.token.trim(),
					label: label === "" ? null : label,
				};
		try {
			const raw = await tauriInvoke<unknown>(
				passwordConnect ? "connect_gateway_password" : "connect_gateway",
				args,
			);
			const info = normalizeGatewayInfo(raw);
			if (info === null) return { ok: false, error: "gateway: invalid response" };
			applyConnectedGateway(info);
			return { ok: true, id: info.id };
		} catch (error) {
			return { ok: false, error: errorText(error) };
		}
	}

	async function replaceToken(id: string, token: string): Promise<ConnectResult> {
		try {
			const raw = await tauriInvoke<unknown>("replace_token", {
				id,
				token: token.trim(),
			});
			applyStore(normalizeGatewayStore(raw));
			return { ok: true, id };
		} catch (error) {
			await refreshGatewayState();
			return { ok: false, error: errorText(error) };
		}
	}

	async function forgetGateway(id: string): Promise<void> {
		try {
			const raw = await tauriInvoke<unknown>("forget_gateway", { id });
			applyStore(normalizeGatewayStore(raw));
		} catch {
			await refreshGatewayState();
		}
	}

	async function updateGateway(id: string, patch: GatewayPatch): Promise<void> {
		const args: Record<string, unknown> = {
			id,
			name: patch.name ?? null,
			address: patch.address ?? null,
		};
		try {
			const raw = await tauriInvoke<unknown>("update_gateway", args);
			applyStore(normalizeGatewayStore(raw));
		} catch (error) {
			await refreshGatewayState();
			throw new Error(errorText(error));
		}
	}

	async function resolveHost(): Promise<Host> {
		if (lastHost !== undefined) return lastHost;
		try {
			const caps = normalizeHostCapabilities(
				await tauriInvoke<unknown>("platform_capabilities"),
			);
			lastHost = caps.host;
			lastInput = defaultInputCapabilities(caps.host);
			return lastHost;
		} catch {
			lastHost = "desktop";
			lastInput = defaultInputCapabilities("desktop");
			return lastHost;
		}
	}

	async function uploadBytes(
		workspace: string,
		name: string,
		mime: string,
		bytes: number[],
	): Promise<DraftAttachment> {
		if ((await resolveHost()) === "mobile") {
			const blob = new Blob([new Uint8Array(bytes)], {
				type: mime.trim() === "" ? "application/octet-stream" : mime,
			});
			return await uploadMultipart(workspace, name, mime, blob);
		}
		const raw = await tauriInvoke<unknown>("upload_attachment", {
			workspace,
			name,
			mime,
			bytes,
		});
		return normalizeAttachment(raw, { name, size: bytes.length, mime });
	}

	async function uploadMultipart(
		workspace: string,
		name: string,
		mime: string,
		file: Blob,
	): Promise<DraftAttachment> {
		const form = new FormData();
		form.append("file", file, name === "" ? "file" : name);
		const response = await fetch(
			`/api/workspaces/${encodeURIComponent(workspace)}/attachments`,
			{ method: "POST", credentials: "include", body: form },
		);
		if (!response.ok) throw await responseError(response);
		return normalizeAttachment(await readJson(response), {
			name: name === "" ? "file" : name,
			size: file.size,
			mime,
		});
	}

	async function subscribeGateway(
		workspace: string,
		conversation: string,
		lazy: boolean,
		handler: (event: GatewayEvent) => void,
	): Promise<() => Promise<void> | void> {
		const token = ++streamCounter;
		if (activeUnlisten !== null) {
			const old = activeUnlisten;
			activeUnlisten = null;
			old();
		}
		const unlisten = await tauriListen<unknown>("gateway-event", (payload) => {
			if (token !== streamCounter) return;
			const event = normalizeGatewayEvent(payload);
			if (event === null) return;
			if (event.workspace !== workspace || event.conversation !== conversation) return;
			handler(event);
		});
		if (token !== streamCounter) {
			unlisten();
			return () => {};
		}
		activeUnlisten = unlisten;
		const start = streamQueue.then(async () => {
			if (token !== streamCounter) return;
			await tauriInvoke<unknown>("subscribe", { workspace, conversation, lazy });
		});
		streamQueue = start.catch(() => undefined);
		try {
			await start;
		} catch (error) {
			if (token === streamCounter) {
				activeUnlisten = null;
				unlisten();
			} else {
				unlisten();
			}
			throw error;
		}
		if (token !== streamCounter) return () => {};
		let disposed = false;
		return async () => {
			if (disposed) return;
			disposed = true;
			if (token !== streamCounter) {
				if (activeUnlisten === unlisten) activeUnlisten = null;
				unlisten();
				return;
			}
			streamCounter += 1;
			if (activeUnlisten === unlisten) activeUnlisten = null;
			unlisten();
			const stop = streamQueue.then(async () => {
				await tauriInvoke<unknown>("stop_stream");
			});
			streamQueue = stop.catch(() => undefined);
			try {
				await stop;
			} catch {
				// The stream may already have closed on its own.
			}
		};
	}

	function watchGatewayDown(base: AppBridge): AppBridge {
		return new Proxy(base, {
			get(target, property, receiver) {
				const value: unknown = Reflect.get(target, property, receiver);
				if (
					typeof value !== "function" ||
					property === "layoutMode" ||
					property === "onInputCapabilitiesChange" ||
					property === "onLayoutChange"
				) {
					return typeof value === "function" ? value.bind(target) : value;
				}
				const call = value as (...args: unknown[]) => unknown;
				return async (...args: unknown[]): Promise<unknown> => {
					try {
						return await call.apply(target, args);
					} catch (error) {
						if (isGatewayDownError(error)) markActiveOffline();
						throw error;
					}
				};
			},
		});
	}

	const bridge: AppBridge = {
		kind: "tauri",
		initialize,
		async snapshot(): Promise<ShellSnapshot> {
			return await tauriInvoke<ShellSnapshot>("snapshot");
		},
		async capabilities(): Promise<HostCapabilities> {
			const capabilities = normalizeHostCapabilities(
				await tauriInvoke<unknown>("platform_capabilities"),
			);
			lastHost = capabilities.host;
			lastInput = defaultInputCapabilities(capabilities.host);
			const nextLayout: LayoutMode = capabilities.host === "mobile" ? "compact" : "wide";
			if (nextLayout !== layout) {
				layout = nextLayout;
				for (const handler of [...layoutHandlers]) handler(layout);
			}
			return capabilities;
		},
		async inputCapabilities(): Promise<InputCapabilities> {
			if (lastHost === undefined) {
				const capabilities = normalizeHostCapabilities(
					await tauriInvoke<unknown>("platform_capabilities"),
				);
				lastHost = capabilities.host;
				lastInput = defaultInputCapabilities(capabilities.host);
			}
			return { ...lastInput };
		},
		onInputCapabilitiesChange(handler: (input: InputCapabilities) => void): () => void {
			inputHandlers.add(handler);
			return () => {
				inputHandlers.delete(handler);
			};
		},
		layoutMode(): LayoutMode {
			return layout;
		},
		onLayoutChange(handler: (mode: LayoutMode) => void): () => void {
			layoutHandlers.add(handler);
			return () => {
				layoutHandlers.delete(handler);
			};
		},
		async onLifecycle(handler: (event: LifecycleEvent) => void): Promise<() => void> {
			return await listenNativeLifecycle(handler);
		},
		async onBack(handler: () => void): Promise<() => void> {
			return await listenNativeBack(handler);
		},
		async notifyRunFinished(run: RunFinishedNotice): Promise<void> {
			await notifyNativeRunFinished(run);
		},
		async openWindow(name: WindowName): Promise<void> {
			await tauriInvoke<unknown>("open_window", { name });
		},
		async currentWindowLabel(): Promise<string | null> {
			const { getCurrentWindow } = await import("@tauri-apps/api/window");
			return getCurrentWindow().label;
		},
		async onMenuEvent(handler: (name: string) => void): Promise<() => void> {
			return await tauriListen<string>("menu", handler);
		},
		async onGatewayChanged(handler: (info: GatewayInfo | null) => void): Promise<() => void> {
			gatewayChangedHandlers.add(handler);
			return () => {
				gatewayChangedHandlers.delete(handler);
			};
		},
		async probeGateway(address: string): Promise<SessionInfo> {
			const raw = await tauriInvoke<unknown>("probe_gateway", { address });
			return parseSessionInfo(raw);
		},
		async passkeysAvailable(): Promise<boolean> {
			return false;
		},
		async desktopHandoffInfo(_requestId: string): Promise<DesktopHandoffInfo> {
			throw new Error(
				"desktop handoff approval runs in the gateway browser page, not the desktop app",
			);
		},
		async desktopHandoffDecision(
			_requestId: string,
			_decision: DesktopHandoffAction,
		): Promise<DesktopHandoffDecision> {
			throw new Error(
				"desktop handoff approval runs in the gateway browser page, not the desktop app",
			);
		},
		async claimGatewayPasskey(
			_address: string,
			_code: string,
			_email: string,
			_name: string,
			_options?: PasskeyCredentialOptions,
		): Promise<GatewayInfo> {
			return await rejectDesktopPasskey();
		},
		async claimGateway(
			address: string,
			code: string,
			email: string,
			name: string,
			password: string,
		): Promise<GatewayInfo> {
			const raw = await tauriInvoke<unknown>("claim_gateway", {
				address,
				code,
				email,
				name,
				password,
			});
			const info = normalizeGatewayInfo(raw);
			if (info === null) throw new Error("gateway: invalid response");
			return info;
		},
		async signIn(secret: string): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("sign_in_token", { secret }));
		},
		async signInPassword(email: string, password: string): Promise<SessionInfo> {
			return parseSessionInfo(
				await tauriInvoke<unknown>("sign_in_password", { email, password }),
			);
		},
		async signInPasskey(): Promise<SessionInfo> {
			return await rejectDesktopPasskey();
		},
		async signInToken(secret: string): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("sign_in_token", { secret }));
		},
		async verifySession(password: string): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("verify_session", { password }));
		},
		async verifySessionPasskey(): Promise<SessionInfo> {
			return await rejectDesktopPasskey();
		},
		async listSessions(): Promise<SessionDevicesAnswer> {
			return parseSessionDevicesAnswer(await tauriInvoke<unknown>("session_devices"));
		},
		async revokeSession(id: string): Promise<SessionDevicesAnswer> {
			return parseSessionDevicesAnswer(await tauriInvoke<unknown>("revoke_session", { id }));
		},
		async signOutAll(): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("sign_out_all"));
		},
		async changePassword(password: string): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("change_password", { password }));
		},
		async redeemLink(token: string, password: string): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("redeem_link", { token, password }));
		},
		async redeemLinkPasskey(
			_token: string,
			_options?: PasskeyCredentialOptions,
		): Promise<SessionInfo> {
			return await rejectDesktopPasskey();
		},
		async listPasskeys(): Promise<AccountPasskeysAnswer> {
			return await rejectDesktopPasskey();
		},
		async addPasskey(_passkeyName?: string): Promise<AccountPasskeysAnswer> {
			return await rejectDesktopPasskey();
		},
		async renamePasskey(_id: string, _name: string): Promise<AccountPasskeysAnswer> {
			return await rejectDesktopPasskey();
		},
		async removePasskey(_id: string): Promise<AccountPasskeysAnswer> {
			return await rejectDesktopPasskey();
		},
		async signOut(): Promise<SessionInfo> {
			return parseSessionInfo(await tauriInvoke<unknown>("sign_out"));
		},
		async onSessionLost(): Promise<() => void> {
			return () => {};
		},
		async remoteStatus(): Promise<RemoteStatus> {
			return parseRemoteStatus(await tauriInvoke<unknown>("remote_status"));
		},
		async remotePreview(token: string): Promise<RemotePreview> {
			return parseRemotePreview(await tauriInvoke<unknown>("remote_preview", { token }));
		},
		async remoteApply(hostname: string, zone: string, token: string): Promise<RemoteStatus> {
			return parseRemoteStatus(
				await tauriInvoke<unknown>("remote_apply", { hostname, zone, token }),
			);
		},
		async remoteEnable(): Promise<RemoteEnableResult> {
			return parseRemoteEnable(await tauriInvoke<unknown>("remote_enable"));
		},
		async remoteCheck(): Promise<DoorReport> {
			return parseDoorReport(await tauriInvoke<unknown>("remote_check"));
		},
		async onboardingDone(): Promise<void> {
			await tauriInvoke<unknown>("onboarding_done");
		},
		async closeWindow(): Promise<void> {
			const { getCurrentWindow } = await import("@tauri-apps/api/window");
			await getCurrentWindow().close();
		},
		async onOnboardingFinished(handler: () => void): Promise<() => void> {
			return await tauriListen<void>("onboarding-finished", () => handler());
		},
		async listWorkspaces(): Promise<unknown> {
			return await tauriInvoke<unknown>("list_workspaces");
		},
		async loadWorkspaceStatus(workspace: string): Promise<unknown> {
			return await tauriInvoke<unknown>("workspace_status", { workspace });
		},
		async loadWorkspace(workspace: string): Promise<unknown> {
			return await tauriInvoke<unknown>("load_workspace", { workspace });
		},
		async createConversation(workspace: string): Promise<unknown> {
			return await tauriInvoke<unknown>("create_conversation", { workspace });
		},
		async selectConversation(workspace: string, conversation: string): Promise<unknown> {
			return await tauriInvoke<unknown>("select_conversation", { workspace, conversation });
		},
		async sendMessage(
			workspace: string,
			conversation: string,
			text: string,
			whenBusy?: "followUp" | "steer" | null,
			attachments?: string[],
		): Promise<unknown> {
			return await tauriInvoke<unknown>("send_message", {
				workspace,
				conversation,
				text,
				whenBusy: whenBusy ?? null,
				attachments: attachments ?? [],
			});
		},
		async uploadAttachment(
			workspace: string,
			name: string,
			mime: string,
			bytes: number[],
		): Promise<DraftAttachment> {
			return await uploadBytes(workspace, name, mime, bytes);
		},
		async uploadAttachmentFile(workspace: string, file: File): Promise<DraftAttachment> {
			if ((await resolveHost()) === "mobile") {
				return await uploadMultipart(
					workspace,
					file.name === "" ? "file" : file.name,
					file.type,
					file,
				);
			}
			const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
			return await uploadBytes(workspace, file.name, file.type, bytes);
		},
		async withdrawSubmission(
			workspace: string,
			conversation: string,
			submissionId: string,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("withdraw_submission", {
				workspace,
				conversation,
				submissionId,
			});
		},
		async abortConversation(workspace: string, conversation: string): Promise<unknown> {
			return await tauriInvoke<unknown>("abort_conversation", {
				workspace,
				conversation,
			});
		},
		async renameConversation(
			workspace: string,
			conversation: string,
			title: string,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("rename_conversation", {
				workspace,
				conversation,
				title,
			});
		},
		async hideConversation(
			workspace: string,
			conversation: string,
			hidden: boolean,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("hide_conversation", {
				workspace,
				conversation,
				hidden,
			});
		},
		async forkConversation(
			workspace: string,
			conversation: string,
			at: string,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("fork_conversation", {
				workspace,
				conversation,
				at,
			});
		},
		async compactConversation(workspace: string, conversation: string): Promise<unknown> {
			return await tauriInvoke<unknown>("compact_conversation", {
				workspace,
				conversation,
			});
		},
		async compactPreview(workspace: string, conversation: string): Promise<unknown> {
			return await tauriInvoke<unknown>("compact_preview", {
				workspace,
				conversation,
			});
		},
		async saveDraft(
			workspace: string,
			conversation: string,
			text: string,
			attachments: DraftAttachment[],
			_keepalive?: boolean,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("save_draft", {
				workspace,
				conversation,
				text,
				attachments,
			});
		},
		async fetchCommands(workspace: string): Promise<SlashCommand[]> {
			return parseCommands(await tauriInvoke<unknown>("fetch_commands", { workspace }));
		},
		async answerSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
			input: SecretAnswerInput,
		): Promise<SecretAnswerResult> {
			const raw = await tauriInvoke<unknown>("answer_secret_request", {
				workspace,
				conversation,
				requestId,
				input,
			});
			return isRecord(raw) && typeof raw.restartRequired === "boolean"
				? { restartRequired: raw.restartRequired }
				: {};
		},
		async cancelSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
		): Promise<void> {
			await tauriInvoke<unknown>("cancel_secret_request", {
				workspace,
				conversation,
				requestId,
			});
		},
		async setConversationAgent(
			workspace: string,
			conversation: string,
			change: ConversationAgentChange,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("set_conversation_agent", {
				workspace,
				conversation,
				provider: change.provider ?? null,
				modelId: change.modelId ?? null,
				thinkingLevel: change.thinkingLevel ?? null,
				definition: change.definition ?? null,
			});
		},
		async loadEntries(
			workspace: string,
			conversation: string,
			before: string | undefined,
			limit: number,
		): Promise<EntryPage> {
			const raw = await tauriInvoke<unknown>("load_entries", {
				workspace,
				conversation,
				before: before ?? null,
				limit,
			});
			return normalizeEntryPage(raw);
		},
		async providerCatalog(workspace: string): Promise<unknown> {
			return await tauriInvoke<unknown>("provider_catalog", { workspace });
		},
		async providerAllowlist(): Promise<unknown> {
			return await tauriInvoke<unknown>("provider_allowlist");
		},
		async setProviderAllowlist(provider: string, models: string[]): Promise<unknown> {
			return await tauriInvoke<unknown>("set_provider_allowlist", {
				provider,
				models,
			});
		},
		async startProviderLogin(
			workspace: string,
			providerId: string,
			authType: ProviderAuthType,
		): Promise<string> {
			const raw = await tauriInvoke<unknown>("start_provider_login", {
				workspace,
				providerId,
				authType,
			});
			if (typeof raw === "string") return raw;
			if (isRecord(raw) && typeof raw.authId === "string") return raw.authId;
			return "";
		},
		async logoutProvider(workspace: string, providerId: string): Promise<unknown> {
			return await tauriInvoke<unknown>("provider_logout", { workspace, providerId });
		},
		async refreshProviders(workspace: string): Promise<unknown> {
			return await tauriInvoke<unknown>("refresh_providers", { workspace });
		},
		async answerProviderAuth(
			workspace: string,
			authId: string,
			promptId: string,
			value: string,
			cancelled: boolean,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("answer_provider_auth", {
				workspace,
				authId,
				promptId,
				value,
				cancelled,
			});
		},
		async cancelProviderAuth(workspace: string, authId: string): Promise<unknown> {
			return await tauriInvoke<unknown>("cancel_provider_auth", { workspace, authId });
		},
		async subscribeProviderAuth(
			workspace: string,
			handler: (payload: ProviderAuthPayload) => void,
		): Promise<() => Promise<void> | void> {
			const token = ++authSubscriptionCounter;
			if (authUnlisten !== null) {
				const old = authUnlisten;
				authUnlisten = null;
				old();
			}
			const unlisten = await tauriListen<unknown>("provider-auth-event", (payload) => {
				if (token !== authSubscriptionCounter) return;
				const event = normalizeProviderAuthPayload(payload);
				if (event === null || event.workspace !== workspace) return;
				handler(event);
			});
			if (token !== authSubscriptionCounter) {
				unlisten();
				return () => {};
			}
			authUnlisten = unlisten;
			const start = authQueue.then(async () => {
				if (token !== authSubscriptionCounter) return;
				await tauriInvoke<unknown>("subscribe_provider_auth", { workspace });
			});
			authQueue = start.catch(() => undefined);
			try {
				await start;
			} catch (error) {
				if (token === authSubscriptionCounter) {
					authUnlisten = null;
					unlisten();
				} else {
					unlisten();
				}
				throw error;
			}
			if (token !== authSubscriptionCounter) return () => {};
			let disposed = false;
			return async () => {
				if (disposed) return;
				disposed = true;
				if (token !== authSubscriptionCounter) {
					if (authUnlisten === unlisten) authUnlisten = null;
					unlisten();
					return;
				}
				authSubscriptionCounter += 1;
				if (authUnlisten === unlisten) authUnlisten = null;
				unlisten();
				const stop = authQueue.then(async () => {
					await tauriInvoke<unknown>("stop_provider_auth");
				});
				authQueue = stop.catch(() => undefined);
				try {
					await stop;
				} catch {
					// The auth stream may already have stopped.
				}
			};
		},
		async openUrl(url: string): Promise<void> {
			await tauriInvoke<unknown>("open_url", { url });
		},
		async setInstallDefaultModel(provider: string, modelId: string): Promise<unknown> {
			return await tauriInvoke<unknown>("set_install_default_model", {
				provider,
				modelId,
			});
		},
		async setInstallDefaultThinking(level: string): Promise<unknown> {
			return await tauriInvoke<unknown>("set_install_default_thinking", { level });
		},
		async setInstallDefaultAgent(definition: string): Promise<unknown> {
			return await tauriInvoke<unknown>("set_install_default_agent", { definition });
		},
		async createWorkspace(body: unknown): Promise<WorkspacesListing> {
			return parseWorkspacesListing(await tauriInvoke<unknown>("create_workspace", { body }));
		},
		async updateWorkspace(workspace: string, patch: unknown): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await tauriInvoke<unknown>("update_workspace", { workspace, patch }),
			);
		},
		async removeWorkspace(workspace: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await tauriInvoke<unknown>("remove_workspace", { workspace }),
			);
		},
		async addWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await tauriInvoke<unknown>("add_workspace_member", { workspace, email }),
			);
		},
		async removeWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await tauriInvoke<unknown>("remove_workspace_member", { workspace, email }),
			);
		},
		async workspaceSupportPreview(workspace: string): Promise<WorkspaceSupportPreview> {
			return parseWorkspaceSupportPreview(
				await tauriInvoke<unknown>("workspace_support_preview", { workspace }),
			);
		},
		async downloadWorkspaceSupport(workspace: string): Promise<SupportBundleReceipt> {
			if ((await resolveHost()) === "mobile") {
				return await downloadSupportBundleViaWebview(workspace);
			}
			const raw = await tauriInvoke<unknown>("download_workspace_support", { workspace });
			if (isRecord(raw) && typeof raw.path === "string") return { path: raw.path };
			if (typeof raw === "string") return { path: raw };
			return { path: "" };
		},
		async workspaceListing(): Promise<WorkspacesListing> {
			return parseWorkspacesListing(await tauriInvoke<unknown>("list_workspaces"));
		},
		async listRuns(): Promise<RunsAnswer> {
			return parseRunsAnswer(await tauriInvoke<unknown>("list_runs"));
		},
		async setWorkspaceDefaultModel(
			workspace: string,
			provider: string,
			modelId: string,
		): Promise<DefaultsState> {
			return parseDefaultsState(
				await tauriInvoke<unknown>("set_workspace_default_model", {
					workspace,
					provider,
					modelId,
				}),
			);
		},
		async setWorkspaceDefaultThinking(
			workspace: string,
			level: string,
		): Promise<DefaultsState> {
			return parseDefaultsState(
				await tauriInvoke<unknown>("set_workspace_default_thinking", { workspace, level }),
			);
		},
		async setWorkspaceDefaultAgent(
			workspace: string,
			definition: string,
		): Promise<DefaultsState> {
			return parseDefaultsState(
				await tauriInvoke<unknown>("set_workspace_default_agent", {
					workspace,
					definition,
				}),
			);
		},
		async workspaceAgents(workspace: string): Promise<AgentsData> {
			return parseAgentsData(await tauriInvoke<unknown>("workspace_agents", { workspace }));
		},
		async reloadAgents(workspace: string): Promise<DefaultsState> {
			return parseDefaultsState(await tauriInvoke<unknown>("reload_agents", { workspace }));
		},
		async listSecrets(workspace: string): Promise<SecretsAnswer> {
			return parseSecretsAnswer(await tauriInvoke<unknown>("list_secrets", { workspace }));
		},
		async putSecret(workspace: string, scope: string, body: SecretWrite): Promise<unknown> {
			return await tauriInvoke<unknown>("put_secret", { workspace, scope, body });
		},
		async rotateSecret(
			workspace: string,
			scope: string,
			name: string,
			value: string,
		): Promise<unknown> {
			return await tauriInvoke<unknown>("rotate_secret", {
				workspace,
				scope,
				name,
				value,
			});
		},
		async deleteSecret(workspace: string, scope: string, name: string): Promise<unknown> {
			return await tauriInvoke<unknown>("delete_secret", { workspace, scope, name });
		},
		async listPeople(): Promise<PeopleAnswer> {
			return parsePeopleAnswer(await tauriInvoke<unknown>("list_people"));
		},
		async addPerson(body: unknown): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(await tauriInvoke<unknown>("add_person", { body }));
		},
		async createInviteLink(email: string): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(
				await tauriInvoke<unknown>("create_invite_link", { email }),
			);
		},
		async createResetLink(email: string): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(
				await tauriInvoke<unknown>("create_reset_link", { email }),
			);
		},
		async revokePersonSessions(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await tauriInvoke<unknown>("revoke_person_sessions", { email }),
			);
		},
		async revokePerson(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(await tauriInvoke<unknown>("revoke_person", { email }));
		},
		async restorePerson(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(await tauriInvoke<unknown>("restore_person", { email }));
		},
		async setPersonModels(email: string, models: string[]): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await tauriInvoke<unknown>("set_person_models", { email, models }),
			);
		},
		async setPersonCanCreate(email: string, canCreate: boolean): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await tauriInvoke<unknown>("set_person_can_create", { email, canCreate }),
			);
		},
		async updateStatus(): Promise<UpdateStatus> {
			return parseUpdateStatus(await tauriInvoke<unknown>("update_status"));
		},
		async updateReleases(includePrerelease: boolean, limit = 20): Promise<UpdateRelease[]> {
			return parseUpdateReleases(
				await tauriInvoke<unknown>("update_releases", { includePrerelease, limit }),
			);
		},
		async updateRelease(tag: string): Promise<UpdateRelease> {
			const parsed = parseUpdateRelease(
				await tauriInvoke<unknown>("update_release", { tag }),
			);
			if (parsed === undefined) throw new Error("gateway: invalid release response");
			return parsed;
		},
		async updateNotes(tags: string[]): Promise<Record<string, string>> {
			return parseUpdateNotes(await tauriInvoke<unknown>("update_notes", { tags }));
		},
		async checkUpdate(): Promise<UpdateStatus> {
			return parseUpdateStatus(await tauriInvoke<unknown>("check_update"));
		},
		async applyUpdate(options?: ApplyUpdateOptions): Promise<UpdateStatus> {
			return parseUpdateStatus(
				await tauriInvoke<unknown>("apply_update", {
					tag: options?.tag ?? null,
					drain: options?.drain ?? null,
					cleanVMs: options?.cleanVMs ?? null,
				}),
			);
		},
		async restartUpdate(): Promise<unknown> {
			return await tauriInvoke<unknown>("restart_update");
		},
		async rollbackUpdate(): Promise<UpdateStatus> {
			return parseUpdateStatus(await tauriInvoke<unknown>("rollback_update"));
		},
		async setUpdateSettings(settings: UpdateSettingsInput): Promise<UpdateStatus> {
			return parseUpdateStatus(
				await tauriInvoke<unknown>("set_update_settings", {
					channel: settings.channel ?? null,
					autoCheck: settings.autoCheck ?? null,
				}),
			);
		},
		subscribeGateway,
		gateways: {
			read: readStore,
			subscribe(listener: () => void): () => void {
				storeListeners.add(listener);
				return () => {
					storeListeners.delete(listener);
				};
			},
			switch: switchGateway,
			check: checkGateway,
			add: addGateway,
			replaceToken,
			passkeyBegin,
			passkeyPoll,
			passkeyCancel,
			update: updateGateway,
			forget: forgetGateway,
			requestNew(): void {
				try {
					window.localStorage.setItem(NEW_FLAG, "1");
				} catch {
					// The window still opens on the list if storage is blocked.
				}
			},
			hasNewRequest(): boolean {
				try {
					return window.localStorage.getItem(NEW_FLAG) === "1";
				} catch {
					return false;
				}
			},
			clearNewRequest(): void {
				try {
					window.localStorage.removeItem(NEW_FLAG);
				} catch {
					// Nothing to clear when storage is blocked.
				}
			},
		},
	};
	return watchGatewayDown(bridge);
}
