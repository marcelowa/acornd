import type { Host, InputCapabilities, LayoutMode } from "../bridge";
import { routeTargetToPath, type RouteTarget } from "../routes";
import { cancelStepUp, stepUpSnapshot } from "../stepUp";
import {
	createFakeGatewayConfig,
	initFakeGateway,
	type FakeGatewayConfig,
	type FakeGatewayOptions,
} from "./fakeGateway";
import { resolveStoryFixture, type StoryFixture } from "./fixtures";
import { installMobileNativeScript, type MobileNativeOptions } from "./mobileFixture";

export type InputPreset = "mouse" | "touch" | "hybrid";
export type StoryTheme = "dark" | "light";

export interface StoryGlobals {
	layout: LayoutMode;
	input: InputPreset;
	host: Host;
	theme: StoryTheme;
}

export const defaultGlobals: StoryGlobals = {
	layout: "wide",
	input: "mouse",
	host: "desktop",
	theme: "dark",
};

export function normalizeStoryGlobals(raw: Record<string, unknown>): StoryGlobals {
	const layout = raw.layout === "compact" || raw.layout === "wide" ? raw.layout : "wide";
	const input =
		raw.input === "touch" || raw.input === "hybrid" || raw.input === "mouse"
			? raw.input
			: "mouse";
	const host =
		raw.host === "mobile" || raw.host === "web" || raw.host === "desktop"
			? raw.host
			: "desktop";
	const theme = raw.theme === "light" || raw.theme === "dark" ? raw.theme : "dark";
	return { layout, input, host, theme };
}

export function inputCapabilitiesFor(preset: InputPreset): InputCapabilities {
	switch (preset) {
		case "mouse":
			return { touch: false, hover: true, pointer: "fine" };
		case "touch":
			return { touch: true, hover: false, pointer: "coarse" };
		case "hybrid":
			return { touch: true, hover: true, pointer: "fine" };
	}
}

export interface StoryMobileFixture extends MobileNativeOptions {
	down?: string[] | undefined;
	fetchOpaque?: boolean | undefined;
}

export interface StorybookStoryOptions {
	fixture?: StoryFixture | undefined;
	route?: string | RouteTarget | undefined;
	query?: Record<string, string | undefined> | undefined;
	hash?: string | undefined;
	workspace?: string | undefined;
	storage?: Record<string, unknown> | undefined;
	mobile?: StoryMobileFixture | undefined;
}

export interface InstallStoryOptions extends StorybookStoryOptions {
	globals?: Partial<StoryGlobals> | StoryGlobals | undefined;
}

export interface StoryInstallation {
	globals: StoryGlobals;
	config: FakeGatewayConfig;
	cleanup(): void;
}

interface SavedLocation {
	href: string;
	state: unknown;
}

const PRODUCT_PREFIX = "acornd.";
const GATEWAY_STORAGE_KEY = "acornd.gateways.v1";

let activeInstallation: StoryInstallation | null = null;

function clearProductStorage(): void {
	const keys: string[] = [];
	for (let index = 0; index < window.localStorage.length; index += 1) {
		const key = window.localStorage.key(index);
		if (key !== null && key.startsWith(PRODUCT_PREFIX)) keys.push(key);
	}
	for (const key of keys) window.localStorage.removeItem(key);
}

function resetDocument(): void {
	delete document.documentElement.dataset.theme;
	delete document.documentElement.dataset.ready;
	document.documentElement.classList.remove("preview", "preview-fixture");
}

function routePath(options: StorybookStoryOptions): string | null {
	if (options.route === undefined && options.query === undefined && options.hash === undefined) {
		return null;
	}
	const base =
		options.route === undefined
			? new URL(window.location.href)
			: typeof options.route === "string"
				? new URL(
						options.route.startsWith("/") ? options.route : `/${options.route}`,
						window.location.origin,
					)
				: new URL(routeTargetToPath(options.route), window.location.origin);
	if (options.query !== undefined) {
		for (const [key, value] of Object.entries(options.query)) {
			if (value === undefined) base.searchParams.delete(key);
			else base.searchParams.set(key, value);
		}
	}
	if (options.hash !== undefined) {
		base.hash = options.hash.startsWith("#") ? options.hash : `#${options.hash}`;
	}
	return `${base.pathname}${base.search}${base.hash}`;
}

