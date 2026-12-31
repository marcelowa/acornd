import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import { clickTestId, findTestId, waitForAnyTestId, waitForTestId } from "./play";
import {
	settingsFixture,
	settingsRoute,
	type SettingsFixtureInput,
} from "./settingsGeneralFixtures";

const meta = {
	title: "Screens/Settings",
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

function setSelectValue(testId: string, value: string): void {
	const element = findTestId(testId);
	if (!(element instanceof HTMLSelectElement)) {
		throw new Error(`select data-testid="${testId}" is not mounted`);
	}
	const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLSelectElement value setter is missing");
	setter.call(element, value);
	element.dispatchEvent(new Event("change", { bubbles: true }));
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

function clickSidebarItem(label: string): void {
	const items = Array.from(
		document.querySelectorAll<HTMLButtonElement>(".settings .side .sitem"),
	);
	const target = items.find((item) => (item.textContent ?? "").trim().startsWith(label));
	if (target === undefined) throw new Error(`settings sidebar item "${label}" not found`);
	target.click();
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

export const SettingsLoading: Story = {
	name: "Settings loading Defaults — progress bar and skeleton",
	parameters: storyParameters(settingsRoute("defaults"), {
		gates: ["provider_catalog"],
	}),
	play: async () => {
		await waitForTestId("settings-loading");
		await waitForTestId("settings-progress");
	},
};

export const PreviousPaneRetained: Story = {
	name: "Previous pane retained while loading — progress bar and old content",
	parameters: storyParameters(settingsRoute(), {
		overrides: { listSecrets: { gate: "settings-secrets-hold" } },
	}),
	play: async () => {
		const target = await waitForAnyTestId(["settings-pane-secrets", "default-model-select"]);
		if (target.dataset.testid === "settings-pane-secrets") target.click();
		else clickSidebarItem("Secrets");
		await waitForTestId("settings-progress");
	},
};

export const NonAdmin: Story = {
	name: "Settings non-admin — People hidden",
	parameters: storyParameters(settingsRoute(), { admin: false }),
};

export const WebSignOut: Story = {
	name: "Web host Browser sign out — Sign out control",
	globals: { host: "web" },
	parameters: storyParameters(settingsRoute()),
};

export const WebSignOutError: Story = {
	name: "Web host sign out error — gateway: sessions could not be ended",
	globals: { host: "web" },
	parameters: storyParameters(settingsRoute(), {
		session: { errors: { signOut: "gateway: sessions could not be ended" } },
	}),
	play: async () => {
		await clickTestId("web-sign-out");
		await waitForText("web-sign-out-error", "gateway: sessions could not be ended");
	},
};

export const DefaultsBase: Story = {
	name: "Defaults signed in — checklist incomplete, workspace inherits, trace entry",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await waitForText("settings-session", "Signed in as marcelo@waisman.dev.");
	},
};

export const DefaultsError: Story = {
	name: "Defaults error — Retry and gateway: provider catalog failed: 502",
	parameters: storyParameters(settingsRoute("defaults"), {
		providerErrors: { catalog: "gateway: provider catalog failed: 502" },
	}),
	play: async () => {
		await waitForText("settings-error", "gateway: provider catalog failed: 502");
		await waitForTestId("settings-retry");
	},
};

export const DefaultsActionError: Story = {
	name: "Defaults action error — gateway: settings refused and Dismiss",
	parameters: storyParameters(settingsRoute("defaults"), {
		providerErrors: { defaultModel: "gateway: settings refused" },
	}),
	play: async () => {
		await waitForTestId("default-model-select");
		setSelectValue("default-model-select", "openai/gpt-5.2");
		await waitForText("settings-action-error", "gateway: settings refused");
		await waitForTestId("settings-action-error");
	},
};

export const SetupChecklistComplete: Story = {
	name: "Defaults checklist complete — Getting started hidden",
	parameters: storyParameters(settingsRoute("defaults"), {
		remote: { status: { configured: true, restartRequired: false } },
	}),
	play: async () => {
		await waitForTestId("defaults-scope-chain");
		await waitForCondition(
			() => findTestId("settings-setup") === null,
			"the checklist should be hidden when every step is done",
		);
	},
};

export const ThemeSystem: Story = {
	name: "Defaults theme — System selected",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await clickTestId("theme-system");
		await waitForCondition(
			() => findTestId("theme-system")?.getAttribute("aria-pressed") === "true",
			"System theme choice should be pressed",
		);
	},
};

export const SessionChecking: Story = {
	name: "Defaults session checking — Checking who this browser is…",
	parameters: storyParameters(settingsRoute("defaults")),
	render: renderSlowSessionProbe,
	play: async () => {
		await waitForText("settings-session", "Checking who this browser is…");
	},
};

export const SessionToken: Story = {
	name: "Defaults session token — Signed in with the install token.",
	parameters: storyParameters(settingsRoute("defaults"), {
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
	name: "Defaults session signed out — This browser is not signed in.",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await waitForText("settings-session", "Signed in as marcelo@waisman.dev.");
		await clickTestId("settings-sign-out");
		await waitForText("settings-session", "This browser is not signed in.");
	},
};

export const SessionError: Story = {
	name: "Defaults session error — No answer from this address",
	parameters: storyParameters(settingsRoute("defaults")),
	render: renderSessionProbeError,
	play: async () => {
		await waitForText("settings-session-error", "No answer from this address");
	},
};

export const SessionSignOutBusy: Story = {
	name: "Defaults session signing out — Signing out…",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await waitForText("settings-session", "Signed in as marcelo@waisman.dev.");
		holdBridgeMethod("signOut");
		await clickTestId("settings-sign-out");
		await waitForText("settings-sign-out", "Signing out…");
	},
};

export const NoAllowedModels: Story = {
	name: "Defaults no allowed models — select disabled, No allowed models",
	parameters: storyParameters(settingsRoute("defaults"), { allowlist: {} }),
	play: async () => {
		await waitForText("default-model-select", "No allowed models");
		await waitForCondition(
			() => findTestId("default-model-select")?.hasAttribute("disabled") === true,
			"the default model select should be disabled",
		);
	},
};

export const WorkspaceLayerPresent: Story = {
	name: "Defaults workspace layer present — openai / gpt-5.2 · low · reviewer",
	parameters: storyParameters(settingsRoute("defaults"), {
		defaults: {
			workspaceDefaults: {
				model: { provider: "openai", modelId: "gpt-5.2" },
				thinking: "low",
				agent: "reviewer",
			},
			installDefaults: {
				model: { provider: "anthropic", modelId: "sonnet-4.5" },
				thinking: "medium",
				agent: "general",
			},
			defaultModel: { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "low" },
			defaultThinking: "low",
			defaultAgent: "reviewer",
			defaultsOrigin: {
				model: "workspace",
				thinking: "workspace",
				agent: "workspace",
			},
			defaults: [
				{
					layer: "global",
					path: "/home/marcelo/.config/acornd/defaults.json",
					contributes: {
						model: "anthropic/sonnet-4.5",
						thinking: "medium",
						agent: "general",
					},
				},
				{
					layer: "workspace",
					path: "/home/ada/work/.acornd/defaults.json",
					contributes: {
						model: "openai/gpt-5.2",
						thinking: "low",
						agent: "reviewer",
					},
				},
			],
		},
	}),
	play: async () => {
		await waitForText("defaults-workspace-summary", "openai / gpt-5.2 · low · reviewer");
	},
};

export const LayerTraceEmpty: Story = {
	name: "Defaults layer trace empty — none",
	parameters: storyParameters(settingsRoute("defaults"), {
		defaults: { defaults: [] },
	}),
	play: async () => {
		await waitForText("defaults-layer-trace", "none");
	},
};

export const PasswordTooShort: Story = {
	name: "Account password error — at least 12 characters",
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
	name: "Account password error — at most 256 characters",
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
	name: "Account password error — the two passwords do not match",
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
	name: "Account password refusal — common-password list",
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
	name: "Account password changed — Password changed.",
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
	name: "Account password saving — Saving…",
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

const passkeysAvailable = { session: { passkeysAvailable: true } } satisfies SettingsFixtureInput;

export const PasskeysLoading: Story = {
	name: "Passkeys loading — Loading passkeys…",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: true },
		overrides: { listPasskeys: { gate: "settings-passkeys-hold" } },
	}),
	play: async () => {
		await waitForText("account-passkeys-loading", "Loading passkeys…");
	},
};

