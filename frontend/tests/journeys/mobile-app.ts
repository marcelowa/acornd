import type { Page } from "@playwright/test";
import {
	defaultSavedGateways,
	installMobileNativeScript,
	type SavedGateways,
} from "../../src/storybook/mobileFixture";

export {
	HOME,
	LAB,
	defaultSavedGateways as savedGateways,
} from "../../src/storybook/mobileFixture";

export interface AppCall {
	command: string;
	args: unknown;
}

interface AppWindow {
	__APP_CALLS__: AppCall[];
	__APP_BACK__?: () => void;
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
	await page.addInitScript(installMobileNativeScript, {
		list: options.list ?? defaultSavedGateways,
	});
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
