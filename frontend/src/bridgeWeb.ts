import {
	browserMediaMatcher,
	defaultHostCapabilities,
	defaultInputCapabilities,
	inputCapabilitiesFromMedia,
} from "./capabilities";
import {
	BridgeError,
	GATEWAY_DOWN_CODE,
	GATEWAY_DOWN_MESSAGE,
	isGatewayDownError,
} from "./bridgeContract";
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
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
	PeopleAnswer,
	PasskeyBeginAnswer,
	PasskeyCredentialOptions,
	PasskeyHandoffPoll,
	PasskeyHandoffRequest,
	PersonLinkAnswer,
	ProviderAuthPayload,
	ProviderAuthType,
	RemoteEnableResult,
	RemotePreview,
	RemoteStatus,
	RunsAnswer,
	SecretsAnswer,
	SecretAnswerInput,
	SecretRemoveInput,
	SecretAnswerResult,
	SecretWrite,
	SlashCommand,
	SessionDevicesAnswer,
	SessionInfo,
	ShellSnapshot,
	UpdateRelease,
	UpdateSettingsInput,
	UpdateStatus,
	WindowName,
	WorkspacesListing,
	WorkspaceSupportPreview,
} from "./bridgeContract";
import {
	parseAccountPasskeysAnswer,
	parseDesktopHandoffDecision,
	parseDesktopHandoffInfo,
	parseDoorReport,
	parseRemoteEnable,
	parseRemotePreview,
	parseRemoteStatus,
	parseSessionDevicesAnswer,
	parseSessionInfo,
} from "./onboardingData";
import { createPasskeyCredential, getPasskeyCredential, isWebAuthnAvailable } from "./webauthn";
import { normalizeProviderAuthPayload } from "./providerData";
import { parseUpdateNotes, parseUpdateRelease, parseUpdateReleases } from "./updatesData";
import { parseHttpUrl } from "./lib/httpUrl";
import { parseCommands } from "./slashData";
import {
	parseRouteTarget,
	routeTargetToPath,
	withBasePath,
	withoutBasePath,
	type RouteTarget,
} from "./routes";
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

/** Below this viewport width the web host reports compact layout (the compact shell lands in P3). */
export const WEB_WIDE_MIN_WIDTH = 900;

const SESSION_PATH = "/api/session";
const SESSION_TOKEN_PATH = "/api/session/token";
const SESSION_VERIFY_PATH = "/api/session/verify";
const SESSION_PASSKEY_BEGIN_PATH = "/api/session/passkey/begin";
const SESSION_PASSKEY_FINISH_PATH = "/api/session/passkey/finish";
const SESSION_VERIFY_PASSKEY_BEGIN_PATH = "/api/session/verify/passkey/begin";
const SESSION_VERIFY_PASSKEY_FINISH_PATH = "/api/session/verify/passkey/finish";
const SESSION_DEVICES_PATH = "/api/session/devices";
const SESSION_SIGN_OUT_ALL_PATH = "/api/session/sign-out-all";
const ACCOUNT_PASSWORD_PATH = "/api/account/password";
const ACCOUNT_PASSKEYS_PATH = "/api/account/passkeys";
const ACCOUNT_PASSKEYS_BEGIN_PATH = "/api/account/passkeys/begin";
const ACCOUNT_PASSKEYS_FINISH_PATH = "/api/account/passkeys/finish";
const SETUP_CLAIM_PATH = "/api/setup/claim";
const SETUP_CLAIM_PASSKEY_BEGIN_PATH = "/api/setup/claim/passkey/begin";
const SETUP_CLAIM_PASSKEY_FINISH_PATH = "/api/setup/claim/passkey/finish";
const LINK_REDEEM_PATH = "/api/links/redeem";
const LINK_REDEEM_PASSKEY_BEGIN_PATH = "/api/links/redeem/passkey/begin";
const LINK_REDEEM_PASSKEY_FINISH_PATH = "/api/links/redeem/passkey/finish";
const DESKTOP_HANDOFF_INFO_PATH = "/api/desktop/handoff/info";
const DESKTOP_HANDOFF_DECISION_PATH = "/api/desktop/handoff/decision";
const WORKSPACES_PATH = "/api/workspaces";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function isAbortError(error: unknown): boolean {
	return error instanceof DOMException
		? error.name === "AbortError"
		: error instanceof Error && error.name === "AbortError";
}

function workspacePath(workspace: string, tail: string): string {
	return `${WORKSPACES_PATH}/${encodeURIComponent(workspace)}${tail}`;
}

function conversationPath(workspace: string, conversation: string, tail: string): string {
	return workspacePath(workspace, `/conversations/${encodeURIComponent(conversation)}/${tail}`);
}

function secretPath(workspace: string, scope: string, tail = ""): string {
	if (scope === "global") return `/api/secrets${tail}`;
	if (scope === "workspace") return workspacePath(workspace, `/secrets${tail}`);
	throw new Error("scope must be global or workspace");
}

function answersItsOwnRefusal(path: string): boolean {
	return (
		path === SESSION_PATH ||
		path === SESSION_TOKEN_PATH ||
		path === SESSION_VERIFY_PATH ||
		path.startsWith(`${SESSION_PATH}?`) ||
		path.startsWith("/api/session/passkey/") ||
		path.startsWith("/api/session/verify/passkey/") ||
		path.startsWith("/api/setup/") ||
		path.startsWith("/api/links/redeem")
	);
}

function passkeyBeginAnswer(raw: unknown, needsCeremony: boolean): PasskeyBeginAnswer {
	const record = isRecord(raw) ? raw : {};
	const ceremony = textOf(record.ceremony);
	if (needsCeremony && (ceremony === undefined || ceremony === "")) {
		throw new Error("gateway: invalid passkey response");
	}
	if (!isRecord(record.publicKey)) {
		throw new Error("gateway: invalid passkey response");
	}
	return {
		...(ceremony === undefined || ceremony === "" ? {} : { ceremony }),
		publicKey: record.publicKey,
	};
}

function passkeyCredentialOptions(
	options: PasskeyCredentialOptions | undefined,
): Record<string, unknown> {
	const body: Record<string, unknown> = {};
	if (options?.password !== undefined && options.password !== "") {
		body.password = options.password;
	}
	const name = options?.passkeyName?.trim();
	if (name !== undefined && name !== "") body.passkey_name = name;
	return body;
}

function accountPasskeyPath(id: string, tail: string): string {
	return `${ACCOUNT_PASSKEYS_PATH}/${encodeURIComponent(id)}${tail}`;
}

function contentTypeOf(response: Response): string {
	return response.headers.get("content-type") ?? "";
}

function isHtmlResponse(contentType: string, text: string): boolean {
	if (contentType.toLowerCase().includes("text/html")) return true;
	const start = text.trimStart().toLowerCase();
	return start.startsWith("<!doctype html") || start.startsWith("<html");
}

function gatewayDownError(status?: number): BridgeError {
	return new BridgeError(GATEWAY_DOWN_MESSAGE, {
		...(status === undefined ? {} : { status }),
		code: GATEWAY_DOWN_CODE,
	});
}

/**
 * Turn a non-2xx response into a BridgeError. A JSON refusal carrying an `error` code and a
 * `message` keeps both: the message is what people read, and code/status let slice 6c detect
 * `step_up_required` (403). Plain-text refusals keep the exact gateway sentence.
 *
 * A proxy error page (Cloudflare, nginx, a gateway crash) is HTML, not a sentence. Showing its
 * source in an error box is useless and can fill the view, so the client answers with the one
 * fact it knows: the gateway is down.
 */
