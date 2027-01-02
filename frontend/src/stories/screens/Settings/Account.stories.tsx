import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";
import {
	settingsFixture,
	settingsRoute,
	type SettingsFixtureInput,
} from "./settingsGeneralFixtures";

const meta = {
	title: "Screens/Settings/Account",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function storyParameters(route: string, input: SettingsFixtureInput = {}) {
	return {
		storybook: {
			fixture: settingsFixture(input),
			route,
			workspace: "home",
		},
	};
}

async function waitForCondition(
	check: () => boolean,
	message: string,
	timeoutMs = 3000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
	}
	throw new Error(message);
}

async function waitForText(testId: string, text: string): Promise<HTMLElement> {
	let found: HTMLElement | null = null;
	await waitForCondition(() => {
		const element = findTestId(testId);
		if (element === null || !(element.textContent ?? "").includes(text)) return false;
		found = element;
		return true;
	}, `data-testid="${testId}" did not contain "${text}"`);
	if (found === null) throw new Error(`data-testid="${testId}" disappeared`);
	return found;
}

function setInputValue(testId: string, value: string): void {
	const element = findTestId(testId);
	if (!(element instanceof HTMLInputElement)) {
		throw new Error(`input data-testid="${testId}" is not mounted`);
	}
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

type HeldBridgeMethod =
	| "signOut"
	| "changePassword"
	| "addPasskey"
	| "renamePasskey"
	| "removePasskey";

function holdBridgeMethod(method: HeldBridgeMethod): void {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge === undefined) throw new Error("fake gateway bridge is not installed");
	const mutable = bridge as unknown as Record<string, unknown>;
	mutable[method] = () => new Promise<never>(() => {});
}

function renderSlowSessionProbe() {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge !== undefined) {
		const original = bridge.probeGateway.bind(bridge);
		let calls = 0;
		bridge.probeGateway = (address: string) => {
			calls += 1;
			if (bridge.kind === "web" && calls === 1) return original(address);
			return new Promise<never>(() => {});
		};
	}
	return <App />;
}

function renderSessionProbeError() {
	const bridge = window.__ACORND_TEST_BRIDGE__;
	if (bridge !== undefined) {
		const original = bridge.probeGateway.bind(bridge);
		let calls = 0;
		bridge.probeGateway = (address: string) => {
			calls += 1;
			if (bridge.kind === "web" && calls === 1) return original(address);
			return Promise.reject(new Error("No answer from this address"));
		};
	}
	return <App />;
}

export const PasswordTooShort: Story = {
	name: "Account: Password error — at least 12 characters",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		setInputValue("account-new-password", "short");
		setInputValue("account-confirm-password", "short");
		await clickTestId("account-save");
		await waitForText("account-error", "password must be at least 12 characters");
	},
};

export const PasswordTooLong: Story = {
	name: "Account: Password error — at most 256 characters",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		const long = "a".repeat(257);
		setInputValue("account-new-password", long);
		setInputValue("account-confirm-password", long);
		await clickTestId("account-save");
		await waitForText("account-error", "password must be at most 256 characters");
	},
};

export const PasswordMismatch: Story = {
	name: "Account: Password error — the two passwords do not match",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		setInputValue("account-new-password", "a long enough password");
		setInputValue("account-confirm-password", "a different long password");
		await clickTestId("account-save");
		await waitForText("account-error", "the two passwords do not match");
	},
};

export const PasswordServerRefusal: Story = {
	name: "Account: Password refusal — common-password list",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		setInputValue("account-new-password", "password1234");
		setInputValue("account-confirm-password", "password1234");
		await clickTestId("account-save");
		await waitForText(
			"account-error",
			"choose a password that is not in the common-password list",
		);
	},
};

export const PasswordChanged: Story = {
	name: "Account: Password changed — Password changed.",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		setInputValue("account-new-password", "a long enough password");
		setInputValue("account-confirm-password", "a long enough password");
		await clickTestId("account-save");
		await waitForText("account-success", "Password changed.");
	},
};

export const PasswordSaving: Story = {
	name: "Account: Password saving — Saving…",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-new-password");
		setInputValue("account-new-password", "a long enough password");
		setInputValue("account-confirm-password", "a long enough password");
		holdBridgeMethod("changePassword");
		await clickTestId("account-save");
		await waitForText("account-save", "Saving…");
	},
};

export const PasswordShown: Story = {
	name: "Account: Password shown — new password readable, confirm hidden",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForTestId("account-password-form");
		setInputValue("account-new-password", "a long enough password");
		setInputValue("account-confirm-password", "a long enough password");
		await clickTestId("account-new-password-reveal");
	},
};

