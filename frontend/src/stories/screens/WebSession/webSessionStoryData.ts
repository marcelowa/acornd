import type { AppBridge } from "../../../bridge";
import { consoleFixture } from "../../../storybook/fixtures";
import type {
	FakeGatewayOptions,
	FakeHandoffConfig,
	FakeSessionConfig,
} from "../../../storybook/fakeGateway";
import { waitForTestId } from "../../../storybook/play";

/** Real gateway sentences used by the web session gate and desktop handoff tests. */
export const WRONG_SETUP_CODE =
	"that is not this install's setup code: read it again with `acornd setup-code`";
export const BAD_EMAIL = '"marcelo" is not an email address';
export const ALREADY_CLAIMED = "this install already has an owner: sign in instead of claiming it";
export const WRONG_PASSWORD = "that email address and password do not match";
export const WRONG_TOKEN =
	"that is not this install's token or its setup code: read it again with acornd token";
export const SESSION_ENDED = "Your session ended. Sign in again.";
export const INVALID_LINK = "this link is not valid: ask the admin for a new one";
export const SHORT_PASSWORD = "password must be at least 12 characters";
export const HANDOFF_GONE =
	"this desktop sign-in expired or was cancelled: start again from the desktop app";
export const GATEWAY_DOWN = "the gateway is down";

export const SETUP_CODE = "K7QM-2XPD";
export const INVITE_TOKEN = "ABCDEFGH23456789";
export const RESET_TOKEN = "JKMNPRSTUVWXYZ23";

export interface WebSessionFixtureInput {
	kind?: "web" | "tauri" | undefined;
	session?: Partial<FakeSessionConfig> | undefined;
	handoff?: FakeHandoffConfig | undefined;
	fixture?: FakeGatewayOptions | undefined;
}

/**
 * Web session gate fixture built from the shared console fixture. The web bridge kind keeps the
 * gate active while the toolbar still switches layout, input, host capabilities and theme.
 */
export function webSessionFixture(input: WebSessionFixtureInput = {}): FakeGatewayOptions {
	const base = input.fixture ?? consoleFixture();
	const session = base.session ?? {};
	return {
		...base,
		kind: input.kind ?? "web",
		...(input.handoff === undefined ? {} : { handoff: input.handoff }),
		session: {
			...session,
			setup: false,
			signedIn: false,
			email: "marcelo@waisman.dev",
			passkeysAvailable: true,
			...(input.session ?? {}),
		},
	};
}

export function waitFor<T>(
	probe: () => T | null | undefined | false,
	label: string,
	timeoutMs = 4000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	return new Promise<T>((resolve, reject) => {
		const check = (): void => {
			const value = probe();
			if (value !== null && value !== undefined && value !== false) {
				resolve(value);
				return;
			}
			if (Date.now() >= deadline) {
				reject(new Error(`timed out waiting for ${label}`));
				return;
			}
			window.setTimeout(check, 10);
		};
		check();
	});
}

function element<T extends HTMLElement>(testId: string): T {
	const found = document.querySelector(`[data-testid="${testId}"]`);
	if (!(found instanceof HTMLElement)) {
		throw new Error(`story is missing [data-testid="${testId}"]`);
	}
	return found as T;
}

function setValue(testId: string, value: string): void {
	const input = element<HTMLInputElement>(testId);
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error(`no value setter for ${testId}`);
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
}

export async function fillField(testId: string, value: string): Promise<void> {
	await waitForTestId(testId);
	setValue(testId, value);
}

export function waitForText(testId: string, expected: string): Promise<HTMLElement> {
	return waitFor(() => {
		const found = document.querySelector(`[data-testid="${testId}"]`);
		if (!(found instanceof HTMLElement)) return null;
		return (found.textContent ?? "").includes(expected) ? found : null;
	}, `text "${expected}" in ${testId}`);
}

export function waitForPageText(expected: string): Promise<HTMLElement> {
	return waitFor(
		() => ((document.body.textContent ?? "").includes(expected) ? document.body : null),
		`page text "${expected}"`,
	);
}

export function waitForValue(testId: string, expected: string): Promise<void> {
	return waitFor(() => {
		const found = document.querySelector(`[data-testid="${testId}"]`);
		return found instanceof HTMLInputElement && found.value === expected ? found : null;
	}, `value "${expected}" in ${testId}`).then(() => undefined);
}

type HoldableMethod = "probeGateway" | "signInPasskey";

/**
 * The shared fake bridge has no delay hook for the session probe or passkey sign-in. Hold just
 * that one call so the real gate shows its pending state without a second bridge.
 */
export function holdBridgeMethod(method: HoldableMethod): void {
	const bridge: AppBridge | undefined = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("the story fake bridge is not installed");
	const mutable = bridge as unknown as Record<string, unknown>;
	mutable[method] = () => new Promise<never>(() => undefined);
}

export function emitSessionLost(): void {
	const control = (
		window as unknown as {
			__ACORND_TEST_GATEWAY__?: { emitSessionLost?: () => void };
		}
	).__ACORND_TEST_GATEWAY__;
	if (control?.emitSessionLost === undefined) {
		throw new Error("the story fake gateway control is not installed");
	}
	control.emitSessionLost();
}
