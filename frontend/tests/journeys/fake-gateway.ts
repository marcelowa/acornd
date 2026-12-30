import type { Page } from "@playwright/test";
import {
	createFakeGatewayConfig,
	initFakeGateway as initSharedFakeGateway,
} from "../../src/storybook/fakeGateway";
import type { FakeGatewayOptions, RecordedCall } from "../../src/storybook/fakeGateway";

export * from "../../src/storybook/fakeGateway";

export async function installFakeGateway(
	page: Page,
	options: FakeGatewayOptions = {},
): Promise<void> {
	const config = createFakeGatewayConfig(options);
	await page.context().addInitScript(initSharedFakeGateway, config);
}

export async function openApp(page: Page, path = "/"): Promise<void> {
	await page.goto(path);
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
}

export async function fakeGatewayCalls(page: Page): Promise<RecordedCall[]> {
	const calls = await page.evaluate((): unknown[] => {
		const control = (window as unknown as { __ACORND_TEST_GATEWAY__?: { calls?: unknown[] } })
			.__ACORND_TEST_GATEWAY__;
		return control?.calls ?? [];
	});
	return calls as RecordedCall[];
}

export async function emitFakeMenu(page: Page, name: string): Promise<void> {
	await page.evaluate((menuName) => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { emitMenu?: (value: string) => void };
			}
		).__ACORND_TEST_GATEWAY__;
		control?.emitMenu?.(menuName);
	}, name);
}

export async function releaseFakeGate(page: Page, name: string): Promise<void> {
	await page.waitForFunction((gateName) => {
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { releaseGate?: (value: string) => boolean };
			}
		).__ACORND_TEST_GATEWAY__;
		return control?.releaseGate?.(gateName) === true;
	}, name);
}
