import fixture from "../../desktop/testdata/view.json" with { type: "json" };
import type {
	AccountPasskey,
	AccountPasskeysAnswer,
	AgentsData,
	ApplyUpdateOptions,
	AppBridge,
	ConnectInput,
	ConnectResult,
	DefaultsState,
	DesktopHandoffAction,
	DesktopHandoffDecision,
	DesktopHandoffInfo,
	DesktopHandoffStart,
	DesktopHandoffStatus,
	DraftAttachment,
	DoorReport,
	EntryPage,
	GatewayBridge,
	GatewayEvent,
	GatewayInfo,
	GatewayPatch,
	GatewayState,
	GatewayStore,
	Host,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
	Person,
	PeopleAnswer,
	PasskeyCredentialOptions,
	PasskeyHandoffPoll,
	PasskeyHandoffRequest,
	PersonLinkAnswer,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RunFinishedNotice,
	RunRow,
	RunsAnswer,
	SecretsAnswer,
	SecretMeta,
	SecretAnswerInput,
	SecretRemoveInput,
	SecretAnswerResult,
	SecretWrite,
	SlashCommand,
	SessionDevice,
	SessionDevicesAnswer,
	SessionInfo,
	ShellSnapshot,
	SupportBundleReceipt,
	UpdateRelease,
	UpdateSettingsInput,
	UpdateStatus,
	WindowName,
	WorkspaceEngineInfo,
	WorkspaceEntry,
	WorkspacesListing,
	WorkspaceSupportPreview,
} from "./bridgeContract";
import {
	defaultHostCapabilities,
	defaultInputCapabilities,
	normalizeHostCapabilities,
	normalizeInputCapabilities,
	normalizeLayoutMode,
} from "./capabilities";
import type { WireView } from "./wire";

const STORAGE_KEY = "acornd.gateways.v1";
const CHANGE_EVENT = "acornd:gateways";
const NEW_FLAG = "acornd.gateways.new";
const CONNECT_DELAY_MS = 300;

function seed(): GatewayStore {
	return {
		activeId: "coding",
		gateways: [
			{
				id: "coding",
				name: "coding",
				address: "https://coding.tailed76ef.ts.net",
				state: "connected",
				email: "marcelo@waisman.dev",
			},
			{
				id: "home",
				name: "home",
				address: "http://192.168.50.86:7777",
				state: "saved",
				email: "marcelo@waisman.dev",
			},
			{
				id: "studio",
				name: "studio",
				address: "http://100.83.134.125:7777",
				state: "offline",
			},
		],
	};
}

function readGatewayStore(): GatewayStore {
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (raw !== null) {
			const parsed = JSON.parse(raw) as GatewayStore;
			if (
				Array.isArray(parsed.gateways) &&
				parsed.gateways.length > 0 &&
				parsed.gateways.some((gateway) => gateway.id === parsed.activeId)
			) {
				return parsed;
			}
		}
	} catch {
		// Corrupt or unavailable storage: fall back to the seed list.
	}
	return seed();
}

function writeGatewayStore(store: GatewayStore): void {
	try {
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
	} catch {
		// The in-memory event still updates open windows when storage is blocked.
	}
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

function mutate(mutator: (store: GatewayStore) => void): GatewayStore {
	const store = readGatewayStore();
	mutator(store);
	writeGatewayStore(store);
	return store;
}

function switchLocal(id: string): void {
	const current = readGatewayStore();
	const target = current.gateways.find((gateway) => gateway.id === id);
	if (target === undefined) return;
	if (current.activeId === id && target.state === "connected") return;
	mutate((store) => {
		for (const gateway of store.gateways) {
			if (gateway.state === "connected" || gateway.state === "connecting")
				gateway.state = "saved";
		}
		store.activeId = id;
		const next = store.gateways.find((gateway) => gateway.id === id);
		if (next !== undefined) next.state = "connecting";
	});
	window.setTimeout(() => {
		const latest = readGatewayStore();
		if (latest.activeId !== id) return;
		const gateway = latest.gateways.find((entry) => entry.id === id);
		if (gateway === undefined) return;
		mutate((store) => {
			const entry = store.gateways.find((item) => item.id === id);
			if (entry === undefined) return;
			if (entry.address.includes("unreachable") || entry.id === "studio") {
				entry.state = "offline";
			} else {
				entry.state = "connected";
				entry.email = entry.email ?? "marcelo@waisman.dev";
			}
		});
	}, CONNECT_DELAY_MS);
}

function nameFromAddress(address: string): string {
	try {
		const url = new URL(address.includes("://") ? address : `http://${address}`);
		const host = url.hostname;
		if (host === "") return "gateway";
		if (/^\d/.test(host)) return host;
		return host.split(".")[0] || host;
	} catch {
		return "gateway";
	}
}

function uniqueId(store: GatewayStore, name: string): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "gateway";
	let id = base;
	let index = 2;
	while (store.gateways.some((gateway) => gateway.id === id)) {
		id = `${base}-${index}`;
		index += 1;
	}
	return id;
}

