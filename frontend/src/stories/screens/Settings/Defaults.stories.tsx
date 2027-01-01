import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, findTestId, waitForAnyTestId, waitForTestId } from "../../../storybook/play";
import {
	settingsFixture,
	settingsRoute,
	type SettingsFixtureInput,
} from "./settingsGeneralFixtures";

const meta = {
	title: "Screens/Settings/Defaults",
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

function clickSidebarItem(label: string): void {
	const items = Array.from(
		document.querySelectorAll<HTMLButtonElement>(".settings .side .sitem"),
	);
	const target = items.find((item) => (item.textContent ?? "").trim().startsWith(label));
	if (target === undefined) throw new Error(`settings sidebar item "${label}" not found`);
	target.click();
}

export const SettingsLoading: Story = {
	name: "Defaults: Loading — progress bar and skeleton",
	parameters: storyParameters(settingsRoute("defaults"), {
		gates: ["provider_catalog"],
	}),
	play: async () => {
		await waitForTestId("settings-loading");
		await waitForTestId("settings-progress");
	},
};

export const PreviousPaneRetained: Story = {
	name: "Defaults: Previous pane retained — progress bar and old content",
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
	name: "Defaults: Non-admin — People hidden",
	parameters: storyParameters(settingsRoute(), { admin: false }),
};

export const WebSignOut: Story = {
	name: "Defaults: Web host sign out — Sign out control",
	globals: { host: "web" },
	parameters: storyParameters(settingsRoute()),
};

export const WebSignOutError: Story = {
	name: "Defaults: Web host sign out error — gateway: sessions could not be ended",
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
	name: "Defaults: Loaded — theme, model, thinking and agent",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await waitForTestId("default-model-select");
	},
};

export const DefaultsError: Story = {
	name: "Defaults: Error — Retry and gateway: provider catalog failed: 502",
	parameters: storyParameters(settingsRoute("defaults"), {
		providerErrors: { catalog: "gateway: provider catalog failed: 502" },
	}),
	play: async () => {
		await waitForText("settings-error", "gateway: provider catalog failed: 502");
		await waitForTestId("settings-retry");
	},
};

export const DefaultsActionError: Story = {
	name: "Defaults: Action error — gateway: settings refused and Dismiss",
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

export const ThemeSystem: Story = {
	name: "Defaults: Theme — System selected",
	parameters: storyParameters(settingsRoute("defaults")),
	play: async () => {
		await clickTestId("theme-system");
		await waitForCondition(
			() => findTestId("theme-system")?.getAttribute("aria-pressed") === "true",
			"System theme choice should be pressed",
		);
	},
};

export const NoAllowedModels: Story = {
	name: "Defaults: No allowed models — select disabled, No allowed models",
	parameters: storyParameters(settingsRoute("defaults"), { allowlist: {} }),
	play: async () => {
		await waitForText("default-model-select", "No allowed models");
		await waitForCondition(
			() => findTestId("default-model-select")?.hasAttribute("disabled") === true,
			"the default model select should be disabled",
		);
	},
};
