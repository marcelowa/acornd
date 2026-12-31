import {
	defaultSlice8DefaultsState,
	type FakeGatewayOptions,
} from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";

const personalWorkspace = {
	name: "personal",
	title: "Personal",
	kind: "personal",
	personal: true,
	running: true,
	status: "ready",
	members: [],
};

function anthropicModels(): Record<string, unknown>[] {
	return [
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
	];
}

function openaiModels(): Record<string, unknown>[] {
	return [
		{
			id: "gpt-5.2",
			name: "gpt-5.2",
			contextWindow: 400000,
			thinkingLevels: ["off", "low", "medium", "high"],
		},
	];
}

export function onboardingProvider(
	id: "anthropic" | "openai",
	patch: Record<string, unknown> = {},
): Record<string, unknown> {
	const base =
		id === "anthropic"
			? {
					id: "anthropic",
					name: "Anthropic",
					authenticated: true,
					authType: "api_key",
					authTypes: ["api_key", "oauth"],
					models: anthropicModels(),
				}
			: {
					id: "openai",
					name: "OpenAI",
					authenticated: true,
					authType: "api_key",
					authTypes: ["api_key"],
					models: openaiModels(),
				};
	return { ...base, ...patch };
}

export function onboardingCatalog(
	providers: Record<string, unknown>[] = [
		onboardingProvider("anthropic"),
		onboardingProvider("openai"),
	],
): { providers: Record<string, unknown>[] } {
	return { providers };
}

export function onboardingWorkspaceState(): Record<string, unknown> {
	return {
		...defaultSlice8DefaultsState,
		workspace: { ...personalWorkspace },
		workspaces: [{ ...personalWorkspace }],
		conversations: [],
		providers: [],
	};
}

/**
 * Onboarding is the desktop app's onboarding window. The fixture keeps the Tauri bridge kind
 * while the toolbar's host axis still switches the host capability record (and touch sizing).
 */
export function onboardingFixture(overrides: FakeGatewayOptions = {}): FakeGatewayOptions {
	const { session, ...rest } = overrides;
	return {
		kind: "tauri",
		providerCatalog: onboardingCatalog(),
		providerAllowlist: { anthropic: ["sonnet-4.5", "haiku-4.5"] },
		providerState: onboardingWorkspaceState(),
		...rest,
		session: {
			setup: false,
			signedIn: true,
			passkeysAvailable: false,
			password: "a long enough password",
			...(session ?? {}),
		},
	};
}

function element<T extends HTMLElement>(testId: string): T {
	const found = document.querySelector(`[data-testid="${testId}"]`);
	if (!(found instanceof HTMLElement)) {
		throw new Error(`story is missing [data-testid="${testId}"]`);
	}
	return found as T;
}

function setValue(testId: string, value: string): void {
	const input = element<HTMLInputElement | HTMLSelectElement>(testId);
	const prototype =
		input instanceof HTMLSelectElement
			? HTMLSelectElement.prototype
			: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
	if (setter === undefined) throw new Error(`no value setter for ${testId}`);
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
}

export async function fillField(testId: string, value: string): Promise<void> {
	await waitForTestId(testId);
	setValue(testId, value);
}

export async function waitFor<T>(
	probe: () => T | null | undefined | false,
	label = "story state",
	timeoutMs = 4000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value !== null && value !== undefined && value !== false) return value;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await new Promise<void>((resolve) => {
			window.setTimeout(resolve, 10);
		});
	}
}

export async function waitForValue(testId: string, expected: string): Promise<void> {
	await waitFor(() => {
		const found = document.querySelector(`[data-testid="${testId}"]`);
		return (
			(found instanceof HTMLInputElement || found instanceof HTMLSelectElement) &&
			found.value === expected
		);
	}, `value "${expected}" in ${testId}`);
}

export async function waitForText(testId: string, expected: string): Promise<void> {
	await waitFor(() => {
		const found = document.querySelector(`[data-testid="${testId}"]`);
		return found instanceof HTMLElement && (found.textContent ?? "").includes(expected);
	}, `text "${expected}" in ${testId}`);
}

export async function waitForTextInPage(expected: string): Promise<void> {
	await waitFor(
		() => (document.body.textContent ?? "").includes(expected),
		`page text "${expected}"`,
	);
}

export async function waitForGone(testId: string): Promise<void> {
	await waitFor(
		() => document.querySelector(`[data-testid="${testId}"]`) === null,
		`${testId} to disappear`,
	);
}

export async function waitForPressed(testId: string, pressed: "true" | "false"): Promise<void> {
	await waitFor(() => {
		const found = document.querySelector(`[data-testid="${testId}"]`);
		return found instanceof HTMLElement && found.getAttribute("aria-pressed") === pressed;
	}, `${testId} aria-pressed=${pressed}`);
}

function bridge(): Record<string, unknown> {
	const installed = window.__ACORND_TEST_BRIDGE__;
	if (installed === undefined) throw new Error("the story fake bridge is not installed");
	return installed as unknown as Record<string, unknown>;
}

export function holdBridgeMethod(method: string): void {
	bridge()[method] = () => new Promise(() => undefined);
}

export function settleBridgeMethod(method: string, value?: unknown): void {
	bridge()[method] = async () => value;
}

export function failBridgeMethod(method: string, message: string): void {
	bridge()[method] = async () => {
		throw new Error(message);
	};
}

export async function openClaimFromConnect(
	address = "https://fresh.example.ts.net",
	code = "K7QM-2XPD",
): Promise<void> {
	await clickTestId("onboarding-connect-method-token");
	await fillField("onboarding-address", address);
	await fillField("onboarding-secret", code);
	await clickTestId("onboarding-connect-submit");
	await waitForTestId("onboarding-claim-code");
	await waitForValue("onboarding-claim-code", code);
}

export async function prepareRemoteApply(): Promise<void> {
	await fillField("onboarding-remote-token", "cf-token");
	await clickTestId("onboarding-remote-preview");
	await waitForValue("onboarding-remote-zone", "acornd.app");
	await fillField("onboarding-remote-hostname", "console");
	await waitForTestId("onboarding-remote-answer");
}
