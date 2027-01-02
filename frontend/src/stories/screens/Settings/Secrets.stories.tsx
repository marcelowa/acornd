import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { defaultSlice8DefaultsState } from "../../../storybook/fakeGateway";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import { cloneFixture, wireFixtures } from "../../../storybook/wireFixtures";
import {
	fillTestId,
	noSandboxFixture,
	scrollIntoViewTestId,
	secretsMultiLocationFixture,
	secretsOverriddenFixture,
	secretsRestartFixture,
	secretsStory,
	waitForCondition,
	waitForSettled,
	waitForText,
} from "./settingsAgentsSecretsStoryData";

const meta = {
	title: "Screens/Settings/Secrets",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SecretsLoading: Story = {
	name: "Secrets: Loading — pane skeleton",
	parameters: secretsStory({ overrides: { listSecrets: { gate: true } } }),
	play: async () => {
		await waitForTestId("secrets-loading");
	},
};

export const SecretsLoadError: Story = {
	name: "Secrets: Load error — gateway: secrets unavailable, Retry",
	parameters: secretsStory({
		slice8: { errors: { listSecrets: "gateway: secrets unavailable" } },
	}),
	play: async () => {
		await waitForTestId("secrets-error");
	},
};

export const SecretsActionError: Story = {
	name: "Secrets: Action error — gateway: vault refused the write, Dismiss",
	parameters: secretsStory({
		slice8: { errors: { putSecret: "gateway: vault refused the write" } },
	}),
	play: async () => {
		await waitForTestId("secret-add");
		await clickTestId("secret-add");
		await fillTestId("secret-name", "SENTRY_DSN");
		await fillTestId("secret-description", "error reports");
		await fillTestId("secret-value", "value");
		await fillTestId("secret-hosts", "sentry.io");
		await clickTestId("secret-save");
		await waitForTestId("secrets-action-error");
		await waitForTestId("secret-editor-error");
	},
};

export const SecretsEmpty: Story = {
	name: "Secrets: Empty — No secrets here yet and No global secrets",
	parameters: secretsStory({
		slice8: {
			secrets: {
				workspace: undefined,
				global: [],
				own: [],
				effective: [],
			},
		},
	}),
	play: async () => {
		await waitForTestId("secret-add");
		await waitForText("No secrets here yet.");
		await waitForText("No global secrets.");
	},
};

async function openDetail(row: string): Promise<void> {
	await waitForTestId(row);
	await waitForSettled();
	await clickTestId(row);
	await waitForTestId("secret-detail");
}

async function openEdit(row: string): Promise<void> {
	await openDetail(row);
	await clickTestId("secret-detail-edit");
	await waitForTestId("secret-form");
}

async function openAdd(button: "secret-add" | "secret-add-global"): Promise<void> {
	await waitForTestId("secret-global-row-GITHUB_TOKEN");
	await waitForSettled();
	await clickTestId(button);
	await waitForTestId("secret-form");
}

const overridden = () => secretsStory({ slice8: { secrets: secretsOverriddenFixture } });
const noSandbox = () => secretsStory({ slice8: { secrets: noSandboxFixture } });

export const SecretsList: Story = {
	name: "Secrets: List — name and rotated time",
	parameters: secretsStory(),
	play: async () => {
		await waitForTestId("secret-row-NPM_TOKEN");
	},
};

export const SecretsOverridden: Story = {
	name: "Secrets: Replaced global — replaces global, replaced in acornd",
	parameters: overridden(),
	play: async () => {
		await waitForTestId("secret-row-GITHUB_TOKEN");
		await waitForText("replaced in acornd");
	},
};

export const SecretsDetail: Story = {
	name: "Secrets: Details — hosts, locations, scope, placeholder, Forget and Edit",
	parameters: secretsStory({ slice8: { secrets: secretsMultiLocationFixture } }),
	play: async () => {
		await openDetail("secret-global-row-GITHUB_TOKEN");
		await waitForText("headers, query, body");
	},
};

export const SecretsNotAdmin: Story = {
	name: "Secrets: Not the admin — a global secret has Edit only, no Add global secret",
	parameters: secretsStory({
		providerState: {
			...cloneFixture(wireFixtures.state),
			...cloneFixture(defaultSlice8DefaultsState),
			admin: false,
		},
		slice8: { defaultsState: { ...cloneFixture(defaultSlice8DefaultsState), admin: false } },
	}),
	play: async () => {
		await openDetail("secret-global-row-GITHUB_TOKEN");
		await waitForTestId("secret-detail-edit");
	},
};

export const SecretsDeleteConfirmation: Story = {
	name: "Secrets: Forget confirmation — the global value will be used",
	parameters: overridden(),
	play: async () => {
		await openDetail("secret-row-GITHUB_TOKEN");
		await clickTestId("secret-detail-forget");
		await waitForText("will use the global value.");
	},
};

export const SecretsForgetRestart: Story = {
	name: "Secrets: Forget confirmation — worker will restart",
	parameters: secretsStory({ slice8: { secrets: secretsRestartFixture } }),
	play: async () => {
		await openDetail("secret-row-NPM_TOKEN");
		await clickTestId("secret-detail-forget");
		await waitForText("worker will restart");
	},
};

export const SecretsAddForm: Story = {
	name: "Secrets: Add form — Add a secret to this workspace",
	parameters: secretsStory(),
	play: async () => {
		await openAdd("secret-add");
	},
};

export const SecretsAddGlobalForm: Story = {
	name: "Secrets: Add global form — Add a global secret",
	parameters: secretsStory(),
	play: async () => {
		await openAdd("secret-add-global");
	},
};

export const SecretsEditGlobal: Story = {
	name: "Secrets: Edit global — applies to All workspaces",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
	},
};

export const SecretsEditGlobalHere: Story = {
	name: "Secrets: Edit global — only this workspace, value required",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
		await clickTestId("secret-only-here");
	},
};

export const SecretsEditWorkspace: Story = {
	name: "Secrets: Edit workspace secret — value Unchanged",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-row-NPM_TOKEN");
	},
};

export const SecretsEditReplacedGlobal: Story = {
	name: "Secrets: Edit replaced global — workspaces without their own value",
	parameters: overridden(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
		await waitForText("Workspaces without their own value");
	},
};

export const SecretsNoSandbox: Story = {
	name: "Secrets: No sandbox — Secrets need a sandbox.",
	parameters: noSandbox(),
	play: async () => {
		await waitForText("Secrets need a sandbox.");
	},
};

export const SecretsNoSandboxEdit: Story = {
	name: "Secrets: No sandbox — edit a global secret, All workspaces only",
	parameters: noSandbox(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
	},
};

export const SecretsValidationHosts: Story = {
	name: "Secrets: Validation — hosts required, Save disabled",
	parameters: secretsStory(),
	play: async () => {
		await openAdd("secret-add");
		await fillTestId("secret-name", "SENTRY_DSN");
		await fillTestId("secret-description", "error reports");
		await fillTestId("secret-value", "value");
		await waitForCondition(() => {
			const save = document.querySelector<HTMLButtonElement>('[data-testid="secret-save"]');
			return save !== null && save.disabled;
		}, "Save is disabled");
		await scrollIntoViewTestId("secret-save", "end");
	},
};

export const SecretsQueryWarning: Story = {
	name: "Secrets: Add form — query and body warning",
	parameters: secretsStory(),
	play: async () => {
		await openAdd("secret-add");
		await clickTestId("secret-sub-query");
		await clickTestId("secret-sub-body");
		await waitForTestId("secret-query-body-warning");
	},
};