export function createPreviewGateways(): GatewayBridge {
	let pendingHandoff: { id: string; request: PasskeyHandoffRequest } | null = null;
	return {
		read(): GatewayStore {
			return readGatewayStore();
		},
		subscribe(listener: () => void): () => void {
			window.addEventListener(CHANGE_EVENT, listener);
			window.addEventListener("storage", listener);
			return () => {
				window.removeEventListener(CHANGE_EVENT, listener);
				window.removeEventListener("storage", listener);
			};
		},
		async switch(id: string): Promise<void> {
			switchLocal(id);
		},
		async check(id: string): Promise<GatewayState> {
			return await new Promise((resolve) => {
				window.setTimeout(() => {
					let result: GatewayState = "saved";
					mutate((store) => {
						const gateway = store.gateways.find((entry) => entry.id === id);
						if (gateway === undefined) return;
						if (gateway.address.includes("unreachable") || gateway.id === "studio") {
							gateway.state = "offline";
							result = "offline";
						} else if (store.activeId === id) {
							gateway.state = "connected";
							gateway.email = gateway.email ?? "marcelo@waisman.dev";
							result = "connected";
						} else {
							gateway.state = "saved";
							gateway.email = gateway.email ?? "marcelo@waisman.dev";
							result = "saved";
						}
					});
					resolve(result);
				}, 180);
			});
		},
		async add(input: ConnectInput): Promise<ConnectResult> {
			const address = input.address.trim();
			if (address === "") return { ok: false, error: "Address is required" };
			const passwordConnect = input.email !== undefined || input.password !== undefined;
			if (passwordConnect) {
				const email = (input.email ?? "").trim();
				const password = input.password ?? "";
				if (email === "") return { ok: false, error: "Email is required" };
				if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
					return { ok: false, error: `"${email}" is not an email address` };
				}
				if (password === "") return { ok: false, error: "Password is required" };
				await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
				if (address.includes("unreachable"))
					return { ok: false, error: "No answer from this address" };
				if (password.length < 12) {
					return { ok: false, error: "password must be at least 12 characters" };
				}
				if (password.toLowerCase().startsWith("wrong")) {
					return { ok: false, error: "that email address and password do not match" };
				}
				const existing = readGatewayStore().gateways.find(
					(gateway) => gateway.address === address,
				);
				if (existing !== undefined) {
					mutate((store) => {
						const gateway = store.gateways.find((entry) => entry.id === existing.id);
						if (gateway !== undefined) gateway.email = email;
					});
					switchLocal(existing.id);
					return { ok: true, id: existing.id };
				}
				const label = input.name.trim() || nameFromAddress(address);
				let newId = "";
				mutate((store) => {
					newId = uniqueId(store, label);
					store.gateways.push({
						id: newId,
						name: label,
						address,
						state: "saved",
						email,
					});
				});
				switchLocal(newId);
				return { ok: true, id: newId };
			}
			const token = input.token.trim();
			if (token === "") return { ok: false, error: "Token or setup code is required" };
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			if (address.includes("unreachable"))
				return { ok: false, error: "No answer from this address" };
			if (token.toLowerCase() === "wrong") {
				return {
					ok: false,
					error: "that is not this install's token or its setup code: read it again with acornd token",
				};
			}
			const existing = readGatewayStore().gateways.find(
				(gateway) => gateway.address === address,
			);
			if (existing !== undefined) {
				switchLocal(existing.id);
				return { ok: true, id: existing.id };
			}
			const label = input.name.trim() || nameFromAddress(address);
			let newId = "";
			mutate((store) => {
				newId = uniqueId(store, label);
				store.gateways.push({
					id: newId,
					name: label,
					address,
					state: "saved",
					email: "marcelo@waisman.dev",
				});
			});
			switchLocal(newId);
			return { ok: true, id: newId };
		},
		async update(id: string, patch: GatewayPatch): Promise<void> {
			mutate((store) => {
				const gateway = store.gateways.find((entry) => entry.id === id);
				if (gateway === undefined) return;
				if (patch.name !== undefined) gateway.name = patch.name;
				if (patch.address !== undefined) gateway.address = patch.address;
			});
		},
		async passkeyBegin(input: PasskeyHandoffRequest): Promise<DesktopHandoffStart> {
			const address = input.address.trim();
			if (address === "") throw new Error("Address is required");
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			if (address.includes("unreachable")) throw new Error("No answer from this address");
			const base = /^https?:\/\//i.test(address)
				? address.replace(/\/+$/, "")
				: `http://${address.replace(/\/+$/, "")}`;
			const id = "preview-handoff";
			pendingHandoff = { id, request: { name: input.name.trim(), address } };
			return {
				id,
				url: `${base}/desktop/connect#${id}`,
				expiresAt: "2026-12-23T12:05:00Z",
			};
		},
		async passkeyPoll(id: string): Promise<PasskeyHandoffPoll> {
			if (pendingHandoff === null || pendingHandoff.id !== id) {
				throw new Error("gateway: no desktop sign-in is waiting");
			}
			const pending = pendingHandoff;
			pendingHandoff = null;
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			const address = pending.request.address;
			const store = readGatewayStore();
			const existing = store.gateways.find((gateway) => gateway.address === address);
			const label = pending.request.name || existing?.name || nameFromAddress(address);
			const gatewayId = existing?.id ?? uniqueId(store, label);
			const gateway: GatewayInfo = {
				id: gatewayId,
				name: label,
				address,
				email: "marcelo@waisman.dev",
				setup: false,
			};
			mutate((draft) => {
				const entry = draft.gateways.find((gateway) => gateway.id === gatewayId);
				if (entry !== undefined) {
					entry.name = label;
					entry.state = "connected";
					entry.email = gateway.email;
				} else {
					draft.gateways.push({
						id: gatewayId,
						name: label,
						address,
						state: "connected",
						email: gateway.email,
					});
				}
				for (const other of draft.gateways) {
					if (
						other.id !== gatewayId &&
						(other.state === "connected" || other.state === "connecting")
					) {
						other.state = "saved";
					}
				}
				draft.activeId = gatewayId;
			});
			return { status: "connected", gateway };
		},
		async passkeyCancel(id: string): Promise<void> {
			if (pendingHandoff?.id === id) pendingHandoff = null;
		},
		async replaceToken(id: string, token: string): Promise<ConnectResult> {
			const value = token.trim();
			if (value === "") return { ok: false, error: "Token or setup code is required" };
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			if (value.toLowerCase() === "wrong") {
				return {
					ok: false,
					error: "that is not this install's token or its setup code: read it again with acornd token",
				};
			}
			let found = false;
			mutate((store) => {
				const gateway = store.gateways.find((entry) => entry.id === id);
				if (gateway === undefined) return;
				found = true;
				gateway.state = store.activeId === id ? "connected" : "saved";
				gateway.email = gateway.email ?? "marcelo@waisman.dev";
			});
			return found ? { ok: true, id } : { ok: false, error: "gateway: not found" };
		},
		async forget(id: string): Promise<void> {
			const store = readGatewayStore();
			const remaining = store.gateways.filter((gateway) => gateway.id !== id);
			if (remaining.length === 0) {
				writeGatewayStore({ gateways: [], activeId: "" });
				return;
			}
			const wasActive = store.activeId === id;
			const next = remaining[0]!;
			if (wasActive) {
				for (const gateway of remaining) {
					if (gateway.state === "connecting") gateway.state = "saved";
				}
				next.state = "saved";
				writeGatewayStore({ gateways: remaining, activeId: next.id });
				switchLocal(next.id);
			} else {
				writeGatewayStore({ gateways: remaining, activeId: store.activeId });
			}
		},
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
	};
}

function previewRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function previewClone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function previewText(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function previewBool(value: unknown, fallback = false): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function previewStrings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

function previewSlug(title: string): string {
	const slug = title
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug === "" ? "workspace" : slug;
}

export interface PreviewBridgeOptions {
	capabilities?: Partial<HostCapabilities> | undefined;
	inputCapabilities?: Partial<InputCapabilities> | undefined;
	input?: Partial<InputCapabilities> | undefined;
	layout?: LayoutMode | undefined;
	passkeysAvailable?: boolean | undefined;
}

export interface PreviewBridge extends AppBridge {
	setLayout(mode: LayoutMode): void;
	setInputCapabilities(input: Partial<InputCapabilities>): void;
	emitLifecycle(event: LifecycleEvent): void;
	emitBack(): void;
	emitSessionLost(): void;
}

function previewUrlOverrides(): {
	host: Host | null;
	layout: LayoutMode | null;
	input: Partial<InputCapabilities> | undefined;
} {
	if (typeof window === "undefined") return { host: null, layout: null, input: undefined };
	const params = new URLSearchParams(window.location.search);
	const hostParam = params.get("host");
	const host: Host | null =
		hostParam === "desktop" || hostParam === "mobile" || hostParam === "web" ? hostParam : null;
	const input: Partial<InputCapabilities> = {};
	const preset = params.get("input");
	if (preset === "touch") {
		input.touch = true;
		input.hover = false;
		input.pointer = "coarse";
	} else if (preset === "mouse" || preset === "desktop") {
		input.touch = false;
		input.hover = true;
		input.pointer = "fine";
	}
	const touch = params.get("touch");
	if (touch === "1" || touch === "true") input.touch = true;
	if (touch === "0" || touch === "false") input.touch = false;
	const hover = params.get("hover");
	if (hover === "1" || hover === "true") input.hover = true;
	if (hover === "0" || hover === "false") input.hover = false;
	const pointer = params.get("pointer");
	if (pointer === "coarse" || pointer === "fine") input.pointer = pointer;
	return {
		host,
		layout: normalizeLayoutMode(params.get("layout")),
		input: Object.keys(input).length === 0 ? undefined : input,
	};
}

export function createPreviewBridge(options: PreviewBridgeOptions = {}): PreviewBridge {
	const urlOverrides = previewUrlOverrides();
	const host = options.capabilities?.host ?? urlOverrides.host ?? "desktop";
	const capabilities = normalizeHostCapabilities({
		...defaultHostCapabilities(host),
		...(options.capabilities ?? {}),
		host,
	});
	const defaultInput = defaultInputCapabilities(host);
	let input: InputCapabilities = normalizeInputCapabilities(
		{
			...defaultInput,
			...(urlOverrides.input ?? {}),
			...(options.input ?? {}),
			...(options.inputCapabilities ?? {}),
		},
		defaultInput,
	);
	let layout: LayoutMode = options.layout ?? urlOverrides.layout ?? "wide";
	const layoutHandlers = new Set<(mode: LayoutMode) => void>();
	const inputHandlers = new Set<(input: InputCapabilities) => void>();
	const lifecycleHandlers = new Set<(event: LifecycleEvent) => void>();
	const backHandlers = new Set<() => void>();
	const onboardingHandlers = new Set<() => void>();
	let remote: RemoteStatus = { configured: false };
	const previewReleases: UpdateRelease[] = [
		{
			tag: "v0.15.0-rc.1",
			name: "v0.15.0-rc.1",
			notes: "- Preview build of the next release",
			publishedAt: "2026-12-16T09:00:00Z",
			prerelease: true,
			downloadSize: 43_000_000,
			workerSize: 12_000_000,
			relation: "newer",
		},
		{
			tag: "v0.14.4",
			name: "v0.14.4",
			notes: "- Faster transcript paging\n- Secrets proxy retries\n- Fix workspace wake race",
			publishedAt: "2026-12-14T09:00:00Z",
			prerelease: false,
			downloadSize: 42_000_000,
			workerSize: 12_000_000,
			relation: "newer",
		},
		{
			tag: "v0.14.3",
			name: "v0.14.3",
			notes: "- Remote access details",
			publishedAt: "2026-12-10T09:00:00Z",
			prerelease: false,
			downloadSize: 42_000_000,
			workerSize: 12_000_000,
			relation: "newer",
		},
		{
			tag: "v0.14.2",
			name: "v0.14.2",
			notes: "- Current build",
			publishedAt: "2026-12-01T09:00:00Z",
			prerelease: false,
			downloadSize: 42_000_000,
			workerSize: 12_000_000,
			relation: "running",
		},
	];
	const previewReleaseNotes: Record<string, string> = Object.fromEntries(
		previewReleases.map((release) => [release.tag, release.notes]),
	);
	let providerAllowlistState: Record<string, string[]> = {
		anthropic: ["sonnet-4.5", "haiku-4.5"],
		openai: ["gpt-5.2", "gpt-5.2-mini"],
	};
	const providerCatalogData = [
		{
			id: "anthropic",
			name: "Anthropic",
			authenticated: true,
			authType: "oauth",
			authTypes: ["oauth", "api_key"],
			models: [
				{
					id: "sonnet-4.5",
					name: "sonnet-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
				{
					id: "haiku-4.5",
					name: "haiku-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium"],
				},
				{
					id: "opus-4.5",
					name: "opus-4.5",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
			],
		},
		{
			id: "openai",
			name: "OpenAI",
			authenticated: true,
			authType: "api_key",
			authTypes: ["api_key"],
			models: [
				{
					id: "gpt-5.2",
					name: "gpt-5.2",
					contextWindow: 400000,
					thinkingLevels: ["off", "low", "medium", "high"],
				},
				{
					id: "gpt-5.2-mini",
					name: "gpt-5.2-mini",
					contextWindow: 400000,
					thinkingLevels: ["off", "low", "medium"],
				},
				{
					id: "o4-mini",
					name: "o4-mini",
					contextWindow: 200000,
					thinkingLevels: ["off", "low", "medium"],
				},
			],
		},
		{
			id: "google",
			name: "Google",
			authenticated: false,
			authTypes: ["api_key"],
			models: [
				{
					id: "gemini-2.5-pro",
					name: "gemini-2.5-pro",
					contextWindow: 1000000,
					thinkingLevels: ["low", "high"],
				},
			],
		},
	];
	let previewSession: SessionInfo = {
		setup: false,
		email: "marcelo@waisman.dev",
		signedIn: true,
		verified: true,
	};
	let previewHandoffStatus: DesktopHandoffStatus = "pending";
	let previewDevices: SessionDevice[] = [
		{
			id: "dev-desktop",
			client: "desktop",
			label: "This computer",
			created: "2026-12-01T10:00:00Z",
			last_seen: "2026-12-23T12:00:00Z",
			expires_at: "2027-06-21T12:00:00Z",
			current: true,
		},
		{
			id: "dev-phone",
			client: "mobile",
			label: "Phone",
			created: "2026-12-10T10:00:00Z",
			last_seen: "2026-12-22T12:00:00Z",
			expires_at: "2027-06-20T12:00:00Z",
			current: false,
		},
	];
	let previewPasskeys: AccountPasskey[] = [
		{
			id: "pk-laptop",
			name: "Laptop",
			created: "2026-12-01T10:00:00Z",
			rp_id: "coding.tailed76ef.ts.net",
		},
	];
	const passkeysEnabled = options.passkeysAvailable ?? true;
	function requirePreviewPasskeys(): void {
		if (!passkeysEnabled) throw new Error("passkeys are not available on this host");
	}
	const sessionLostHandlers = new Set<() => void>();
	async function finishClaim(address: string, email: string, name: string): Promise<GatewayInfo> {
		const value = address.trim();
		if (value === "") throw new Error("Address is required");
		await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
		if (value.includes("unreachable")) {
			throw new Error("No answer from this address");
		}
		const label = name.trim() || nameFromAddress(value);
		previewSession = {
			setup: false,
			email: email.trim(),
			signedIn: true,
			verified: true,
		};
		return {
			id: nameFromAddress(value),
			name: label,
			address: value,
			email: email.trim(),
			setup: false,
		};
	}
	function tokenLogin(secret: string): SessionInfo {
		const value = secret.trim();
		if (value === "") throw new Error("Token or setup code is required");
		if (value.toLowerCase() === "wrong") throw new Error("that token was not right");
		previewSession = {
			...previewSession,
			signedIn: true,
			verified: true,
			email: previewSession.email || "marcelo@waisman.dev",
		};
		return { ...previewSession };
	}

	function finishPreviewWindow(): void {
		const params = new URLSearchParams(window.location.search);
		params.delete("view");
		const query = params.toString();
		window.history.pushState(
			{},
			"",
			`${window.location.pathname}${query === "" ? "" : `?${query}`}`,
		);
		window.dispatchEvent(new PopStateEvent("popstate"));
	}
	function previewLinkAnswer(kind: "invite" | "reset", expires: string): PersonLinkAnswer {
		const token = kind === "invite" ? "ABCDEFGH23456789" : "JKMNPRSTUVWXYZ23";
		const code = `${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}-${token.slice(12, 16)}`;
		return previewClone({
			people,
			url: `/${kind}#${token}`,
			code,
			expires,
		});
	}
	const workspacesDir = "/home/marcelo/acornd/workspaces";
	const workspacePath = (name: string) => `${workspacesDir}/${name}`;
	const nowIso = () => new Date().toISOString();
	const today = () => new Date().toISOString().slice(0, 10);
	let workspaces: WorkspaceEntry[] = [
		{
			name: "personal",
			path: workspacePath("personal"),
			title: "Personal",
			personal: true,
			kind: "personal",
			members: [{ email: "marcelo@waisman.dev", role: "owner" }],
			image: "",
			network: "on",
			private: false,
			keep_alive: false,
			engine: "bwrap",
			disable_vm_nesting: false,
			disable_devices: false,
			running: true,
			can_administer: true,
			status: "ready",
			stage: "",
			error: "",
		},
		{
			name: "acornd",
			path: workspacePath("acornd"),
			title: "acornd",
			personal: false,
			kind: "room",
			members: [
				{ email: "marcelo@waisman.dev", role: "owner" },
				{ email: "sofia@example.com", role: "guest" },
			],
			image: "node:26-alpine",
			network: "on",
			private: true,
			keep_alive: false,
			engine: "bwrap",
			disable_vm_nesting: false,
			disable_devices: false,
			running: true,
			can_administer: true,
			status: "ready",
			stage: "",
			error: "",
		},
		{
			name: "site",
			path: workspacePath("site"),
			title: "site",
			personal: false,
			kind: "room",
			members: [{ email: "marcelo@waisman.dev", role: "owner" }],
			image: "node:26-alpine",
			network: "on",
			private: false,
			keep_alive: true,
			engine: "youki",
			disable_vm_nesting: false,
			disable_devices: false,
			running: true,
			can_administer: true,
			status: "ready",
			stage: "",
			error: "",
		},
	];
	const engines: WorkspaceEngineInfo[] = [
		{
			name: "bwrap",
			default: true,
			isolated: true,
			installed: true,
			version: "0.11.0",
			substitutes: true,
			problem: "",
		},
		{
			name: "youki",
			default: false,
			isolated: true,
			installed: true,
			version: "0.5.0",
			substitutes: true,
			problem: "",
		},
		{
			name: "microsandbox",
			default: false,
			isolated: true,
			installed: false,
			version: "",
			substitutes: true,
			problem: "needs /dev/kvm",
		},
	];
	const supportPreview: WorkspaceSupportPreview = {
		workspace: "acornd",
		created: "2026-12-17T14:02:11Z",
		files: [
			{ name: "workspace/state.json", size: 18432 },
			{ name: "workspace/worker.log", size: 210000 },
			{ name: "system/processes.txt", size: 4096 },
		],
		redactions: ["secret values", "home paths"],
		warnings: [],
	};
	const runs: RunRow[] = [
		{
			workspace: "acornd",
			conversationId: "1",
			title: "Refactor the SSE hub",
			running: true,
			updatedAt: 1_798_000_000_000,
			tokens: 12300,
			cost: 0.42,
			model: "sonnet-4.5",
			thinking: "medium",
		},
		{
			workspace: "site",
			conversationId: "2",
			title: "Budget page: images",
			running: true,
			updatedAt: 1_797_999_940_000,
			tokens: 5400,
			cost: 0.19,
			model: "sonnet-4.5",
			thinking: "low",
		},
		{
			workspace: "site",
			conversationId: "3",
			title: "Nightly docs build",
			running: true,
			updatedAt: 1_797_999_880_000,
			tokens: 2100,
			cost: 0.08,
			model: "haiku-4.5",
			thinking: "medium",
		},
	];
	const agentsData: AgentsData = {
		defaults: [
			{
				layer: "global",
				path: "/home/marcelo/.config/acornd/defaults.json",
				contributes: { model: "sonnet-4.5", thinking: "medium" },
			},
		],
		skills: [
			{ name: "go-tests", description: "Run Go tests and read failures" },
			{ name: "ui-check", description: "Check the console in a headless browser" },
		],
		agents: [
			{
				name: "general",
				description: "The agent every conversation has.",
				source: "built-in",
				layer: "built-in",
				resolved: {
					name: "general",
					description: "The agent every conversation has.",
					source: "built-in",
					model: "sonnet-4.5",
					thinking: "medium",
					instructions: "You are the general agent.",
					skills: ["go-tests", "ui-check"],
					allowTools: ["read", "bash", "edit", "write"],
					denyTools: [],
					guards: [
						{
							tool: "bash",
							arg: "command",
							pattern: "rm -rf",
							outside: false,
							reason: "never delete the workspace root",
						},
					],
					layers: [
						{
							layer: "built-in",
							path: "built-in",
							contributes: { model: "sonnet-4.5", thinking: "medium" },
						},
					],
				},
			},
			{
				name: "reviewer",
				description: "Reads a diff and writes notes, never edits.",
				source: "agents/reviewer.md",
				layer: "global",
				resolved: {
					name: "reviewer",
					description: "Reads a diff and writes notes, never edits.",
					source: "agents/reviewer.md",
					model: "sonnet-4.5",
					thinking: "high",
					instructions: "Review diffs and report findings without editing files.",
					skills: ["go-tests"],
					allowTools: ["read", "bash"],
					denyTools: ["edit", "write"],
					guards: [
						{
							tool: "bash",
							arg: "command",
							pattern: "git push",
							outside: false,
							reason: "never push from a review agent",
						},
					],
					layers: [
						{
							layer: "global",
							path: "agents/reviewer.md",
							contributes: { model: "sonnet-4.5", thinking: "high" },
						},
					],
				},
			},
		],
	};
	const defaults: DefaultsState = {
		workspaceDefaults: { model: undefined, thinking: undefined, agent: undefined },
		installDefaults: {
			model: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "medium" },
			thinking: "medium",
			agent: "general",
		},
		defaultModel: { provider: "anthropic", modelId: "sonnet-4.5", thinkingLevel: "medium" },
		defaultThinking: "medium",
		defaultAgent: "general",
		origins: { model: "install", thinking: "install", agent: "install" },
		defaults: [
			{
				layer: "global",
				path: "/home/marcelo/.config/acornd/defaults.json",
				contributes: {
					model: "anthropic/sonnet-4.5",
					thinking: "medium",
					agent: "general",
				},
			},
		],
		agents: [
			{
				name: "general",
				description: "The agent every conversation has.",
				source: "built-in",
				layer: "built-in",
			},
			{
				name: "reviewer",
				description: "Reads a diff and writes notes, never edits.",
				source: "agents/reviewer.md",
				layer: "global",
			},
		],
		skills: previewClone(agentsData.skills),
		admin: true,
		role: "owner",
		canMakeRoom: true,
	};
	const secretWorkspacePath = workspacePath("acornd");
	let secrets: SecretsAnswer = {
		workspace: { name: "acornd", path: secretWorkspacePath },
		global: [
			{
				name: "GITHUB_TOKEN",
				description: "push to the repo and read issues",
				scope: "global",
				workspace: undefined,
				hosts: ["api.github.com"],
				substitution: { headers: false, query: false, body: false },
				allowEnv: true,
				rotatedAt: "2026-12-10T09:00:00Z",
				overrides: false,
				overridden: false,
				source: undefined,
			},
			{
				name: "OPENAI_API_KEY",
				description: "model calls for the console",
				scope: "global",
				workspace: undefined,
				hosts: ["api.openai.com"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: false,
				rotatedAt: "2026-12-08T11:30:00Z",
				overrides: false,
				overridden: false,
				source: undefined,
			},
		],
		own: [
			{
				name: "NPM_TOKEN",
				description: "publish packages",
				scope: "workspace",
				workspace: secretWorkspacePath,
				hosts: ["registry.npmjs.org"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: false,
				rotatedAt: "2026-12-12T15:45:00Z",
				overrides: false,
				overridden: false,
				source: undefined,
			},
		],
		effective: [
			{
				name: "GITHUB_TOKEN",
				description: "push to the repo and read issues",
				scope: "global",
				workspace: undefined,
				hosts: ["api.github.com"],
				substitution: { headers: false, query: false, body: false },
				allowEnv: true,
				rotatedAt: "2026-12-10T09:00:00Z",
				overrides: false,
				overridden: false,
				source: "global",
			},
			{
				name: "NPM_TOKEN",
				description: "publish packages",
				scope: "workspace",
				workspace: secretWorkspacePath,
				hosts: ["registry.npmjs.org"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: false,
				rotatedAt: "2026-12-12T15:45:00Z",
				overrides: false,
				overridden: false,
				source: "workspace",
			},
			{
				name: "OPENAI_API_KEY",
				description: "model calls for the console",
				scope: "global",
				workspace: undefined,
				hosts: ["api.openai.com"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: false,
				rotatedAt: "2026-12-08T11:30:00Z",
				overrides: false,
				overridden: false,
				source: "global",
			},
		],
	};
	let people: Person[] = [
		{
			email: "marcelo@waisman.dev",
			name: "Marcelo",
			role: "admin",
			state: "active",
			models: [],
			can_create: true,
			created: "2026-11-01",
			last_seen: "2026-12-17",
			has_password: true,
		},
		{
			email: "sofia@example.com",
			name: "Sofia",
			role: "member",
			state: "active",
			models: ["anthropic/sonnet-4.5", "openai/gpt-5.2"],
			can_create: true,
			created: "2026-11-20",
			last_seen: "2026-12-16",
			has_password: true,
		},
		{
			email: "guest@example.com",
			name: "Guest",
			role: "member",
			state: "invited",
			models: ["anthropic/haiku-4.5"],
			can_create: false,
			created: "2026-12-15",
			last_seen: undefined,
			has_password: false,
		},
	];
	let updateStatusData: UpdateStatus = {
		current: "v0.14.2",
		latest: "v0.14.4",
		notes: "- Faster transcript paging\n- Secrets proxy retries\n- Fix workspace wake race",
		channel: "releases",
		autoCheck: true,
		checking: false,
		downloadSize: 42_000_000,
		workerSize: 12_000_000,
		available: true,
		failed: "",
		restartRequired: false,
		backups: [],
		runsActive: true,
		runs: [
			{ workspace: "acornd", runs: 2 },
			{ workspace: "site", runs: 1 },
		],
	};

	function listing(): WorkspacesListing {
		return previewClone({ workspacesDir, workspaces, engines });
	}

	function rebuildSecrets(): void {
		const global = previewClone(secrets.global)
			.map((secret) => ({
				...secret,
				overrides: false,
				overridden: false,
				source: undefined,
			}))
			.sort((left, right) => left.name.localeCompare(right.name));
		const own = previewClone(secrets.own)
			.map((secret) => ({
				...secret,
				overrides: false,
				overridden: false,
				source: undefined,
			}))
			.sort((left, right) => left.name.localeCompare(right.name));
		const ownNames = new Set(own.map((secret) => secret.name));
		const globalNames = new Set(global.map((secret) => secret.name));
		for (const secret of global) secret.overridden = ownNames.has(secret.name);
		for (const secret of own) secret.overrides = globalNames.has(secret.name);
		const effective: SecretMeta[] = [];
		for (const secret of global) {
			if (secret.overridden === true) continue;
			effective.push({ ...secret, source: "global" });
		}
		for (const secret of own) effective.push({ ...secret, source: "workspace" });
		secrets = { ...secrets, global, own, effective };
	}

	function patchWorkspaceEntry(workspace: string, patch: unknown): void {
		const entry = workspaces.find((item) => item.name === workspace);
		if (entry === undefined) return;
		const record = previewRecord(patch);
		if (typeof record.title === "string") entry.title = record.title;
		if (typeof record.kind === "string") {
			entry.kind = record.kind;
			entry.personal = record.kind === "personal";
		}
		if (typeof record.image === "string") entry.image = record.image;
		if (typeof record.network === "string") entry.network = record.network;
		if (typeof record.private === "boolean") entry.private = record.private;
		if (typeof record.keep_alive === "boolean") entry.keep_alive = record.keep_alive;
		if (typeof record.engine === "string") entry.engine = record.engine;
		if (typeof record.disable_vm_nesting === "boolean") {
			entry.disable_vm_nesting = record.disable_vm_nesting;
		}
		if (typeof record.disable_devices === "boolean") {
			entry.disable_devices = record.disable_devices;
		}
	}

	function secretListFor(scope: string, workspace: string): SecretMeta[] {
		if (scope === "global" || scope === "install") return secrets.global;
		if (secrets.workspace === undefined) {
			secrets = {
				...secrets,
				workspace: { name: workspace, path: workspacePath(workspace) },
			};
		}
		return secrets.own;
	}

	return {
		kind: "preview",
		async initialize(): Promise<void> {},
		async snapshot(): Promise<ShellSnapshot> {
			return { version: "0.1.0-spike", view: fixture as unknown as WireView };
		},
		async capabilities(): Promise<HostCapabilities> {
			return { ...capabilities };
		},
		async inputCapabilities(): Promise<InputCapabilities> {
			return { ...input };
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
			lifecycleHandlers.add(handler);
			return () => {
				lifecycleHandlers.delete(handler);
			};
		},
		async onBack(handler: () => void): Promise<() => void> {
			backHandlers.add(handler);
			return () => {
				backHandlers.delete(handler);
			};
		},
		async notifyRunFinished(_run: RunFinishedNotice): Promise<void> {},
		async notifySecretNeeded(): Promise<void> {},
		setLayout(mode: LayoutMode): void {
			if (layout === mode) return;
			layout = mode;
			for (const handler of [...layoutHandlers]) handler(mode);
		},
		setInputCapabilities(next: Partial<InputCapabilities>): void {
			const normalized = normalizeInputCapabilities({ ...input, ...next }, input);
			if (
				normalized.touch === input.touch &&
				normalized.hover === input.hover &&
				normalized.pointer === input.pointer
			) {
				return;
			}
			input = normalized;
			for (const handler of [...inputHandlers]) handler({ ...input });
		},
		emitLifecycle(event: LifecycleEvent): void {
			for (const handler of [...lifecycleHandlers]) handler(event);
		},
		emitBack(): void {
			for (const handler of [...backHandlers]) handler();
		},
		emitSessionLost(): void {
			for (const handler of [...sessionLostHandlers]) handler();
		},
		async openWindow(name: WindowName): Promise<void> {
			const params = new URLSearchParams(window.location.search);
			params.set("view", name);
			window.history.pushState({}, "", `${window.location.pathname}?${params.toString()}`);
			window.dispatchEvent(new PopStateEvent("popstate"));
		},
		async currentWindowLabel(): Promise<string | null> {
			return null;
		},
		async onMenuEvent(): Promise<() => void> {
			return () => {};
		},
		async onGatewayChanged(): Promise<() => void> {
			return () => {};
		},
		async probeGateway(address: string): Promise<SessionInfo> {
			const value = address.trim();
			if (value === "") throw new Error("Address is required");
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			if (value.includes("unreachable")) {
				throw new Error("No answer from this address");
			}
			return { ...previewSession };
		},
		async passkeysAvailable(): Promise<boolean> {
			return passkeysEnabled;
		},
		async desktopHandoffInfo(requestId: string): Promise<DesktopHandoffInfo> {
			const id = requestId.trim();
			if (id === "") throw new Error("this desktop sign-in link is missing its request");
			return {
				label: "Desktop app",
				status: previewHandoffStatus,
				expiresAt: "2026-12-23T12:05:00Z",
			};
		},
		async desktopHandoffDecision(
			requestId: string,
			decision: DesktopHandoffAction,
		): Promise<DesktopHandoffDecision> {
			const id = requestId.trim();
			if (id === "") throw new Error("this desktop sign-in link is missing its request");
			await new Promise((resolve) => window.setTimeout(resolve, CONNECT_DELAY_MS));
			if (previewHandoffStatus !== "pending") {
				throw new Error(
					"this desktop sign-in expired or was cancelled: start again from the desktop app",
				);
			}
			previewHandoffStatus = decision === "approve" ? "approved" : "cancelled";
			return { status: previewHandoffStatus };
		},
		async claimGateway(
			address: string,
			_code: string,
			email: string,
			name: string,
			_password: string,
		): Promise<GatewayInfo> {
			return await finishClaim(address, email, name);
		},
		async claimGatewayPasskey(
			address: string,
			_code: string,
			email: string,
			name: string,
			_options?: PasskeyCredentialOptions,
		): Promise<GatewayInfo> {
			requirePreviewPasskeys();
			return await finishClaim(address, email, name);
		},
		async signIn(secret: string): Promise<SessionInfo> {
			return tokenLogin(secret);
		},
		async signInPassword(email: string, password: string): Promise<SessionInfo> {
			const address = email.trim();
			if (address === "" || !address.includes("@")) {
				throw new Error(`"${email}" is not an email address`);
			}
			if (password.length < 12) {
				throw new Error("password must be at least 12 characters");
			}
			previewSession = {
				...previewSession,
				setup: false,
				signedIn: true,
				verified: true,
				email: address,
			};
			return { ...previewSession };
		},
		async signInPasskey(): Promise<SessionInfo> {
			requirePreviewPasskeys();
			previewSession = {
				...previewSession,
				setup: false,
				signedIn: true,
				verified: true,
				email: previewSession.email || "marcelo@waisman.dev",
			};
			return { ...previewSession };
		},
		async signInToken(secret: string): Promise<SessionInfo> {
			return tokenLogin(secret);
		},
		async verifySession(password: string): Promise<SessionInfo> {
			if (password === "") throw new Error("a password is required");
			if (password.toLowerCase() === "wrong") throw new Error("that password was not right");
			previewSession = { ...previewSession, verified: true };
			return { ...previewSession };
		},
		async verifySessionPasskey(): Promise<SessionInfo> {
			requirePreviewPasskeys();
			previewSession = { ...previewSession, verified: true };
			return { ...previewSession };
		},
		async listSessions(): Promise<SessionDevicesAnswer> {
			return previewClone({ devices: previewDevices });
		},
		async revokeSession(id: string): Promise<SessionDevicesAnswer> {
			const target = previewDevices.find((device) => device.id === id);
			if (target === undefined) throw new Error("this session is not here");
			previewDevices = previewDevices.filter((device) => device.id !== id);
			if (target.current) {
				previewSession = {
					...previewSession,
					signedIn: false,
					verified: false,
					email: "",
				};
			}
			return previewClone({ devices: previewDevices });
		},
		async signOutAll(): Promise<SessionInfo> {
			previewDevices = [];
			previewSession = { ...previewSession, signedIn: false, verified: false, email: "" };
			return { ...previewSession };
		},
		async changePassword(password: string): Promise<SessionInfo> {
			if (password.length < 12) {
				throw new Error("password must be at least 12 characters");
			}
			if (password.toLowerCase() === "password1234") {
				throw new Error("choose a password that is not in the common-password list");
			}
			return { ...previewSession };
		},
		async redeemLink(token: string, password: string): Promise<SessionInfo> {
			if (token.trim() === "") throw new Error("a link needs a token");
			if (password.length < 12) throw new Error("password must be at least 12 characters");
			previewSession = {
				...previewSession,
				setup: false,
				signedIn: true,
				verified: true,
				email: previewSession.email || "invited@example.com",
			};
			return { ...previewSession };
		},
		async redeemLinkPasskey(
			token: string,
			options?: PasskeyCredentialOptions,
		): Promise<SessionInfo> {
			requirePreviewPasskeys();
			if (token.trim() === "") throw new Error("a link needs a token");
			if (
				options?.password !== undefined &&
				options.password !== "" &&
				options.password.length < 12
			) {
				throw new Error("password must be at least 12 characters");
			}
			previewSession = {
				...previewSession,
				setup: false,
				signedIn: true,
				verified: true,
				email: previewSession.email || "invited@example.com",
			};
			return { ...previewSession };
		},
		async listPasskeys(): Promise<AccountPasskeysAnswer> {
			requirePreviewPasskeys();
			return previewClone({ passkeys: previewPasskeys });
		},
		async addPasskey(passkeyName?: string): Promise<AccountPasskeysAnswer> {
			requirePreviewPasskeys();
			const name = passkeyName?.trim() || "Passkey";
			let id = `pk-${previewPasskeys.length + 1}`;
			while (previewPasskeys.some((passkey) => passkey.id === id)) {
				id = `${id}-new`;
			}
			previewPasskeys = [
				...previewPasskeys,
				{
					id,
					name,
					created: new Date().toISOString(),
					rp_id: "coding.tailed76ef.ts.net",
				},
			];
			return previewClone({ passkeys: previewPasskeys });
		},
		async renamePasskey(id: string, name: string): Promise<AccountPasskeysAnswer> {
			requirePreviewPasskeys();
			const trimmed = name.trim();
			if (trimmed === "") throw new Error("a passkey needs a name");
			if (!previewPasskeys.some((passkey) => passkey.id === id)) {
				throw new Error("that passkey is not on this account");
			}
			previewPasskeys = previewPasskeys.map((passkey) =>
				passkey.id === id ? { ...passkey, name: trimmed } : passkey,
			);
			return previewClone({ passkeys: previewPasskeys });
		},
		async removePasskey(id: string): Promise<AccountPasskeysAnswer> {
			requirePreviewPasskeys();
			if (!previewPasskeys.some((passkey) => passkey.id === id)) {
				throw new Error("that passkey is not on this account");
			}
			previewPasskeys = previewPasskeys.filter((passkey) => passkey.id !== id);
			return previewClone({ passkeys: previewPasskeys });
		},
		async signOut(): Promise<SessionInfo> {
			previewSession = { ...previewSession, signedIn: false, verified: false, email: "" };
			return { ...previewSession };
		},
		async onSessionLost(handler: () => void): Promise<() => void> {
			sessionLostHandlers.add(handler);
			return () => {
				sessionLostHandlers.delete(handler);
			};
		},
		async remoteStatus(): Promise<RemoteStatus> {
			return { ...remote };
		},
		async remotePreview(token: string): Promise<RemotePreview> {
			if (token.trim() === "") throw new Error("a Cloudflare API token is required");
			return {
				zones: [{ name: "acornd.app", id: "zone-acornd", accountId: "account-acornd" }],
			};
		},
		async remoteApply(hostname: string, zone: string, token: string): Promise<RemoteStatus> {
			const target = hostname.trim();
			if (target === "" || zone.trim() === "") {
				throw new Error("a hostname and the zone it belongs to are both needed");
			}
			if (token.trim() === "") throw new Error("a Cloudflare API token is required");
			remote = {
				configured: true,
				hostname: target,
				zoneId: zone.trim(),
				tunnel: "starting",
				restartRequired: true,
				steps: [
					{ name: "tunnel", created: true },
					{ name: "ingress", created: true },
					{ name: "dns", created: true },
				],
			};
			return { ...remote };
		},
		async remoteEnable(): Promise<RemoteEnableResult> {
			remote = { ...remote, restartRequired: false, tunnel: "connected" };
			return { restarting: true };
		},
		async remoteCheck(): Promise<DoorReport> {
			return {
				ok: true,
				status: 200,
				detail: "the hostname answers as this acornd: the public URL reaches its own sign-in, with no Cloudflare Access redirect",
			};
		},
		async onboardingDone(): Promise<void> {
			for (const handler of [...onboardingHandlers]) handler();
		},
		async closeWindow(): Promise<void> {
			finishPreviewWindow();
		},
		async onOnboardingFinished(handler: () => void): Promise<() => void> {
			onboardingHandlers.add(handler);
			return () => {
				onboardingHandlers.delete(handler);
			};
		},
		async listWorkspaces(): Promise<unknown> {
			return {
				workspacesDir: "",
				workspaces: [
					{
						name: "personal",
						title: "Personal",
						kind: "personal",
						personal: true,
						running: true,
						status: "ready",
					},
				],
			};
		},
		async loadWorkspaceStatus(): Promise<unknown> {
			return { status: "ready" };
		},
		async loadWorkspace(workspace: string): Promise<unknown> {
			const entry =
				workspaces.find((item) => item.name === workspace) ??
				workspaces.find((item) => item.personal) ??
				workspaces[0];
			const active =
				entry ??
				({
					name: workspace,
					path: workspacePath(workspace),
					title: workspace === "personal" ? "Personal" : workspace,
					kind: workspace === "personal" ? "personal" : "room",
					personal: workspace === "personal",
					running: true,
					status: "ready",
					members: [],
				} as WorkspaceEntry);
			return {
				workspace: previewClone(active),
				workspaces: previewClone(workspaces),
				conversations: [],
				installDefaults: previewClone(defaults.installDefaults),
				workspaceDefaults: previewClone(defaults.workspaceDefaults),
				defaultModel: previewClone(defaults.defaultModel),
				defaultThinking: defaults.defaultThinking,
				defaultAgent: defaults.defaultAgent,
				origins: previewClone(defaults.origins),
				defaults: previewClone(defaults.defaults),
				agents: previewClone(defaults.agents),
				skills: previewClone(defaults.skills),
				admin: true,
				role: "owner",
				canMakeRoom: true,
				can: {
					makeRoom: true,
					create: true,
					fork: true,
					hide: true,
					rename: true,
					model: true,
					administer: true,
				},
			};
		},
		async loadEntries(): Promise<EntryPage> {
			return { entries: fixture.entries, hasMore: false };
		},
		async subscribeGateway(
			_workspace: string,
			_conversation: string,
			_lazy: boolean,
			_handler: (event: GatewayEvent) => void,
		): Promise<() => void> {
			return () => {};
		},
		async createConversation(): Promise<unknown> {
			return { conversation: { id: "preview" }, conversations: [] };
		},
		async selectConversation(): Promise<unknown> {
			return {};
		},
		async sendMessage(): Promise<unknown> {
			return { status: "accepted" };
		},
		async uploadAttachment(
			_workspace: string,
			name: string,
			mime: string,
			bytes: number[],
		): Promise<DraftAttachment> {
			return {
				id: `preview-${name}`,
				name,
				size: bytes.length,
				mime,
			};
		},
		async uploadAttachmentFile(_workspace: string, file: File): Promise<DraftAttachment> {
			return {
				id: `preview-${file.name}`,
				name: file.name,
				size: file.size,
				mime: file.type,
			};
		},
		async withdrawSubmission(): Promise<unknown> {
			return { status: "withdrawn" };
		},
		async abortConversation(): Promise<unknown> {
			return { status: "aborted" };
		},
		async renameConversation(): Promise<unknown> {
			return {};
		},
		async hideConversation(): Promise<unknown> {
			return {};
		},
		async forkConversation(): Promise<unknown> {
			return {};
		},
		async compactConversation(): Promise<unknown> {
			return {};
		},
		async compactPreview(_workspace: string, conversation: string): Promise<unknown> {
			return { conversationId: conversation, entries: 0, turns: 0 };
		},
		async saveDraft(
			_workspace: string,
			_conversation: string,
			text: string,
			attachments: DraftAttachment[],
			_keepalive?: boolean,
		): Promise<unknown> {
			return { text, attachments, updatedAt: Date.now() };
		},
		async fetchCommands(): Promise<SlashCommand[]> {
			return [
				{ name: "compact", description: "Compact the context now", source: "builtin" },
				{
					name: "review",
					description: "Review the current diff with fresh eyes",
					source: "workspace",
					argumentHint: "[paths]",
				},
				{ name: "clear", description: "Start a fresh context", source: "builtin" },
			];
		},
		async answerSecretRequest(
			_workspace: string,
			_conversation: string,
			_requestId: string,
			_input: SecretAnswerInput | SecretRemoveInput,
		): Promise<SecretAnswerResult> {
			return {};
		},
		async cancelSecretRequest(): Promise<void> {},
		async setConversationAgent(): Promise<unknown> {
			return {};
		},
		async providerCatalog(): Promise<unknown> {
			return previewClone({ providers: providerCatalogData });
		},
		async providerAllowlist(): Promise<unknown> {
			return previewClone({ providers: providerAllowlistState });
		},
		async setProviderAllowlist(provider: string, models: string[]): Promise<unknown> {
			if (models.length === 0) delete providerAllowlistState[provider];
			else providerAllowlistState = { ...providerAllowlistState, [provider]: [...models] };
			return previewClone({ providers: providerAllowlistState });
		},
		async startProviderLogin(): Promise<string> {
			return "preview-auth";
		},
		async logoutProvider(): Promise<unknown> {
			return {};
		},
		async refreshProviders(): Promise<unknown> {
			return {};
		},
		async answerProviderAuth(): Promise<unknown> {
			return {};
		},
		async cancelProviderAuth(): Promise<unknown> {
			return {};
		},
		async subscribeProviderAuth(): Promise<() => void> {
			return () => {};
		},
		async openUrl(): Promise<void> {},
		async setInstallDefaultModel(provider: string, modelId: string): Promise<unknown> {
			defaults.installDefaults = {
				...defaults.installDefaults,
				model: { provider, modelId },
			};
			defaults.defaultModel = { provider, modelId };
			return previewClone(defaults);
		},
		async setInstallDefaultThinking(level: string): Promise<unknown> {
			defaults.installDefaults = { ...defaults.installDefaults, thinking: level };
			defaults.defaultThinking = level;
			return previewClone(defaults);
		},
		async setInstallDefaultAgent(definition: string): Promise<unknown> {
			defaults.installDefaults = { ...defaults.installDefaults, agent: definition };
			defaults.defaultAgent = definition;
			return previewClone(defaults);
		},
		async createWorkspace(body: unknown): Promise<WorkspacesListing> {
			const record = previewRecord(body);
			const title =
				previewText(record.title, previewText(record.name, "")).trim() || "Workspace";
			const requested = previewText(record.name, previewSlug(title));
			let name = previewSlug(requested);
			let index = 2;
			while (workspaces.some((item) => item.name === name)) {
				name = `${previewSlug(requested)}-${index}`;
				index += 1;
			}
			const defaultEngine =
				engines.find((engine) => engine.default === true)?.name ?? "bwrap";
			const created: WorkspaceEntry = {
				name,
				path: workspacePath(name),
				title,
				personal: false,
				kind: previewText(record.kind, "room"),
				members: [{ email: "marcelo@waisman.dev", role: "owner" }],
				image: previewText(record.image, ""),
				network: previewText(record.network, "on"),
				private: previewBool(record.private, false),
				keep_alive: previewBool(record.keep_alive, false),
				engine: previewText(record.engine, defaultEngine),
				disable_vm_nesting: previewBool(record.disable_vm_nesting, false),
				disable_devices: previewBool(record.disable_devices, false),
				running: true,
				can_administer: true,
				status: "ready",
				stage: "",
				error: "",
			};
			workspaces = [...workspaces, created];
			return listing();
		},
		async updateWorkspace(workspace: string, patch: unknown): Promise<WorkspacesListing> {
			patchWorkspaceEntry(workspace, patch);
			return listing();
		},
		async removeWorkspace(workspace: string): Promise<WorkspacesListing> {
			workspaces = workspaces.filter((item) => item.name !== workspace || item.personal);
			return listing();
		},
		async addWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			const entry = workspaces.find((item) => item.name === workspace);
			const address = email.trim();
			if (entry !== undefined && address !== "") {
				const members = entry.members ?? [];
				if (!members.some((member) => member.email === address)) {
					entry.members = [...members, { email: address, role: "guest" }];
				}
			}
			return listing();
		},
		async removeWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			const entry = workspaces.find((item) => item.name === workspace);
			const address = email.trim();
			if (entry !== undefined) {
				entry.members = (entry.members ?? []).filter(
					(member) => member.email !== address || member.role === "owner",
				);
			}
			return listing();
		},
		async workspaceSupportPreview(workspace: string): Promise<WorkspaceSupportPreview> {
			return previewClone({ ...supportPreview, workspace });
		},
		async downloadWorkspaceSupport(workspace: string): Promise<SupportBundleReceipt> {
			return { path: `/tmp/acornd-support-${workspace}.tar.gz` };
		},
		async workspaceListing(): Promise<WorkspacesListing> {
			return listing();
		},
		async listRuns(): Promise<RunsAnswer> {
			return previewClone({ runs });
		},
		async setWorkspaceDefaultModel(
			workspace: string,
			provider: string,
			modelId: string,
		): Promise<DefaultsState> {
			void workspace;
			defaults.workspaceDefaults.model = { provider, modelId };
			defaults.defaultModel = {
				...(defaults.defaultModel ?? { provider, modelId }),
				provider,
				modelId,
			};
			defaults.origins = { ...defaults.origins, model: "workspace" };
			return previewClone(defaults);
		},
		async setWorkspaceDefaultThinking(
			workspace: string,
			level: string,
		): Promise<DefaultsState> {
			void workspace;
			defaults.workspaceDefaults.thinking = level;
			defaults.defaultThinking = level;
			defaults.origins = { ...defaults.origins, thinking: "workspace" };
			return previewClone(defaults);
		},
		async setWorkspaceDefaultAgent(
			workspace: string,
			definition: string,
		): Promise<DefaultsState> {
			void workspace;
			defaults.workspaceDefaults.agent = definition;
			defaults.defaultAgent = definition;
			defaults.origins = { ...defaults.origins, agent: "workspace" };
			return previewClone(defaults);
		},
		async workspaceAgents(workspace: string): Promise<AgentsData> {
			void workspace;
			return previewClone(agentsData);
		},
		async reloadAgents(workspace: string): Promise<DefaultsState> {
			void workspace;
			defaults.agents = agentsData.agents.map((agent) => ({
				name: agent.name,
				description: agent.description,
				source: agent.source,
				layer: agent.layer,
			}));
			defaults.skills = previewClone(agentsData.skills);
			return previewClone(defaults);
		},
		async listSecrets(workspace: string): Promise<SecretsAnswer> {
			void workspace;
			return previewClone(secrets);
		},
		async putSecret(workspace: string, scope: string, body: SecretWrite): Promise<unknown> {
			const list = secretListFor(scope, workspace);
			const name = body.name.trim();
			const existing = list.find((secret) => secret.name === name);
			const targetScope = scope === "global" || scope === "install" ? "global" : "workspace";
			const substitution = body.substitution;
			const next: SecretMeta = {
				name,
				description:
					body.description !== undefined && body.description !== ""
						? body.description
						: (existing?.description ?? ""),
				scope: targetScope,
				workspace: targetScope === "workspace" ? secrets.workspace?.path : undefined,
				hosts: body.hosts ?? existing?.hosts ?? [],
				substitution:
					substitution === undefined
						? (existing?.substitution ?? { headers: true, query: false, body: false })
						: {
								headers: substitution.headers ?? false,
								query: substitution.query ?? false,
								body: substitution.body ?? false,
							},
				allowEnv: body.allowEnv ?? existing?.allowEnv ?? true,
				rotatedAt: nowIso(),
				overrides: false,
				overridden: false,
				source: undefined,
			};
			const filtered = list.filter((secret) => secret.name !== name);
			if (targetScope === "global") {
				secrets = { ...secrets, global: [...filtered, next] };
			} else {
				secrets = { ...secrets, own: [...filtered, next] };
			}
			rebuildSecrets();
			return previewClone(secrets);
		},
		async rotateSecret(
			workspace: string,
			scope: string,
			name: string,
			value: string,
		): Promise<unknown> {
			void workspace;
			void value;
			const list = secretListFor(scope, workspace);
			const target = list.find((secret) => secret.name === name);
			if (target !== undefined) target.rotatedAt = nowIso();
			rebuildSecrets();
			return previewClone(secrets);
		},
		async deleteSecret(workspace: string, scope: string, name: string): Promise<unknown> {
			void workspace;
			if (scope === "global" || scope === "install") {
				secrets = {
					...secrets,
					global: secrets.global.filter((secret) => secret.name !== name),
				};
			} else {
				secrets = {
					...secrets,
					own: secrets.own.filter((secret) => secret.name !== name),
				};
			}
			rebuildSecrets();
			return previewClone(secrets);
		},
		async listPeople(): Promise<PeopleAnswer> {
			return previewClone({ people });
		},
		async addPerson(body: unknown): Promise<PersonLinkAnswer> {
			const record = previewRecord(body);
			const email = previewText(record.email).trim();
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			if (email !== "" && !people.some((person) => person.email === email)) {
				people = [
					...people,
					{
						email,
						name: previewText(record.name, "") || undefined,
						role: "member",
						state: "invited",
						models: previewStrings(record.models),
						can_create: previewBool(record.can_create, true),
						created: today(),
						last_seen: undefined,
						has_password: false,
						link: { kind: "invite", expires },
					},
				];
			}
			return previewLinkAnswer("invite", expires);
		},
		async createInviteLink(email: string): Promise<PersonLinkAnswer> {
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			people = people.map((person) =>
				person.email === email ? { ...person, link: { kind: "invite", expires } } : person,
			);
			return previewLinkAnswer("invite", expires);
		},
		async createResetLink(email: string): Promise<PersonLinkAnswer> {
			const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
			people = people.map((person) =>
				person.email === email ? { ...person, link: { kind: "reset", expires } } : person,
			);
			return previewLinkAnswer("reset", expires);
		},
		async revokePersonSessions(_email: string): Promise<PeopleAnswer> {
			return previewClone({ people });
		},
		async revokePerson(email: string): Promise<PeopleAnswer> {
			people = people.map((person) =>
				person.email === email
					? {
							...person,
							state: "revoked",
							has_password: false,
							passkeys: undefined,
							link: undefined,
						}
					: person,
			);
			return previewClone({ people });
		},
		async restorePerson(email: string): Promise<PeopleAnswer> {
			people = people.map((person) =>
				person.email === email
					? {
							...person,
							state: "invited",
							has_password: false,
							passkeys: undefined,
							link: undefined,
						}
					: person,
			);
			return previewClone({ people });
		},
		async setPersonModels(email: string, models: string[]): Promise<PeopleAnswer> {
			people = people.map((person) =>
				person.email === email ? { ...person, models: [...models] } : person,
			);
			return previewClone({ people });
		},
		async setPersonCanCreate(email: string, canCreate: boolean): Promise<PeopleAnswer> {
			people = people.map((person) =>
				person.email === email ? { ...person, can_create: canCreate } : person,
			);
			return previewClone({ people });
		},
		async updateStatus(): Promise<UpdateStatus> {
			return previewClone(updateStatusData);
		},
		async updateReleases(includePrerelease: boolean, limit = 20): Promise<UpdateRelease[]> {
			return previewClone(
				previewReleases
					.filter((release) => includePrerelease || !release.prerelease)
					.slice(0, limit),
			);
		},
		async updateRelease(tag: string): Promise<UpdateRelease> {
			const found = previewReleases.find((release) => release.tag === tag);
			if (found === undefined) throw new Error(`release ${tag} not found`);
			return previewClone({
				...found,
				relation: tag === updateStatusData.current ? "running" : found.relation,
			});
		},
		async updateNotes(tags: string[]): Promise<Record<string, string>> {
			const notes: Record<string, string> = {};
			for (const tag of tags) {
				const note = previewReleaseNotes[tag];
				if (note !== undefined) notes[tag] = note;
			}
			return notes;
		},
		async checkUpdate(): Promise<UpdateStatus> {
			const available =
				updateStatusData.latest !== undefined &&
				updateStatusData.current !== undefined &&
				updateStatusData.latest !== "" &&
				updateStatusData.latest !== updateStatusData.current;
			updateStatusData = {
				...updateStatusData,
				checking: false,
				failed: "",
				available,
			};
			return previewClone(updateStatusData);
		},
		async applyUpdate(options?: ApplyUpdateOptions): Promise<UpdateStatus> {
			updateStatusData = {
				...updateStatusData,
				latest: options?.tag ?? updateStatusData.latest,
				restartRequired: true,
				available: false,
				...(options?.drain === undefined ? {} : { runsActive: false, runs: [] }),
			};
			return previewClone(updateStatusData);
		},
		async restartUpdate(): Promise<unknown> {
			return { restarting: true };
		},
		async rollbackUpdate(): Promise<UpdateStatus> {
			const available =
				updateStatusData.latest !== undefined &&
				updateStatusData.current !== undefined &&
				updateStatusData.latest !== "" &&
				updateStatusData.latest !== updateStatusData.current;
			updateStatusData = {
				...updateStatusData,
				restartRequired: false,
				failed: "",
				checking: false,
				available,
			};
			return previewClone(updateStatusData);
		},
		async setUpdateSettings(settings: UpdateSettingsInput): Promise<UpdateStatus> {
			updateStatusData = {
				...updateStatusData,
				...(settings.channel === undefined ? {} : { channel: settings.channel }),
				...(settings.autoCheck === undefined ? {} : { autoCheck: settings.autoCheck }),
			};
			return previewClone(updateStatusData);
		},
		gateways: createPreviewGateways(),
	};
}