export async function responseError(response: Response): Promise<BridgeError> {
	let text = "";
	try {
		text = (await response.text()).trim();
	} catch {
		text = "";
	}
	if (isHtmlResponse(contentTypeOf(response), text)) return gatewayDownError(response.status);
	let code: string | undefined;
	let message = "";
	if (text.startsWith("{")) {
		try {
			const parsed: unknown = JSON.parse(text);
			if (isRecord(parsed)) {
				const parsedError = textOf(parsed.error);
				const parsedMessage = textOf(parsed.message);
				if (parsedError !== undefined && parsedError !== "") {
					code = parsedError;
					message =
						parsedMessage !== undefined && parsedMessage !== ""
							? parsedMessage
							: parsedError;
				} else if (parsedMessage !== undefined && parsedMessage !== "") {
					message = parsedMessage;
				}
			}
		} catch {
			// Not JSON after all; the raw sentence is the answer.
		}
	}
	if (message === "") {
		message = text !== "" ? text : response.statusText || `gateway: status ${response.status}`;
	}
	return new BridgeError(message, { status: response.status, code });
}

export async function failureMessage(response: Response): Promise<string> {
	return (await responseError(response)).message;
}

export async function readJson(response: Response): Promise<unknown> {
	if (typeof response.text === "function") {
		const text = await response.text();
		if (text.trim() === "") return undefined;
		if (isHtmlResponse(contentTypeOf(response), text)) throw gatewayDownError(response.status);
		try {
			const parsed: unknown = JSON.parse(text);
			return parsed;
		} catch {
			throw new Error("gateway: invalid JSON response");
		}
	}
	if (typeof response.json === "function") {
		if (isHtmlResponse(contentTypeOf(response), "")) throw gatewayDownError(response.status);
		const parsed: unknown = await response.json();
		return parsed;
	}
	return undefined;
}

function parseEventData(text: string): unknown {
	if (text === "") return undefined;
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed;
	} catch {
		return text;
	}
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

export function normalizeAttachment(
	raw: unknown,
	fallback: { name: string; size: number; mime: string },
): DraftAttachment {
	if (!isRecord(raw)) throw new Error("attachment upload failed");
	const id = typeof raw.id === "string" ? raw.id : "";
	if (id === "") throw new Error("attachment upload failed");
	const size =
		typeof raw.size === "number" && Number.isFinite(raw.size) ? raw.size : fallback.size;
	return {
		id,
		name: typeof raw.name === "string" && raw.name !== "" ? raw.name : fallback.name,
		size,
		mime: typeof raw.mime === "string" && raw.mime !== "" ? raw.mime : fallback.mime,
	};
}

export function contentDispositionFilename(header: string): string | undefined {
	for (const part of header.split(";")) {
		const trimmed = part.trim();
		const equals = trimmed.indexOf("=");
		if (equals < 0) continue;
		if (trimmed.slice(0, equals).trim().toLowerCase() !== "filename") continue;
		let value = trimmed.slice(equals + 1).trim();
		if (value.startsWith('"')) {
			let out = "";
			let escaped = false;
			for (const ch of value.slice(1)) {
				if (escaped) {
					out += ch;
					escaped = false;
					continue;
				}
				if (ch === "\\") {
					escaped = true;
					continue;
				}
				if (ch === '"') break;
				out += ch;
			}
			value = out;
		}
		const name = value.split(/[/\\]/).pop()?.trim() ?? "";
		if (name !== "" && name !== "." && name !== "..") return name;
	}
	return undefined;
}

export interface SseMessage {
	event: string;
	data: string;
}

/** The text/event-stream parser: chunks may split lines and events at any byte boundary. */
export class SseParser {
	private buffer = "";
	private eventName = "";
	private dataLines: string[] = [];
	retry: number | undefined;

	push(chunk: string): SseMessage[] {
		this.buffer += chunk;
		const messages: SseMessage[] = [];
		let newline = this.buffer.indexOf("\n");
		while (newline >= 0) {
			let line = this.buffer.slice(0, newline);
			this.buffer = this.buffer.slice(newline + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			const message = this.feedLine(line);
			if (message !== null) messages.push(message);
			newline = this.buffer.indexOf("\n");
		}
		return messages;
	}

	finish(): SseMessage[] {
		const messages: SseMessage[] = [];
		if (this.buffer !== "") {
			let line = this.buffer;
			this.buffer = "";
			if (line.endsWith("\r")) line = line.slice(0, -1);
			const message = this.feedLine(line);
			if (message !== null) messages.push(message);
		}
		const last = this.dispatch();
		if (last !== null) messages.push(last);
		return messages;
	}

	private feedLine(line: string): SseMessage | null {
		if (line === "") return this.dispatch();
		if (line.startsWith(":")) return null;
		const colon = line.indexOf(":");
		const field = colon < 0 ? line : line.slice(0, colon);
		let value = colon < 0 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "event") {
			this.eventName = value;
		} else if (field === "data") {
			this.dataLines.push(value);
		} else if (field === "retry") {
			const parsed = Number(value);
			if (Number.isFinite(parsed) && parsed > 0) this.retry = parsed;
		}
		return null;
	}

	private dispatch(): SseMessage | null {
		if (this.eventName === "" && this.dataLines.length === 0) return null;
		const event = this.eventName === "" ? "message" : this.eventName;
		const data = this.dataLines.join("\n");
		this.eventName = "";
		this.dataLines = [];
		return { event, data };
	}
}

function computeLayout(): LayoutMode {
	if (typeof window === "undefined") return "wide";
	return window.innerWidth < WEB_WIDE_MIN_WIDTH ? "compact" : "wide";
}

function computeInput(): InputCapabilities {
	const matcher = browserMediaMatcher();
	return matcher === null ? defaultInputCapabilities("web") : inputCapabilitiesFromMedia(matcher);
}

function pageIsHidden(): boolean {
	return (
		typeof document !== "undefined" &&
		(document.visibilityState === "hidden" || document.hidden === true)
	);
}

export type WebSessionClient = "web" | "mobile";

