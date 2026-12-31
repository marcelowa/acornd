import type { UpdateRelease, UpdateStatus } from "../../bridge";
import {
	defaultSlice8Config,
	defaultSlice8Releases,
	defaultSlice8UpdateStatus,
	type FakeGatewayOptions,
	type FakeMethodOverride,
	type FakeRemoteConfig,
	type FakeSlice8Config,
} from "../../storybook/fakeGateway";
import { consoleFixture } from "../../storybook/fixtures";
import { clickTestId, findTestId, waitForTestId } from "../../storybook/play";

export const W10_WORKSPACE = "home";

export type W10SettingsPane = "remote" | "updates";

export function settingsRoute(pane: W10SettingsPane): string {
	return `/settings/${pane}?workspace=${W10_WORKSPACE}&view=settings`;
}

export function releaseRoute(tag?: string): string {
	const path = tag !== undefined && tag !== "" ? `/update/${encodeURIComponent(tag)}` : "/update";
	return `${path}?view=update`;
}

export interface W10FixtureInput {
	remote?: FakeRemoteConfig | undefined;
	updateStatus?: Partial<UpdateStatus> | undefined;
	releases?: UpdateRelease[] | undefined;
	releaseNotes?: Record<string, string> | undefined;
	overrides?: Record<string, FakeMethodOverride | undefined> | undefined;
	slice8?: FakeSlice8Config | undefined;
}

/** Build a Settings/Release fixture from the console fixture and canonical slice-8 defaults. */
export function w10Fixture(input: W10FixtureInput = {}): FakeGatewayOptions {
	const base = consoleFixture();
	const workspaceStates: Record<string, unknown> = {};
	for (const [name, state] of Object.entries(base.workspaceStates ?? {})) {
		if (typeof state !== "object" || state === null) {
			workspaceStates[name] = state;
			continue;
		}
		const copy = { ...(state as Record<string, unknown>) };
		// The update page reads updateStatus; keep the workspace summary out of the merge path.
		delete copy.update;
		workspaceStates[name] = copy;
	}
	const slice8: FakeSlice8Config = {
		...defaultSlice8Config,
		...(input.slice8 ?? {}),
		updateStatus: {
			...defaultSlice8UpdateStatus,
			...(input.slice8?.updateStatus ?? {}),
			...(input.updateStatus ?? {}),
		},
		releases: input.releases ?? input.slice8?.releases ?? defaultSlice8Releases,
		...(input.releaseNotes === undefined
			? {}
			: { releaseNotes: { ...(input.slice8?.releaseNotes ?? {}), ...input.releaseNotes } }),
	};
	return {
		...base,
		workspaceStates,
		...(input.remote === undefined ? {} : { remote: input.remote }),
		...(input.overrides === undefined ? {} : { overrides: input.overrides }),
		slice8,
	};
}

export function waitFor(check: () => boolean, message: string, timeoutMs = 3000): Promise<void> {
	if (check()) return Promise.resolve();
	const started = Date.now();
	return new Promise((resolve, reject) => {
		const tick = (): void => {
			if (check()) {
				resolve();
				return;
			}
			if (Date.now() - started > timeoutMs) {
				reject(new Error(message));
				return;
			}
			window.requestAnimationFrame(tick);
		};
		window.requestAnimationFrame(tick);
	});
}

export function waitForText(text: string, timeoutMs = 3000): Promise<void> {
	return waitFor(
		() => (document.body.textContent ?? "").includes(text),
		`page did not show "${text}"`,
		timeoutMs,
	);
}

export function waitForTestIdText(testId: string, text: string, timeoutMs = 3000): Promise<void> {
	return waitFor(
		() => (findTestId(testId)?.textContent ?? "").includes(text),
		`data-testid="${testId}" did not show "${text}"`,
		timeoutMs,
	);
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function fillTestId(testId: string, value: string): Promise<void> {
	const element = await waitForTestId(testId);
	if (!(element instanceof HTMLInputElement)) throw new Error(`${testId} is not an input`);
	setInputValue(element, value);
}

export async function clickWhenEnabled(testId: string, timeoutMs = 3000): Promise<void> {
	const element = await waitForTestId(testId);
	await waitFor(
		() => {
			const control = element as HTMLButtonElement;
			return control.disabled !== true && control.getAttribute("aria-disabled") !== "true";
		},
		`data-testid="${testId}" stayed disabled`,
		timeoutMs,
	);
	await clickTestId(testId);
}

/** Keep a fake bridge call pending so a real in-flight state stays visible. */
export function holdBridgeCall(method: string): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("the fake bridge is not installed");
	const target = bridge as unknown as Record<string, unknown>;
	target[method] = () => new Promise<never>(() => undefined);
}
