import type { Page } from "@playwright/test";
import type { SavedGateways } from "../../src/mobileGateway";

export const HOME = "https://acorn.example.ts.net";
export const LAB = "https://lab.example.ts.net";

export const savedGateways: SavedGateways = {
	gateways: [
		{ origin: HOME, name: "" },
		{ origin: LAB, name: "lab" },
	],
	active: HOME,
};

export interface AppCall {
	command: string;
	args: unknown;
}

interface AppWindow {
	__APP_CALLS__: AppCall[];
	__APP_BACK__?: () => void;
}

/** The native side of the bundled page: a saved list, the reachability probe and the back event. */
function installNative(list: SavedGateways): void {
	const app = window as unknown as AppWindow & {
		__ACORND_MOBILE_HOST__: boolean;
		__TAURI_INTERNALS__: unknown;
		__TAURI_EVENT_PLUGIN_INTERNALS__: unknown;
	};
	const callbacks = new Map<number, (event: unknown) => void>();
	let nextCallback = 1;
	app.__APP_CALLS__ = [];
	app.__ACORND_MOBILE_HOST__ = true;
	app.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
	app.__TAURI_INTERNALS__ = {
		transformCallback(callback: (event: unknown) => void): number {
			callbacks.set(nextCallback, callback);
			return nextCallback++;
		},
		async invoke(command: string, args: { event?: string; handler?: number }) {
			if (command === "plugin:event|listen") {
				const handler = callbacks.get(args.handler ?? 0);
				if (args.event === "back") {
					app.__APP_BACK__ = () => handler?.({ event: "back", payload: null });
				}
				return args.handler;
			}
			app.__APP_CALLS__.push({ command, args });
			if (command === "mobile_gateway_list") return list;
			if (command === "probe_gateway") return { setup: false, signedIn: false };
			return null;
		},
	};
}

/**
 * Open the built page at the address the Android app serves it from, so the app picks its bundled
 * start page. Gateways answer unless they are named in `down`.
 */
export async function openMobileApp(
	page: Page,
	baseURL: string,
	options: { list?: SavedGateways; down?: string[]; from?: string } = {},
): Promise<void> {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.addInitScript(installNative, options.list ?? savedGateways);
	await page.route("http://tauri.localhost/**", async (route) => {
		const url = new URL(route.request().url());
		const response = await route.fetch({ url: `${baseURL}${url.pathname}` });
		await route.fulfill({ response });
	});
	await page.route("https://*.example.ts.net/**", async (route) => {
		const { origin } = new URL(route.request().url());
		if (options.down?.includes(origin) === true) await route.abort();
		else await route.fulfill({ status: 200, body: "{}", contentType: "application/json" });
	});
	// `from` is the gateway page that asked for the list, one history entry back as in the app.
	if (options.from !== undefined) await page.goto(options.from);
	await page.goto("http://tauri.localhost/#gateways");
}

export async function appCalls(page: Page, command: string): Promise<unknown[]> {
	const calls = await page.evaluate(() => (window as unknown as AppWindow).__APP_CALLS__);
	return calls.filter((call) => call.command === command).map((call) => call.args);
}

export async function pressBack(page: Page): Promise<void> {
	await page.waitForFunction(() => (window as unknown as AppWindow).__APP_BACK__ !== undefined);
	await page.evaluate(() => (window as unknown as AppWindow).__APP_BACK__?.());
}