export function createWebBridge(clientName: WebSessionClient = "web"): AppBridge {
	const capabilities: HostCapabilities = { ...defaultHostCapabilities("web") };

	const layoutHandlers = new Set<(mode: LayoutMode) => void>();
	const inputHandlers = new Set<(input: InputCapabilities) => void>();
	const lifecycleHandlers = new Set<(event: LifecycleEvent) => void>();
	const sessionLostHandlers = new Set<() => void>();
	const gatewayListeners = new Set<() => void>();
	const gatewayChangedHandlers = new Set<(info: GatewayInfo | null) => void>();
	const onboardingHandlers = new Set<() => void>();

	let layout: LayoutMode = computeLayout();
	let layoutAttached = false;
	let mediaQuery: MediaQueryList | undefined;
	let input: InputCapabilities = computeInput();
	let inputAttached = false;
	let inputMediaQueries: MediaQueryList[] = [];

	let lifecycleAttached = false;
	let pageHidden = pageIsHidden();
	let lifecycleStarted = false;
	let lifecycleBackgrounded = pageHidden;
	let online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
	let sessionLost = false;

	const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
	const originUrl = (() => {
		try {
			return new URL(origin);
		} catch {
			return undefined;
		}
	})();
	const gatewayId = "web";
	const gatewayName =
		originUrl?.hostname !== undefined && originUrl.hostname !== ""
			? originUrl.hostname
			: "gateway";
	let gatewayState: GatewayState = "connected";
	let gatewayEmail = "";

	function activeGateway(): GatewayInfo {
		return {
			id: gatewayId,
			name: gatewayName,
			address: origin,
			email: gatewayEmail,
			setup: false,
		};
	}

	function readGatewayStore(): GatewayStore {
		const gateway: Gateway = {
			id: gatewayId,
			name: gatewayName,
			address: origin,
			state: gatewayState,
			...(gatewayEmail === "" ? {} : { email: gatewayEmail }),
		};
		return { gateways: [gateway], activeId: gatewayId };
	}

	function notifyGatewayListeners(): void {
		for (const listener of [...gatewayListeners]) listener();
		const info = activeGateway();
		for (const handler of [...gatewayChangedHandlers]) handler(info);
	}

	function applyGatewayState(state: GatewayState, email: string): void {
		if (gatewayState === state && gatewayEmail === email) return;
		gatewayState = state;
		gatewayEmail = email;
		notifyGatewayListeners();
	}

	function resetSessionLost(): void {
		sessionLost = false;
	}

	function notifySessionLost(): void {
		if (sessionLost) return;
		sessionLost = true;
		applyGatewayState("unauthorized", "");
		for (const stream of [...activeStreams]) stream.pause();
		for (const handler of [...sessionLostHandlers]) handler();
	}

	function noteGatewayError<T>(error: T): T {
		if (isGatewayDownError(error)) applyGatewayState("offline", gatewayEmail);
		return error;
	}

	async function fetchGateway(path: string, init: RequestInit): Promise<Response> {
		try {
			return await fetch(path, init);
		} catch (error) {
			if (isAbortError(error)) throw error;
			applyGatewayState("offline", gatewayEmail);
			throw gatewayDownError();
		}
	}

	async function responseGatewayError(response: Response): Promise<BridgeError> {
		return noteGatewayError(await responseError(response));
	}

	async function readGatewayJson(response: Response): Promise<unknown> {
		try {
			return await readJson(response);
		} catch (error) {
			throw noteGatewayError(error);
		}
	}

	async function requestJson(
		path: string,
		init: {
			method?: string;
			body?: unknown;
			signal?: AbortSignal;
			keepalive?: boolean;
		} = {},
	): Promise<unknown> {
		const request: RequestInit = {
			method: init.method ?? "GET",
			credentials: "include",
		};
		if (init.signal !== undefined) request.signal = init.signal;
		if (init.keepalive === true) request.keepalive = true;
		if (init.body !== undefined) {
			request.headers = { "content-type": "application/json" };
			request.body = JSON.stringify(init.body);
		}
		const response = await fetchGateway(path, request);
		if (response.status === 401 && !answersItsOwnRefusal(path)) notifySessionLost();
		if (!response.ok) throw await responseGatewayError(response);
		return await readGatewayJson(response);
	}

	function requestPost(path: string, body: unknown = {}): Promise<unknown> {
		return requestJson(path, { method: "POST", body });
	}

	function requestGet(path: string): Promise<unknown> {
		return requestJson(path, { method: "GET" });
	}

	function rememberSession(info: SessionInfo): SessionInfo {
		if (info.signedIn) {
			resetSessionLost();
			applyGatewayState("connected", info.email);
		}
		return info;
	}

	function claimedGateway(raw: unknown, email: string): GatewayInfo {
		const record = isRecord(raw) ? raw : {};
		const personEmail = textOf(record.email)?.trim() || email.trim();
		resetSessionLost();
		applyGatewayState("connected", personEmail);
		const personName = textOf(record.name)?.trim();
		return {
			id: gatewayId,
			name: personName !== undefined && personName !== "" ? personName : gatewayName,
			address: origin,
			email: personEmail,
			setup: false,
		};
	}

	async function tokenLogin(secret: string): Promise<SessionInfo> {
		return rememberSession(
			parseSessionInfo(await requestPost(SESSION_TOKEN_PATH, { secret, client: clientName })),
		);
	}

	function updateLayout(next: LayoutMode): void {
		if (layout === next) return;
		layout = next;
		for (const handler of [...layoutHandlers]) handler(next);
	}

	const onResize = (): void => {
		updateLayout(computeLayout());
	};

	const onMediaChange = (event: MediaQueryListEvent): void => {
		updateLayout(event.matches ? "wide" : "compact");
	};

	function attachLayout(): void {
		if (layoutAttached || typeof window === "undefined") return;
		layoutAttached = true;
		window.addEventListener("resize", onResize);
		if (typeof window.matchMedia === "function") {
			mediaQuery = window.matchMedia(`(min-width: ${WEB_WIDE_MIN_WIDTH}px)`);
			if (typeof mediaQuery.addEventListener === "function") {
				mediaQuery.addEventListener("change", onMediaChange);
			} else {
				mediaQuery.addListener(onMediaChange);
			}
		}
	}

	function detachLayout(): void {
		if (!layoutAttached || typeof window === "undefined") return;
		layoutAttached = false;
		window.removeEventListener("resize", onResize);
		if (mediaQuery !== undefined) {
			if (typeof mediaQuery.removeEventListener === "function") {
				mediaQuery.removeEventListener("change", onMediaChange);
			} else {
				mediaQuery.removeListener(onMediaChange);
			}
			mediaQuery = undefined;
		}
	}

	function updateInput(next: InputCapabilities): void {
		if (
			input.touch === next.touch &&
			input.hover === next.hover &&
			input.pointer === next.pointer
		) {
			return;
		}
		input = next;
		for (const handler of [...inputHandlers]) handler({ ...input });
	}

	const onInputMediaChange = (): void => {
		updateInput(computeInput());
	};

	function attachInput(): void {
		if (inputAttached || typeof window === "undefined") return;
		inputAttached = true;
		if (typeof window.matchMedia !== "function") return;
		const queries = [
			"(pointer: coarse)",
			"(pointer: fine)",
			"(any-pointer: coarse)",
			"(hover: none)",
			"(hover: hover)",
		];
		inputMediaQueries = queries.map((query) => window.matchMedia(query));
		for (const list of inputMediaQueries) {
			if (typeof list.addEventListener === "function") {
				list.addEventListener("change", onInputMediaChange);
			} else {
				list.addListener(onInputMediaChange);
			}
		}
	}

	function detachInput(): void {
		if (!inputAttached || typeof window === "undefined") return;
		inputAttached = false;
		for (const list of inputMediaQueries) {
			if (typeof list.removeEventListener === "function") {
				list.removeEventListener("change", onInputMediaChange);
			} else {
				list.removeListener(onInputMediaChange);
			}
		}
		inputMediaQueries = [];
	}

	function emitLifecycle(event: LifecycleEvent): void {
		for (const handler of [...lifecycleHandlers]) handler(event);
	}

	const onVisibilityChange = (): void => {
		const hidden = pageIsHidden();
		if (hidden === pageHidden) return;
		pageHidden = hidden;
		if (hidden) {
			lifecycleBackgrounded = true;
			for (const stream of [...activeStreams]) stream.pause();
			emitLifecycle({ kind: "background" });
		} else {
			const event: LifecycleEvent = lifecycleBackgrounded
				? { kind: "resume" }
				: { kind: "foreground" };
			lifecycleBackgrounded = false;
			lifecycleStarted = true;
			emitLifecycle(event);
			for (const stream of [...activeStreams]) stream.resume();
		}
	};

	const onOffline = (): void => {
		online = false;
		for (const stream of [...activeStreams]) stream.pause();
		emitLifecycle({ kind: "network", online: false });
	};

	const onOnline = (): void => {
		online = true;
		emitLifecycle({ kind: "network", online: true });
		for (const stream of [...activeStreams]) stream.resume();
	};

	const onDeepLink = (): void => {
		if (typeof window === "undefined") return;
		emitLifecycle({ kind: "deep-link", url: window.location.href });
	};

	function attachLifecycle(): void {
		if (lifecycleAttached || typeof window === "undefined") return;
		lifecycleAttached = true;
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibilityChange);
		}
		window.addEventListener("offline", onOffline);
		window.addEventListener("online", onOnline);
		window.addEventListener("popstate", onDeepLink);
		window.addEventListener("hashchange", onDeepLink);
	}

	function detachLifecycleIfIdle(): void {
		if (!lifecycleAttached || typeof window === "undefined") return;
		if (activeStreams.size > 0 || lifecycleHandlers.size > 0) return;
		lifecycleAttached = false;
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", onVisibilityChange);
		}
		window.removeEventListener("offline", onOffline);
		window.removeEventListener("online", onOnline);
		window.removeEventListener("popstate", onDeepLink);
		window.removeEventListener("hashchange", onDeepLink);
	}

	interface ActiveStream {
		pause(): void;
		resume(): void;
	}

	const activeStreams = new Set<ActiveStream>();

	interface StreamHandle {
		ready: Promise<void>;
		stop(): Promise<void>;
	}

	function startSseStream(
		url: string,
		onMessage: (event: string, data: string) => void,
	): StreamHandle {
		let disposed = false;
		let paused = false;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		let controller: AbortController | undefined;
		let run = 0;
		let retryIndex = 0;
		let streamRetryMs: number | undefined;
		let initialSettled = false;
		let resolveReady: (() => void) | undefined;
		let rejectReady: ((error: Error) => void) | undefined;

		const ready = new Promise<void>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});

		function settleReadyOk(): void {
			if (initialSettled) return;
			initialSettled = true;
			resolveReady?.();
		}

		function settleReadyError(error: Error): void {
			if (initialSettled) return;
			initialSettled = true;
			rejectReady?.(error);
		}

		function clearRetryTimer(): void {
			if (retryTimer !== undefined) {
				clearTimeout(retryTimer);
				retryTimer = undefined;
			}
		}

		function stopCurrent(): void {
			run += 1;
			clearRetryTimer();
			const active = controller;
			controller = undefined;
			active?.abort();
		}

		function scheduleReconnect(): void {
			if (disposed || paused || !online || sessionLost || retryTimer !== undefined) {
				return;
			}
			const delays = [1000, 2000, 4000, 5000];
			const delay = streamRetryMs ?? delays[Math.min(retryIndex, delays.length - 1)] ?? 5000;
			retryIndex += 1;
			retryTimer = setTimeout(() => {
				retryTimer = undefined;
				void openConnection(false).catch(() => undefined);
			}, delay);
		}

		function dispatchMessages(messages: SseMessage[]): void {
			for (const message of messages) {
				retryIndex = 0;
				onMessage(message.event, message.data);
			}
		}

		async function readResponse(
			response: Response,
			local: AbortController,
			connectionRun: number,
		): Promise<void> {
			const body = response.body;
			if (body === null || body === undefined) {
				if (!disposed && connectionRun === run && !paused && online && !sessionLost) {
					scheduleReconnect();
				}
				return;
			}
			const reader = body.getReader();
			const decoder = new TextDecoder();
			const parser = new SseParser();
			try {
				for (;;) {
					const item = await reader.read();
					if (item.done) break;
					if (disposed || connectionRun !== run) {
						await reader.cancel().catch(() => undefined);
						return;
					}
					if (item.value !== undefined) {
						const text = decoder.decode(item.value, { stream: true });
						dispatchMessages(parser.push(text));
						if (parser.retry !== undefined) streamRetryMs = parser.retry;
					}
				}
				if (disposed || connectionRun !== run) return;
				const tail = decoder.decode();
				if (tail !== "") dispatchMessages(parser.push(tail));
				dispatchMessages(parser.finish());
			} catch (error) {
				if (disposed || connectionRun !== run || isAbortError(error) || paused) return;
			} finally {
				if (controller === local) controller = undefined;
			}
			if (!disposed && connectionRun === run && !paused && online && !sessionLost) {
				scheduleReconnect();
			}
		}

		async function openConnection(initial: boolean): Promise<void> {
			if (disposed) return;
			if (paused || !online || sessionLost) {
				if (initial) settleReadyError(new Error("stream stopped"));
				return;
			}
			clearRetryTimer();
			const connectionRun = ++run;
			controller?.abort();
			const local = new AbortController();
			controller = local;
			let response: Response;
			try {
				response = await fetch(url, {
					method: "GET",
					credentials: "include",
					headers: { accept: "text/event-stream" },
					signal: local.signal,
				});
			} catch (error) {
				if (controller === local) controller = undefined;
				if (disposed || connectionRun !== run || isAbortError(error) || paused) {
					if (initial) settleReadyError(new Error("stream stopped"));
					return;
				}
				applyGatewayState("offline", gatewayEmail);
				const down = gatewayDownError();
				if (initial) {
					settleReadyError(down);
					return;
				}
				scheduleReconnect();
				return;
			}
			if (disposed || connectionRun !== run) {
				local.abort();
				return;
			}
			if (response.status === 401) {
				const message = await failureMessage(response);
				notifySessionLost();
				if (initial) {
					settleReadyError(new Error(message));
				} else {
					stopCurrent();
				}
				return;
			}
			if (!response.ok) {
				const error = await responseError(response);
				if (isGatewayDownError(error)) applyGatewayState("offline", gatewayEmail);
				if (initial) {
					settleReadyError(error);
					return;
				}
				if (isGatewayDownError(error)) {
					stopCurrent();
				} else {
					scheduleReconnect();
				}
				return;
			}
			if (isHtmlResponse(contentTypeOf(response), "")) {
				applyGatewayState("offline", gatewayEmail);
				const down = gatewayDownError(response.status);
				if (initial) {
					settleReadyError(down);
				} else {
					stopCurrent();
				}
				return;
			}
			if (initial) settleReadyOk();
			void readResponse(response, local, connectionRun);
		}

		const stream: ActiveStream = {
			pause(): void {
				if (disposed || paused) return;
				paused = true;
				stopCurrent();
			},
			resume(): void {
				if (disposed || !paused) return;
				paused = false;
				retryIndex = 0;
				if (online && !sessionLost) void openConnection(false).catch(() => undefined);
			},
		};

		activeStreams.add(stream);
		attachLifecycle();
		void openConnection(true).catch((error: unknown) => {
			settleReadyError(error instanceof Error ? error : new Error(String(error)));
		});

		return {
			ready,
			async stop(): Promise<void> {
				if (disposed) return;
				disposed = true;
				paused = true;
				stopCurrent();
				activeStreams.delete(stream);
				detachLifecycleIfIdle();
			},
		};
	}

	async function startStream(
		url: string,
		onMessage: (event: string, data: string) => void,
	): Promise<() => Promise<void>> {
		const handle = startSseStream(url, onMessage);
		try {
			await handle.ready;
		} catch (error) {
			await handle.stop();
			throw error;
		}
		return async () => {
			await handle.stop();
		};
	}

	function gatewayEventOf(
		workspace: string,
		conversation: string,
		event: string,
		data: string,
	): GatewayEvent | null {
		let kind: GatewayEventKind;
		if (event === "state") kind = "state";
		else if (event === "frame") kind = "frame";
		else if (event === "ping") kind = "ping";
		else return null;
		const parsed = parseEventData(data);
		if (event === "frame" && isRecord(parsed) && parsed.type === "secret") {
			return {
				kind: "secret",
				workspace,
				conversation,
				data: parsed.secret ?? parsed,
			};
		}
		return {
			kind,
			workspace,
			conversation,
			data: parsed,
		};
	}

	function subscribeGateway(
		workspace: string,
		conversation: string,
		lazy: boolean,
		handler: (event: GatewayEvent) => void,
	): Promise<() => Promise<void> | void> {
		const query = new URLSearchParams();
		if (conversation !== "") query.set("conversation", conversation);
		if (lazy) query.set("pages", "1");
		const suffix = query.toString();
		const url = `${workspacePath(workspace, "/stream")}${suffix === "" ? "" : `?${suffix}`}`;
		return startStream(url, (event, data) => {
			const mapped = gatewayEventOf(workspace, conversation, event, data);
			if (mapped !== null) handler(mapped);
		});
	}

	function subscribeProviderAuth(
		workspace: string,
		handler: (payload: ProviderAuthPayload) => void,
	): Promise<() => Promise<void> | void> {
		const url = workspacePath(workspace, "/stream");
		return startStream(url, (event, data) => {
			if (event !== "frame") return;
			const parsed = parseEventData(data);
			if (!isRecord(parsed) || parsed.type !== "auth") return;
			const authId = textOf(parsed.authId);
			if (authId === undefined || authId === "") return;
			const payload = normalizeProviderAuthPayload({
				kind: "auth",
				workspace,
				authId,
				event: parsed.event,
			});
			if (payload !== null) handler(payload);
		});
	}

	async function verifyGateway(id: string, connecting: boolean): Promise<GatewayState> {
		if (id !== gatewayId) return "saved";
		if (connecting) applyGatewayState("connecting", gatewayEmail);
		try {
			const info = parseSessionInfo(await requestGet(SESSION_PATH));
			if (info.signedIn) {
				resetSessionLost();
				applyGatewayState("connected", info.email);
				return "connected";
			}
			applyGatewayState("unauthorized", "");
			return "unauthorized";
		} catch {
			applyGatewayState("offline", gatewayEmail);
			return "offline";
		}
	}

	function gatewayEventsBridge(): AppBridge["gateways"] {
		return {
			read: readGatewayStore,
			subscribe(listener: () => void): () => void {
				gatewayListeners.add(listener);
				return () => {
					gatewayListeners.delete(listener);
				};
			},
			async switch(id: string): Promise<void> {
				await verifyGateway(id, true);
			},
			async check(id: string): Promise<GatewayState> {
				return await verifyGateway(id, false);
			},
			async add(input: ConnectInput): Promise<ConnectResult> {
				void input;
				return {
					ok: false,
					error: "this browser is connected to the gateway that served it",
				};
			},
			async passkeyBegin(_input: PasskeyHandoffRequest): Promise<DesktopHandoffStart> {
				throw new Error("desktop passkey sign-in is started from the desktop app");
			},
			async passkeyPoll(_id: string): Promise<PasskeyHandoffPoll> {
				throw new Error("desktop passkey sign-in is started from the desktop app");
			},
			async passkeyCancel(_id: string): Promise<void> {},
			async replaceToken(id: string, token: string): Promise<ConnectResult> {
				if (id !== gatewayId) return { ok: false, error: "gateway: not found" };
				try {
					await bridge.signIn(token);
					return { ok: true, id };
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					};
				}
			},
			async update(id: string, patch: GatewayPatch): Promise<void> {
				void id;
				void patch;
			},
			async forget(id: string): Promise<void> {
				void id;
			},
			requestNew(): void {},
			hasNewRequest(): boolean {
				return false;
			},
			clearNewRequest(): void {},
		};
	}

	const bridge: AppBridge = {
		kind: "web",
		async initialize(): Promise<void> {},
		async snapshot(): Promise<ShellSnapshot> {
			return { version: "", view: {} };
		},
		async capabilities(): Promise<HostCapabilities> {
			return { ...capabilities };
		},
		async inputCapabilities(): Promise<InputCapabilities> {
			if (!inputAttached) input = computeInput();
			return { ...input };
		},
		onInputCapabilitiesChange(handler: (input: InputCapabilities) => void): () => void {
			inputHandlers.add(handler);
			attachInput();
			return () => {
				inputHandlers.delete(handler);
				if (inputHandlers.size === 0) detachInput();
			};
		},
		layoutMode(): LayoutMode {
			if (!layoutAttached) layout = computeLayout();
			return layout;
		},
		onLayoutChange(handler: (mode: LayoutMode) => void): () => void {
			layoutHandlers.add(handler);
			attachLayout();
			return () => {
				layoutHandlers.delete(handler);
				if (layoutHandlers.size === 0) detachLayout();
			};
		},
		async onLifecycle(handler: (event: LifecycleEvent) => void): Promise<() => void> {
			lifecycleHandlers.add(handler);
			attachLifecycle();
			if (!lifecycleStarted && !pageHidden) {
				lifecycleStarted = true;
				emitLifecycle({ kind: "foreground" });
			}
			return () => {
				lifecycleHandlers.delete(handler);
				detachLifecycleIfIdle();
			};
		},
		async onBack(handler: () => void): Promise<() => void> {
			if (typeof window === "undefined") return () => {};
			window.addEventListener("acornd:back", handler);
			return () => {
				window.removeEventListener("acornd:back", handler);
			};
		},
		async notifyRunFinished(): Promise<void> {},
		async notifySecretNeeded(): Promise<void> {},
		async openWindow(name: WindowName): Promise<void> {
			let target: RouteTarget;
			switch (name) {
				case "settings":
					target = { kind: "settings" };
					break;
				case "workspaces":
					target = { kind: "workspaces" };
					break;
				case "runs":
					target = { kind: "runs" };
					break;
				case "gateways":
					target = { kind: "gateways" };
					break;
				case "onboarding":
					target = { kind: "onboarding" };
					break;
				default: {
					const unreachable: never = name;
					return unreachable;
				}
			}
			const path = withBasePath(import.meta.env.BASE_URL ?? "/", routeTargetToPath(target));
			if (typeof window === "undefined") return;
			window.history.pushState({}, "", path);
			window.dispatchEvent(new PopStateEvent("popstate"));
		},
		async currentWindowLabel(): Promise<string | null> {
			return null;
		},
		async onMenuEvent(): Promise<() => void> {
			return () => {};
		},
		async onGatewayChanged(handler: (info: GatewayInfo | null) => void): Promise<() => void> {
			gatewayChangedHandlers.add(handler);
			return () => {
				gatewayChangedHandlers.delete(handler);
			};
		},
		async probeGateway(): Promise<SessionInfo> {
			const info = parseSessionInfo(await requestGet(SESSION_PATH));
			if (info.signedIn) {
				resetSessionLost();
				applyGatewayState("connected", info.email);
			} else {
				applyGatewayState(info.setup ? "connected" : "unauthorized", "");
			}
			return info;
		},
		async passkeysAvailable(): Promise<boolean> {
			return isWebAuthnAvailable();
		},
		async desktopHandoffInfo(requestId: string): Promise<DesktopHandoffInfo> {
			return parseDesktopHandoffInfo(
				await requestPost(DESKTOP_HANDOFF_INFO_PATH, { request_id: requestId }),
			);
		},
		async desktopHandoffDecision(
			requestId: string,
			decision: DesktopHandoffAction,
		): Promise<DesktopHandoffDecision> {
			return parseDesktopHandoffDecision(
				await requestPost(DESKTOP_HANDOFF_DECISION_PATH, {
					request_id: requestId,
					decision,
				}),
			);
		},
		async claimGateway(
			_address: string,
			code: string,
			email: string,
			name: string,
			password: string,
		): Promise<GatewayInfo> {
			const raw = await requestPost(SETUP_CLAIM_PATH, {
				code,
				email,
				name,
				password,
				client: clientName,
			});
			return claimedGateway(raw, email);
		},
		async claimGatewayPasskey(
			_address: string,
			code: string,
			email: string,
			name: string,
			options?: PasskeyCredentialOptions,
		): Promise<GatewayInfo> {
			const begin = passkeyBeginAnswer(
				await requestPost(SETUP_CLAIM_PASSKEY_BEGIN_PATH, { code, email, name }),
				false,
			);
			const credential = await createPasskeyCredential(begin.publicKey);
			const raw = await requestPost(SETUP_CLAIM_PASSKEY_FINISH_PATH, {
				code,
				email,
				name,
				...passkeyCredentialOptions(options),
				credential,
				client: clientName,
			});
			return claimedGateway(raw, email);
		},
		async signIn(secret: string): Promise<SessionInfo> {
			return await tokenLogin(secret);
		},
		async signInPassword(email: string, password: string): Promise<SessionInfo> {
			return rememberSession(
				parseSessionInfo(
					await requestPost(SESSION_PATH, { email, password, client: clientName }),
				),
			);
		},
		async signInPasskey(): Promise<SessionInfo> {
			const begin = passkeyBeginAnswer(
				await requestPost(SESSION_PASSKEY_BEGIN_PATH, {}),
				true,
			);
			const credential = await getPasskeyCredential(begin.publicKey);
			return rememberSession(
				parseSessionInfo(
					await requestPost(SESSION_PASSKEY_FINISH_PATH, {
						ceremony: begin.ceremony,
						credential,
						client: clientName,
					}),
				),
			);
		},
		async signInToken(secret: string): Promise<SessionInfo> {
			return await tokenLogin(secret);
		},
		async verifySession(password: string): Promise<SessionInfo> {
			return rememberSession(
				parseSessionInfo(await requestPost(SESSION_VERIFY_PATH, { password })),
			);
		},
		async verifySessionPasskey(): Promise<SessionInfo> {
			const begin = passkeyBeginAnswer(
				await requestPost(SESSION_VERIFY_PASSKEY_BEGIN_PATH, {}),
				true,
			);
			const credential = await getPasskeyCredential(begin.publicKey);
			return rememberSession(
				parseSessionInfo(
					await requestPost(SESSION_VERIFY_PASSKEY_FINISH_PATH, {
						ceremony: begin.ceremony,
						credential,
					}),
				),
			);
		},
		async listSessions(): Promise<SessionDevicesAnswer> {
			return parseSessionDevicesAnswer(await requestGet(SESSION_DEVICES_PATH));
		},
		async revokeSession(id: string): Promise<SessionDevicesAnswer> {
			const answer = parseSessionDevicesAnswer(
				await requestJson(`${SESSION_DEVICES_PATH}/${encodeURIComponent(id)}`, {
					method: "DELETE",
				}),
			);
			if (!answer.devices.some((device) => device.current)) {
				applyGatewayState("unauthorized", "");
				notifySessionLost();
			}
			return answer;
		},
		async signOutAll(): Promise<SessionInfo> {
			const info = parseSessionInfo(await requestPost(SESSION_SIGN_OUT_ALL_PATH, {}));
			applyGatewayState("unauthorized", "");
			return info;
		},
		async changePassword(password: string): Promise<SessionInfo> {
			return rememberSession(
				parseSessionInfo(await requestPost(ACCOUNT_PASSWORD_PATH, { password })),
			);
		},
		async redeemLink(token: string, password: string): Promise<SessionInfo> {
			const info = parseSessionInfo(
				await requestPost(LINK_REDEEM_PATH, { token, password, client: clientName }),
			);
			return rememberSession(info);
		},
		async redeemLinkPasskey(
			token: string,
			options?: PasskeyCredentialOptions,
		): Promise<SessionInfo> {
			const begin = passkeyBeginAnswer(
				await requestPost(LINK_REDEEM_PASSKEY_BEGIN_PATH, { token }),
				false,
			);
			const credential = await createPasskeyCredential(begin.publicKey);
			const info = parseSessionInfo(
				await requestPost(LINK_REDEEM_PASSKEY_FINISH_PATH, {
					token,
					...passkeyCredentialOptions(options),
					credential,
					client: clientName,
				}),
			);
			return rememberSession(info);
		},
		async listPasskeys(): Promise<AccountPasskeysAnswer> {
			return parseAccountPasskeysAnswer(await requestGet(ACCOUNT_PASSKEYS_PATH));
		},
		async addPasskey(passkeyName?: string): Promise<AccountPasskeysAnswer> {
			const begin = passkeyBeginAnswer(
				await requestPost(ACCOUNT_PASSKEYS_BEGIN_PATH, {}),
				true,
			);
			const credential = await createPasskeyCredential(begin.publicKey);
			const name = passkeyName?.trim();
			return parseAccountPasskeysAnswer(
				await requestPost(ACCOUNT_PASSKEYS_FINISH_PATH, {
					ceremony: begin.ceremony,
					...(name === undefined || name === "" ? {} : { passkey_name: name }),
					credential,
				}),
			);
		},
		async renamePasskey(id: string, name: string): Promise<AccountPasskeysAnswer> {
			return parseAccountPasskeysAnswer(
				await requestPost(accountPasskeyPath(id, "/rename"), { name }),
			);
		},
		async removePasskey(id: string): Promise<AccountPasskeysAnswer> {
			return parseAccountPasskeysAnswer(
				await requestJson(accountPasskeyPath(id, ""), { method: "DELETE" }),
			);
		},
		async signOut(): Promise<SessionInfo> {
			const info = parseSessionInfo(await requestJson(SESSION_PATH, { method: "DELETE" }));
			applyGatewayState("unauthorized", "");
			return info;
		},
		async onSessionLost(handler: () => void): Promise<() => void> {
			sessionLostHandlers.add(handler);
			return () => {
				sessionLostHandlers.delete(handler);
			};
		},
		async remoteStatus(): Promise<RemoteStatus> {
			return parseRemoteStatus(await requestGet("/api/remote"));
		},
		async remotePreview(token: string): Promise<RemotePreview> {
			return parseRemotePreview(await requestPost("/api/remote/preview", { token }));
		},
		async remoteApply(hostname: string, zone: string, token: string): Promise<RemoteStatus> {
			return parseRemoteStatus(
				await requestPost("/api/remote/apply", { hostname, zone, token }),
			);
		},
		async remoteEnable(): Promise<RemoteEnableResult> {
			return parseRemoteEnable(await requestPost("/api/remote/enable", {}));
		},
		async remoteCheck(): Promise<DoorReport> {
			return parseDoorReport(await requestPost("/api/remote/check", {}));
		},
		async onboardingDone(): Promise<void> {
			for (const handler of [...onboardingHandlers]) handler();
		},
		async closeWindow(): Promise<void> {
			if (typeof window === "undefined") return;
			const base = import.meta.env.BASE_URL ?? "/";
			const path = withoutBasePath(window.location.pathname, base);
			if (parseRouteTarget(`${path}${window.location.search}`)?.kind !== "onboarding") {
				return;
			}
			const consolePath = withBasePath(base, routeTargetToPath({ kind: "console" }));
			window.history.pushState({ acorndStack: [{ kind: "console" }] }, "", consolePath);
			window.dispatchEvent(new PopStateEvent("popstate"));
		},
		async onOnboardingFinished(handler: () => void): Promise<() => void> {
			onboardingHandlers.add(handler);
			return () => {
				onboardingHandlers.delete(handler);
			};
		},
		async listWorkspaces(): Promise<unknown> {
			return await requestGet(WORKSPACES_PATH);
		},
		async loadWorkspaceStatus(workspace: string): Promise<unknown> {
			return await requestGet(workspacePath(workspace, "/status"));
		},
		async loadWorkspace(workspace: string): Promise<unknown> {
			return await requestGet(workspacePath(workspace, "/state"));
		},
		async loadEntries(
			workspace: string,
			conversation: string,
			before: string | undefined,
			limit: number,
		): Promise<EntryPage> {
			const query: string[] = [];
			if (before !== undefined && before !== "") {
				query.push(`before=${encodeURIComponent(before)}`);
			}
			query.push(`limit=${encodeURIComponent(String(limit))}`);
			const raw = await requestGet(
				`${conversationPath(workspace, conversation, "entries")}?${query.join("&")}`,
			);
			return normalizeEntryPage(raw);
		},
		subscribeGateway,
		async createConversation(workspace: string): Promise<unknown> {
			return await requestPost(workspacePath(workspace, "/conversations"), {});
		},
		async selectConversation(workspace: string, conversation: string): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "select"), {});
		},
		async sendMessage(
			workspace: string,
			conversation: string,
			text: string,
			whenBusy?: "followUp" | "steer" | null,
			attachments?: string[],
		): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "messages"), {
				text,
				whenBusy: whenBusy ?? "followUp",
				attachments: attachments ?? [],
			});
		},
		async uploadAttachment(
			workspace: string,
			name: string,
			mime: string,
			bytes: number[],
		): Promise<DraftAttachment> {
			const blob = new Blob([new Uint8Array(bytes)], {
				type: mime.trim() === "" ? "application/octet-stream" : mime,
			});
			const form = new FormData();
			form.append("file", blob, name);
			const response = await fetchGateway(workspacePath(workspace, "/attachments"), {
				method: "POST",
				credentials: "include",
				body: form,
			});
			if (response.status === 401) notifySessionLost();
			if (!response.ok) throw await responseGatewayError(response);
			return normalizeAttachment(await readGatewayJson(response), {
				name,
				size: bytes.length,
				mime,
			});
		},
		async uploadAttachmentFile(workspace: string, file: File): Promise<DraftAttachment> {
			const form = new FormData();
			form.append("file", file, file.name);
			const response = await fetchGateway(workspacePath(workspace, "/attachments"), {
				method: "POST",
				credentials: "include",
				body: form,
			});
			if (response.status === 401) notifySessionLost();
			if (!response.ok) throw await responseGatewayError(response);
			return normalizeAttachment(await readGatewayJson(response), {
				name: file.name === "" ? "file" : file.name,
				size: file.size,
				mime: file.type,
			});
		},
		async withdrawSubmission(
			workspace: string,
			conversation: string,
			submissionId: string,
		): Promise<unknown> {
			return await requestPost(
				conversationPath(
					workspace,
					conversation,
					`inbox/${encodeURIComponent(submissionId)}/withdraw`,
				),
				{},
			);
		},
		async abortConversation(workspace: string, conversation: string): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "abort"), {});
		},
		async renameConversation(
			workspace: string,
			conversation: string,
			title: string,
		): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "rename"), {
				title,
			});
		},
		async hideConversation(
			workspace: string,
			conversation: string,
			hidden: boolean,
		): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "hide"), {
				hidden,
			});
		},
		async forkConversation(
			workspace: string,
			conversation: string,
			at: string,
		): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "fork"), { at });
		},
		async compactConversation(workspace: string, conversation: string): Promise<unknown> {
			return await requestPost(conversationPath(workspace, conversation, "compact"), {});
		},
		async compactPreview(workspace: string, conversation: string): Promise<unknown> {
			return await requestPost(
				conversationPath(workspace, conversation, "compact-preview"),
				{},
			);
		},
		async saveDraft(
			workspace: string,
			conversation: string,
			text: string,
			attachments: DraftAttachment[],
			keepalive?: boolean,
		): Promise<unknown> {
			return await requestJson(conversationPath(workspace, conversation, "draft"), {
				method: "POST",
				body: { text, attachments },
				...(keepalive === true ? { keepalive: true } : {}),
			});
		},
		async fetchCommands(workspace: string): Promise<SlashCommand[]> {
			return parseCommands(await requestGet(workspacePath(workspace, "/commands")));
		},
		async answerSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
			input: SecretAnswerInput | SecretRemoveInput,
		): Promise<SecretAnswerResult> {
			const raw = await requestPost(
				conversationPath(
					workspace,
					conversation,
					`secrets/${encodeURIComponent(requestId)}`,
				),
				input,
			);
			if (!isRecord(raw) || typeof raw.restartRequired !== "boolean") return {};
			const restartKind =
				raw.restartKind === "worker" ||
				raw.restartKind === "sandbox" ||
				raw.restartKind === "worker-sandbox"
					? raw.restartKind
					: undefined;
			return {
				restartRequired: raw.restartRequired,
				...(restartKind === undefined ? {} : { restartKind }),
			};
		},
		async cancelSecretRequest(
			workspace: string,
			conversation: string,
			requestId: string,
		): Promise<void> {
			await requestPost(
				conversationPath(
					workspace,
					conversation,
					`secrets/${encodeURIComponent(requestId)}`,
				),
				{ cancelled: true },
			);
		},
		async setConversationAgent(
			workspace: string,
			conversation: string,
			change: ConversationAgentChange,
		): Promise<unknown> {
			const body: Record<string, string> = {};
			if (typeof change.provider === "string") body.provider = change.provider;
			if (typeof change.modelId === "string") body.modelId = change.modelId;
			if (typeof change.thinkingLevel === "string") {
				body.thinkingLevel = change.thinkingLevel;
			}
			if (typeof change.definition === "string") body.definition = change.definition;
			return await requestPost(conversationPath(workspace, conversation, "agent"), body);
		},
		async providerCatalog(workspace: string): Promise<unknown> {
			const path =
				workspace === ""
					? "/api/providers/catalog"
					: `/api/providers/catalog?workspace=${encodeURIComponent(workspace)}`;
			return await requestGet(path);
		},
		async providerAllowlist(): Promise<unknown> {
			return await requestGet("/api/providers/allowlist");
		},
		async setProviderAllowlist(provider: string, models: string[]): Promise<unknown> {
			return await requestJson("/api/providers/allowlist", {
				method: "PUT",
				body: { provider, models },
			});
		},
		async startProviderLogin(
			workspace: string,
			providerId: string,
			authType: ProviderAuthType,
		): Promise<string> {
			const raw = await requestPost(workspacePath(workspace, "/providers/login"), {
				providerId,
				authType,
			});
			if (typeof raw === "string" && raw !== "") return raw;
			if (isRecord(raw) && typeof raw.authId === "string" && raw.authId !== "") {
				return raw.authId;
			}
			throw new Error("gateway: provider login response did not include an authId");
		},
		async logoutProvider(workspace: string, providerId: string): Promise<unknown> {
			return await requestPost(workspacePath(workspace, "/providers/logout"), {
				providerId,
			});
		},
		async refreshProviders(workspace: string): Promise<unknown> {
			return await requestPost(workspacePath(workspace, "/providers/refresh"), {});
		},
		async answerProviderAuth(
			workspace: string,
			authId: string,
			promptId: string,
			value: string,
			cancelled: boolean,
		): Promise<unknown> {
			return await requestPost(workspacePath(workspace, "/auth/answer"), {
				authId,
				promptId,
				value,
				cancelled,
			});
		},
		async cancelProviderAuth(workspace: string, authId: string): Promise<unknown> {
			return await requestPost(workspacePath(workspace, "/auth/cancel"), { authId });
		},
		subscribeProviderAuth,
		async openUrl(url: string): Promise<void> {
			const parsed = parseHttpUrl(
				url,
				typeof window === "undefined" ? undefined : window.location.href,
			);
			if (!parsed.ok) throw new Error(parsed.error);
			if (typeof window !== "undefined") {
				window.open(parsed.url.href, "_blank", "noopener,noreferrer");
			}
		},
		async setInstallDefaultModel(provider: string, modelId: string): Promise<unknown> {
			return await requestPost("/api/defaults/model", { provider, modelId });
		},
		async setInstallDefaultThinking(level: string): Promise<unknown> {
			return await requestPost("/api/defaults/thinking", { level });
		},
		async setInstallDefaultAgent(definition: string): Promise<unknown> {
			return await requestPost("/api/defaults/agent", { definition });
		},
		async createWorkspace(body: unknown): Promise<WorkspacesListing> {
			return parseWorkspacesListing(await requestPost(WORKSPACES_PATH, body));
		},
		async updateWorkspace(workspace: string, patch: unknown): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await requestPost(workspacePath(workspace, "/update"), patch),
			);
		},
		async removeWorkspace(workspace: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await requestPost(workspacePath(workspace, "/remove"), {}),
			);
		},
		async addWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await requestPost(workspacePath(workspace, "/members"), { email }),
			);
		},
		async removeWorkspaceMember(workspace: string, email: string): Promise<WorkspacesListing> {
			return parseWorkspacesListing(
				await requestJson(
					workspacePath(workspace, `/members/${encodeURIComponent(email)}`),
					{ method: "DELETE" },
				),
			);
		},
		async workspaceSupportPreview(workspace: string): Promise<WorkspaceSupportPreview> {
			return parseWorkspaceSupportPreview(
				await requestGet(workspacePath(workspace, "/support/preview")),
			);
		},
		async downloadWorkspaceSupport(workspace: string): Promise<{ path: string }> {
			const response = await fetchGateway(workspacePath(workspace, "/support/bundle"), {
				method: "GET",
				credentials: "include",
			});
			if (response.status === 401) notifySessionLost();
			if (!response.ok) throw await responseGatewayError(response);
			if (isHtmlResponse(contentTypeOf(response), "")) {
				throw noteGatewayError(gatewayDownError(response.status));
			}
			const disposition = response.headers.get("content-disposition") ?? "";
			const filename =
				contentDispositionFilename(disposition) ?? `acornd-support-${workspace}.tar.gz`;
			const blob = await response.blob();
			if (typeof document !== "undefined" && typeof URL.createObjectURL === "function") {
				const objectUrl = URL.createObjectURL(blob);
				const anchor = document.createElement("a");
				anchor.href = objectUrl;
				anchor.download = filename;
				anchor.rel = "noopener";
				anchor.style.display = "none";
				document.body.appendChild(anchor);
				anchor.click();
				anchor.remove();
				if (typeof URL.revokeObjectURL === "function") {
					setTimeout(() => {
						URL.revokeObjectURL(objectUrl);
					}, 0);
				}
			}
			return { path: filename };
		},
		async workspaceListing(): Promise<WorkspacesListing> {
			return parseWorkspacesListing(await requestGet(WORKSPACES_PATH));
		},
		async listRuns(): Promise<RunsAnswer> {
			return parseRunsAnswer(await requestGet("/api/runs"));
		},
		async setWorkspaceDefaultModel(
			workspace: string,
			provider: string,
			modelId: string,
		): Promise<DefaultsState> {
			return parseDefaultsState(
				await requestPost(workspacePath(workspace, "/default-model"), {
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
				await requestPost(workspacePath(workspace, "/default-thinking"), { level }),
			);
		},
		async setWorkspaceDefaultAgent(
			workspace: string,
			definition: string,
		): Promise<DefaultsState> {
			return parseDefaultsState(
				await requestPost(workspacePath(workspace, "/default-agent"), { definition }),
			);
		},
		async workspaceAgents(workspace: string): Promise<AgentsData> {
			return parseAgentsData(await requestGet(workspacePath(workspace, "/agents")));
		},
		async reloadAgents(workspace: string): Promise<DefaultsState> {
			return parseDefaultsState(
				await requestPost(workspacePath(workspace, "/agents/reload"), {}),
			);
		},
		async listSecrets(workspace: string): Promise<SecretsAnswer> {
			return parseSecretsAnswer(await requestGet(workspacePath(workspace, "/secrets")));
		},
		async putSecret(workspace: string, scope: string, body: SecretWrite): Promise<unknown> {
			return await requestPost(secretPath(workspace, scope), body);
		},
		async rotateSecret(
			workspace: string,
			scope: string,
			name: string,
			value: string,
		): Promise<unknown> {
			return await requestPost(
				secretPath(workspace, scope, `/${encodeURIComponent(name)}/rotate`),
				{ value },
			);
		},
		async deleteSecret(workspace: string, scope: string, name: string): Promise<unknown> {
			return await requestJson(secretPath(workspace, scope, `/${encodeURIComponent(name)}`), {
				method: "DELETE",
			});
		},
		async listPeople(): Promise<PeopleAnswer> {
			return parsePeopleAnswer(await requestGet("/api/people"));
		},
		async addPerson(body: unknown): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(await requestPost("/api/people", body));
		},
		async createInviteLink(email: string): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/invite`, {}),
			);
		},
		async createResetLink(email: string): Promise<PersonLinkAnswer> {
			return parsePersonLinkAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/reset`, {}),
			);
		},
		async revokePersonSessions(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/sessions/revoke`, {}),
			);
		},
		async revokePerson(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/revoke`, {}),
			);
		},
		async restorePerson(email: string): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/restore`, {}),
			);
		},
		async setPersonModels(email: string, models: string[]): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/models`, { models }),
			);
		},
		async setPersonCanCreate(email: string, canCreate: boolean): Promise<PeopleAnswer> {
			return parsePeopleAnswer(
				await requestPost(`/api/people/${encodeURIComponent(email)}/can_create`, {
					can_create: canCreate,
				}),
			);
		},
		async updateStatus(): Promise<UpdateStatus> {
			return parseUpdateStatus(await requestGet("/api/update/status"));
		},
		async updateReleases(includePrerelease: boolean, limit = 20): Promise<UpdateRelease[]> {
			const query = new URLSearchParams({ limit: String(limit) });
			if (includePrerelease) query.set("prerelease", "1");
			return parseUpdateReleases(await requestGet(`/api/update/releases?${query}`));
		},
		async updateRelease(tag: string): Promise<UpdateRelease> {
			const parsed = parseUpdateRelease(
				await requestGet(`/api/update/releases/${encodeURIComponent(tag)}`),
			);
			if (parsed === undefined) throw new Error("gateway: invalid release response");
			return parsed;
		},
		async updateNotes(tags: string[]): Promise<Record<string, string>> {
			if (tags.length === 0) return {};
			const query = new URLSearchParams({ tags: tags.join(",") });
			return parseUpdateNotes(await requestGet(`/api/update/notes?${query}`));
		},
		async checkUpdate(): Promise<UpdateStatus> {
			return parseUpdateStatus(await requestPost("/api/update/check", {}));
		},
		async applyUpdate(options?: ApplyUpdateOptions): Promise<UpdateStatus> {
			const body: Record<string, unknown> = {};
			if (options?.tag !== undefined) body.tag = options.tag;
			if (options?.drain !== undefined) body.drain = options.drain;
			if (options?.cleanVMs !== undefined) body.cleanVMs = options.cleanVMs;
			return parseUpdateStatus(await requestPost("/api/update/apply", body));
		},
		async restartUpdate(): Promise<unknown> {
			return await requestPost("/api/update/restart", {});
		},
		async rollbackUpdate(): Promise<UpdateStatus> {
			return parseUpdateStatus(await requestPost("/api/update/rollback", {}));
		},
		async setUpdateSettings(settings: UpdateSettingsInput): Promise<UpdateStatus> {
			const body: Record<string, unknown> = {};
			if (settings.channel !== undefined) body.channel = settings.channel;
			if (settings.autoCheck !== undefined) body.autoCheck = settings.autoCheck;
			return parseUpdateStatus(await requestPost("/api/update/settings", body));
		},
		gateways: gatewayEventsBridge(),
	};

	return bridge;
}