export const PasskeysError: Story = {
	name: "Passkeys error — could not start a passkey prompt: try again",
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
	name: "Passkeys empty — No passkeys yet.",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: true, passkeys: [] },
	}),
	play: async () => {
		await waitForText("account-passkeys-empty", "No passkeys yet.");
	},
};

export const PasskeysTable: Story = {
	name: "Passkeys table — Laptop on coding.tailed76ef.ts.net",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-table");
	},
};

export const PasskeysRename: Story = {
	name: "Passkeys rename — Name field with Save and Cancel",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-table");
		await clickTestId("account-passkey-rename-pk-laptop");
		await waitForTestId("account-passkey-rename-input-pk-laptop");
		await waitForTestId("account-passkey-rename-save-pk-laptop");
		await waitForTestId("account-passkey-rename-cancel-pk-laptop");
	},
};

export const PasskeysRenameBusy: Story = {
	name: "Passkeys rename busy — Saving…",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-table");
		await clickTestId("account-passkey-rename-pk-laptop");
		await waitForTestId("account-passkey-rename-input-pk-laptop");
		holdBridgeMethod("renamePasskey");
		await clickTestId("account-passkey-rename-save-pk-laptop");
		await waitForText("account-passkey-rename-save-pk-laptop", "Saving…");
	},
};