function applyRoute(options: StorybookStoryOptions): SavedLocation {
	const saved: SavedLocation = {
		href: window.location.href,
		state: window.history.state,
	};
	const path = routePath(options);
	if (path !== null) window.history.replaceState({}, "", path);
	return saved;
}

function restoreLocation(saved: SavedLocation): void {
	window.history.replaceState(saved.state, "", saved.href);
}

function installMobileFixture(options: StoryMobileFixture): () => void {
	const originalFetch = window.fetch;
	const down = new Set(options.down ?? []);
	installMobileNativeScript({ ...options, probeDown: options.down });
	const opaque = {
		type: "opaque",
		ok: false,
		status: 0,
		headers: new Headers(),
		text: async () => "",
	} as unknown as Response;
	window.fetch = async (input: RequestInfo | URL): Promise<Response> => {
		const url =
			typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		let origin = "";
		try {
			origin = new URL(url).origin;
		} catch {
			// A relative URL belongs to the current origin and answers like a gateway.
		}
		if (origin !== "" && down.has(origin)) throw new TypeError("Failed to fetch");
		if (options.fetchOpaque === true) return opaque;
		return new Response("{}", {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	return () => {
		window.fetch = originalFetch;
		const target = window as unknown as Record<string, unknown>;
		delete target.__TAURI_INTERNALS__;
		delete target.__TAURI_EVENT_PLUGIN_INTERNALS__;
		delete target.__ACORND_MOBILE_HOST__;
		delete target.__APP_CALLS__;
		delete target.__APP_BACK__;
		delete target.__ACORND_MOBILE_FIXTURE__;
	};
}

function seedStorage(
	globals: StoryGlobals,
	workspace: string | undefined,
	storage: Record<string, unknown> | undefined,
	config: FakeGatewayConfig,
): void {
	clearProductStorage();
	window.localStorage.setItem("acornd.ui.theme", JSON.stringify(globals.theme));
	if (workspace !== undefined && workspace !== "") {
		window.localStorage.setItem("acornd.ui.workspace", JSON.stringify(workspace));
	}
	if (config.gateways.length > 0) {
		window.localStorage.setItem(
			GATEWAY_STORAGE_KEY,
			JSON.stringify({ gateways: config.gateways, activeId: config.activeId }),
		);
	}
	if (storage !== undefined) {
		for (const [key, value] of Object.entries(storage)) {
			window.localStorage.setItem(key, JSON.stringify(value));
		}
	}
}

export function installStory(options: InstallStoryOptions = {}): StoryInstallation {
	cleanupActiveStory();
	const globals = normalizeStoryGlobals(options.globals ?? defaultGlobals);
	const fixture = resolveStoryFixture(options.fixture);
	const host = globals.host;
	const kind = fixture.options.kind ?? (host === "desktop" ? "tauri" : "web");
	const fixtureOptions: FakeGatewayOptions = {
		...fixture.options,
		kind,
		host,
		layout: globals.layout,
		inputCapabilities: inputCapabilitiesFor(globals.input),
		...(fixture.options.capabilities === undefined
			? {}
			: { capabilities: { ...fixture.options.capabilities, host } }),
	};
	const config = createFakeGatewayConfig(fixtureOptions);
	const savedLocation = applyRoute(options);
	document.documentElement.dataset.theme = globals.theme;
	seedStorage(globals, options.workspace ?? fixture.workspace, options.storage, config);
	const cleanupMobile =
		options.mobile === undefined ? undefined : installMobileFixture(options.mobile);
	const disposeBridge = initFakeGateway(config);
	let cleaned = false;
	const installation: StoryInstallation = {
		globals,
		config,
		cleanup(): void {
			if (cleaned) return;
			cleaned = true;
			disposeBridge();
			cleanupMobile?.();
			if (stepUpSnapshot().open) cancelStepUp();
			if (activeInstallation === installation) activeInstallation = null;
			restoreLocation(savedLocation);
			clearProductStorage();
			resetDocument();
		},
	};
	activeInstallation = installation;
	return installation;
}

export function isStoryInstalled(installation: StoryInstallation | null): boolean {
	return installation !== null && activeInstallation === installation;
}

export function cleanupInstallation(installation: StoryInstallation): void {
	if (activeInstallation !== installation) return;
	installation.cleanup();
}

export function cleanupActiveStory(): void {
	activeInstallation?.cleanup();
}