const passkeysAvailable = { session: { passkeysAvailable: true } } satisfies SettingsFixtureInput;

export const PasskeysLoading: Story = {
	name: "Passkeys: Loading — Loading passkeys…",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: true },
		overrides: { listPasskeys: { gate: "settings-passkeys-hold" } },
	}),
	play: async () => {
		await waitForText("account-passkeys-loading", "Loading passkeys…");
	},
};

export const PasskeysError: Story = {
	name: "Passkeys: Error — could not start a passkey prompt: try again",
	parameters: storyParameters(settingsRoute("account"), {
		session: {
			passkeysAvailable: true,
			errors: { listPasskeys: "could not start a passkey prompt: try again" },
		},
	}),
	play: async () => {
		await waitForText("account-passkey-error", "could not start a passkey prompt: try again");
	},
};

export const PasskeysEmpty: Story = {
	name: "Passkeys: Empty — No passkeys yet.",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: true, passkeys: [] },
	}),
	play: async () => {
		await waitForText("account-passkeys-empty", "No passkeys yet.");
	},
};

export const PasskeysCards: Story = {
	name: "Passkeys: Cards — Laptop on coding.tailed76ef.ts.net",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-list");
	},
};

export const PasskeysRename: Story = {
	name: "Passkeys: Rename — Name field with Save and Cancel",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-list");
		await clickTestId("account-passkey-rename-pk-laptop");
		await waitForTestId("account-passkey-rename-input-pk-laptop");
		await waitForTestId("account-passkey-rename-save-pk-laptop");
		await waitForTestId("account-passkey-rename-cancel-pk-laptop");
	},
};

export const PasskeysRenameBusy: Story = {
	name: "Passkeys: Rename busy — Saving…",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-list");
		await clickTestId("account-passkey-rename-pk-laptop");
		await waitForTestId("account-passkey-rename-input-pk-laptop");
		holdBridgeMethod("renamePasskey");
		await clickTestId("account-passkey-rename-save-pk-laptop");
		await waitForText("account-passkey-rename-save-pk-laptop", "Saving…");
	},
};

export const PasskeysRemoveBusy: Story = {
	name: "Passkeys: Remove busy — Removing…",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-list");
		holdBridgeMethod("removePasskey");
		await clickTestId("account-passkey-remove-pk-laptop");
		await waitForText("account-passkey-remove-pk-laptop", "Removing…");
	},
};

export const PasskeysAdded: Story = {
	name: "Passkeys: Added — Passkey added. and Phone row",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-list");
		setInputValue("account-passkey-name-input", "Phone");
		await clickTestId("account-passkey-add");
		await waitForText("account-passkey-success", "Passkey added.");
		await waitForTestId("account-passkey-pk-2");
	},
};

export const PasskeysUnavailable: Story = {
	name: "Passkeys: Unavailable — HTTPS or localhost needed",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: false },
	}),
	play: async () => {
		await waitForText("account-passkeys-unavailable", "HTTPS or localhost");
	},
};

export const SessionChecking: Story = {
	name: "Session: Checking — Checking who this browser is…",
	parameters: storyParameters(settingsRoute("account")),
	render: renderSlowSessionProbe,
	play: async () => {
		await waitForText("settings-session", "Checking who this browser is…");
	},
};

export const SessionToken: Story = {
	name: "Session: Token — Signed in with the install token.",
	parameters: storyParameters(settingsRoute("account"), {
		gateways: [
			{
				id: "coding",
				name: "coding",
				address: "https://coding.tailed76ef.ts.net",
				state: "connected",
				email: "",
			},
		],
		session: { email: "" },
	}),
	play: async () => {
		await waitForText("settings-session", "Signed in with the install token.");
	},
};

export const SessionSignedOut: Story = {
	name: "Session: Signed out — This browser is not signed in.",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForText("settings-session", "Signed in as marcelo@waisman.dev.");
		await clickTestId("settings-sign-out");
		await waitForText("settings-session", "This browser is not signed in.");
	},
};

export const SessionError: Story = {
	name: "Session: Error — No answer from this address",
	parameters: storyParameters(settingsRoute("account")),
	render: renderSessionProbeError,
	play: async () => {
		await waitForText("settings-session-error", "No answer from this address");
	},
};

export const SessionSignOutBusy: Story = {
	name: "Session: Signing out — Signing out…",
	parameters: storyParameters(settingsRoute("account")),
	play: async () => {
		await waitForText("settings-session", "Signed in as marcelo@waisman.dev.");
		holdBridgeMethod("signOut");
		await clickTestId("settings-sign-out");
		await waitForText("settings-sign-out", "Signing out…");
	},
};