export const PasskeysRemoveBusy: Story = {
	name: "Passkeys remove busy — Removing…",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-table");
		holdBridgeMethod("removePasskey");
		await clickTestId("account-passkey-remove-pk-laptop");
		await waitForText("account-passkey-remove-pk-laptop", "Removing…");
	},
};

export const PasskeysAdded: Story = {
	name: "Passkeys added — Passkey added. and Phone row",
	parameters: storyParameters(settingsRoute("account"), passkeysAvailable),
	play: async () => {
		await waitForTestId("account-passkeys-table");
		setInputValue("account-passkey-name-input", "Phone");
		await clickTestId("account-passkey-add");
		await waitForText("account-passkey-success", "Passkey added.");
		await waitForTestId("account-passkey-pk-2");
	},
};

export const PasskeysUnavailable: Story = {
	name: "Passkeys unavailable — HTTPS or localhost needed",
	parameters: storyParameters(settingsRoute("account"), {
		session: { passkeysAvailable: false },
	}),
	play: async () => {
		await waitForText("account-passkeys-unavailable", "HTTPS or localhost");
	},
};

export const DevicesLoading: Story = {
	name: "Devices loading — progress bar and skeleton",
	parameters: storyParameters(settingsRoute("devices"), {
		overrides: { listSessions: { gate: "settings-devices-hold" } },
	}),
	play: async () => {
		await waitForTestId("devices-loading");
	},
};

export const DevicesError: Story = {
	name: "Devices error — Retry and this install has no session store yet",
	parameters: storyParameters(settingsRoute("devices"), {
		session: { errors: { listSessions: "this install has no session store yet" } },
	}),
	play: async () => {
		await waitForText("devices-error", "this install has no session store yet");
		await waitForTestId("devices-retry");
	},
};

export const DevicesTable: Story = {
	name: "Devices table — This computer current, Phone",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-table");
		await waitForText("device-row-dev-this", "current");
	},
};

export const DevicesEmpty: Story = {
	name: "Devices empty — No devices are signed in.",
	parameters: storyParameters(settingsRoute("devices"), {
		session: { devices: [] },
	}),
	play: async () => {
		await waitForText("devices-empty", "No devices are signed in.");
	},
};

export const DevicesConfirmOne: Story = {
	name: "Devices sign out one — Sign out Phone? dialog",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-table");
		await clickTestId("device-sign-out-dev-other");
		await waitForText("device-confirm-dialog", "Sign out Phone?");
	},
};

export const DevicesConfirmOneError: Story = {
	name: "Devices sign out one error — gateway: that session could not be ended",
	parameters: storyParameters(settingsRoute("devices"), {
		session: {
			errors: { revokeSession: "gateway: that session could not be ended" },
		},
	}),
	play: async () => {
		await waitForTestId("devices-table");
		await clickTestId("device-sign-out-dev-other");
		await clickTestId("device-confirm-submit");
		await waitForText("device-confirm-error", "gateway: that session could not be ended");
	},
};

export const DevicesActionError: Story = {
	name: "Devices action error — gateway sentence and Dismiss",
	parameters: storyParameters(settingsRoute("devices"), {
		session: {
			errors: { revokeSession: "gateway: that session could not be ended" },
		},
	}),
	play: async () => {
		await waitForTestId("devices-table");
		await clickTestId("device-sign-out-dev-other");
		await clickTestId("device-confirm-submit");
		await waitForText("device-confirm-error", "gateway: that session could not be ended");
		await clickTestId("device-confirm-cancel");
		await waitForText("devices-action-error", "gateway: that session could not be ended");
	},
};

export const DevicesConfirmAll: Story = {
	name: "Devices sign out all — Sign out every device? dialog",
	parameters: storyParameters(settingsRoute("devices")),
	play: async () => {
		await waitForTestId("devices-table");
		await clickTestId("devices-sign-out-all");
		await waitForText("device-confirm-dialog", "This browser will be signed out too.");
	},
};
