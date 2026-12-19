import type {
	Host,
	HostCapabilities,
	InputCapabilities,
	LayoutMode,
	LifecycleEvent,
	PointerPrecision,
	SecureStore,
} from "./bridgeContract";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isHost(value: unknown): value is Host {
	return value === "desktop" || value === "mobile" || value === "web";
}

function isSecureStore(value: unknown): value is SecureStore {
	return (
		value === "keychain" ||
		value === "credential-manager" ||
		value === "secret-service" ||
		value === "android-keystore" ||
		value === "cookie"
	);
}

/** Defaults for a host when a field is absent or a preview/test needs a known record. */
export function defaultHostCapabilities(host: Host): HostCapabilities {
	switch (host) {
		case "desktop":
			return {
				host: "desktop",
				nativeWindows: true,
				multiGateway: true,
				shortcuts: true,
				tray: true,
				nativeFilePicker: true,
				shareSheet: false,
				push: false,
				backgroundStreams: true,
				secureStore: "keychain",
			};
		case "mobile":
			return {
				host: "mobile",
				nativeWindows: false,
				multiGateway: true,
				shortcuts: false,
				tray: false,
				nativeFilePicker: true,
				shareSheet: true,
				push: false,
				backgroundStreams: false,
				secureStore: "keychain",
			};
		case "web":
			return {
				host: "web",
				nativeWindows: false,
				multiGateway: false,
				shortcuts: false,
				tray: false,
				nativeFilePicker: false,
				shareSheet: false,
				push: false,
				backgroundStreams: false,
				secureStore: "cookie",
			};
		default: {
			const unreachable: never = host;
			return unreachable;
		}
	}
}

function booleanOr(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

export function normalizeHostCapabilities(raw: unknown): HostCapabilities {
	if (!isRecord(raw)) return defaultHostCapabilities("desktop");
	const host: Host = isHost(raw.host) ? raw.host : "desktop";
	const fallback = defaultHostCapabilities(host);
	return {
		host,
		nativeWindows: booleanOr(raw.nativeWindows, fallback.nativeWindows),
		multiGateway: booleanOr(raw.multiGateway, fallback.multiGateway),
		shortcuts: booleanOr(raw.shortcuts, fallback.shortcuts),
		tray: booleanOr(raw.tray, fallback.tray),
		nativeFilePicker: booleanOr(raw.nativeFilePicker, fallback.nativeFilePicker),
		shareSheet: booleanOr(raw.shareSheet, fallback.shareSheet),
		push: booleanOr(raw.push, fallback.push),
		backgroundStreams: booleanOr(raw.backgroundStreams, fallback.backgroundStreams),
		secureStore: isSecureStore(raw.secureStore) ? raw.secureStore : fallback.secureStore,
	};
}

export function normalizeLayoutMode(value: unknown): LayoutMode | null {
	return value === "wide" || value === "compact" ? value : null;
}

/** Host defaults used when a host cannot report live pointer media details. */
export function defaultInputCapabilities(host: Host): InputCapabilities {
	switch (host) {
		case "desktop":
			return { touch: false, hover: true, pointer: "fine" };
		case "mobile":
			return { touch: true, hover: false, pointer: "coarse" };
		case "web":
			return { touch: false, hover: true, pointer: "fine" };
		default: {
			const unreachable: never = host;
			return unreachable;
		}
	}
}

function isPointerPrecision(value: unknown): value is PointerPrecision {
	return value === "coarse" || value === "fine";
}

export function normalizeInputCapabilities(
	raw: unknown,
	fallback: InputCapabilities = defaultInputCapabilities("desktop"),
): InputCapabilities {
	if (!isRecord(raw)) return { ...fallback };
	return {
		touch: booleanOr(raw.touch, fallback.touch),
		hover: booleanOr(raw.hover, fallback.hover),
		pointer: isPointerPrecision(raw.pointer) ? raw.pointer : fallback.pointer,
	};
}

export type MediaMatcher = (query: string) => boolean;

/**
 * Browser input capability derivation from pointer/hover media features. `touch` covers touch
 * screens (primary or secondary coarse pointer), `hover` survives when any hover pointer exists,
 * and `pointer` describes the primary pointer. Layout and host never leak into this record.
 */
export function inputCapabilitiesFromMedia(matcher: MediaMatcher): InputCapabilities {
	const coarse = matcher("(pointer: coarse)");
	const anyCoarse = matcher("(any-pointer: coarse)");
	const noHover = matcher("(hover: none)");
	const hoverHover = matcher("(hover: hover)");
	const fine = matcher("(pointer: fine)");
	const touch = coarse || anyCoarse || noHover;
	const pointer: PointerPrecision = coarse || (!fine && anyCoarse) ? "coarse" : "fine";
	return { touch, hover: !noHover && (hoverHover || !noHover), pointer };
}

export function browserMediaMatcher(): MediaMatcher | null {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
	const media = window.matchMedia.bind(window);
	return (query: string) => media(query).matches;
}

export function normalizeLifecycleEvent(raw: unknown): LifecycleEvent | null {
	if (!isRecord(raw)) return null;
	switch (raw.kind) {
		case "foreground":
			return { kind: "foreground" };
		case "background":
			return { kind: "background" };
		case "resume":
			return { kind: "resume" };
		case "network":
			return typeof raw.online === "boolean" ? { kind: "network", online: raw.online } : null;
		case "deep-link":
			return typeof raw.url === "string" && raw.url !== ""
				? { kind: "deep-link", url: raw.url }
				: null;
		default:
			return null;
	}
}
