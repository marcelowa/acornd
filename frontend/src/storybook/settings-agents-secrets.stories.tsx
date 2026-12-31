import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../App";
import {
	agentsEmptySectionsData,
	agentsStory,
	envEngines,
	fillTestId,
	scrollIntoViewTestId,
	secretsMultiLocationFixture,
	secretsOverriddenFixture,
	secretsSingleSecretFixture,
	secretsStory,
	waitForCondition,
	waitForSettled,
	waitForText,
} from "./settingsAgentsSecretsStoryData";
import { clickTestId, waitForAnyTestId, waitForTestId } from "./play";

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

export const AgentsLoading: Story = {
	name: "Agents — Loading — pane skeleton",
	parameters: agentsStory({ overrides: { workspaceAgents: { gate: true } } }),
	play: async () => {
		await waitForTestId("agents-loading");
	},
};

export const AgentsLoadError: Story = {
	name: "Agents — Load error — gateway: agents unavailable, Retry",
	parameters: agentsStory({
		slice8: { errors: { workspaceAgents: "gateway: agents unavailable" } },
	}),
	play: async () => {
		await waitForTestId("agents-error");
	},
};

export const AgentsActionError: Story = {
	name: "Agents — Action error — gateway: agents unavailable, Retry and Dismiss",
	parameters: agentsStory({
		slice8: { errors: { reloadAgents: "gateway: agents unavailable" } },
	}),
	play: async () => {
		await waitForTestId("agent-row-general");
		await clickTestId("agents-reload");
		await waitForTestId("agents-action-error");
		await waitForText("Dismiss");
	},
};

export const AgentsEmpty: Story = {
	name: "Agents — Empty — No agents",
	parameters: agentsStory({
		slice8: { agentsData: { defaults: [], skills: [], agents: [] } },
	}),
	play: async () => {
		await waitForTestId("agents-empty");
	},
};

export const AgentsListDetail: Story = {
	name: "Agents — List and detail — resolved fields, skills, guards, instructions and layer trace",
	parameters: agentsStory(),
	play: async () => {
		await waitForTestId("agent-row-general");
		await waitForTestId("agent-layer-trace");
	},
};

export const AgentsReviewerDetail: Story = {
	name: "Agents — Reviewer detail — high thinking, deny tools and guards",
	parameters: agentsStory(),
	play: async () => {
		await waitForTestId("agent-row-general");
		await waitForSettled();
		await clickTestId("agent-row-reviewer");
		await waitForText("never push from a review agent");
		await scrollIntoViewTestId("agent-detail");
	},
};

export const AgentsEmptySections: Story = {
	name: "Agents — Empty sections — none in Skills, Guards and Layer trace",
	parameters: agentsStory({ slice8: { agentsData: agentsEmptySectionsData } }),
	play: async () => {
		await waitForTestId("agent-row-general");
		await waitForTestId("agent-detail");
		await scrollIntoViewTestId("agent-detail");
	},
};

export const AgentsReloading: Story = {
	name: "Agents — Reloading — Reloading… button",
	parameters: agentsStory({ overrides: { reloadAgents: { gate: true } } }),
	play: async () => {
		await waitForTestId("agent-row-general");
		await clickTestId("agents-reload");
		await waitForText("Reloading…");
	},
};

export const SecretsLoading: Story = {
	name: "Secrets — Loading — pane skeleton",
	parameters: secretsStory({ overrides: { listSecrets: { gate: true } } }),
	play: async () => {
		await waitForTestId("secrets-loading");
	},
};

export const SecretsLoadError: Story = {
	name: "Secrets — Load error — gateway: secrets unavailable, Retry",
	parameters: secretsStory({
		slice8: { errors: { listSecrets: "gateway: secrets unavailable" } },
	}),
	play: async () => {
		await waitForTestId("secrets-error");
	},
};

export const SecretsActionError: Story = {
	name: "Secrets — Action error — gateway: vault refused the write, Dismiss",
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
	name: "Secrets — Empty — No secrets here yet and No global secrets",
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

export const SecretsList: Story = {
	name: "Secrets — List — own, global and inherited rows",
	parameters: secretsStory(),
	play: async () => {
		await waitForAnyTestId(["secrets-table", "secrets-cards"]);
		await waitForText("GITHUB_TOKEN");
	},
};

export const SecretsOverridden: Story = {
	name: "Secrets — Overridden rows — replaces the global value",
	parameters: secretsStory({ slice8: { secrets: secretsOverriddenFixture } }),
	play: async () => {
		await waitForTestId("secret-row-GITHUB_TOKEN");
		await waitForTestId("secret-global-row-GITHUB_TOKEN");
		await waitForText("replaces the global value");
	},
};

export const SecretsEnvDelivery: Story = {
	name: "Secrets — Env delivery — env tags and locations",
	parameters: secretsStory({ slice8: { engines: envEngines } }),
	play: async () => {
		await waitForAnyTestId(["secrets-table", "secrets-cards"]);
		await waitForText("GITHUB_TOKEN");
	},
};

export const SecretsLocations: Story = {
	name: "Secrets — Locations — headers, query, body",
	parameters: secretsStory({ slice8: { secrets: secretsMultiLocationFixture } }),
	play: async () => {
		await waitForTestId("secret-row-GITHUB_TOKEN");
		await waitForText("headers, query, body");
	},
};

export const SecretsAddForm: Story = {
	name: "Secrets — Add form — Add a secret to this workspace",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-add");
		await waitForTestId("secret-form");
		await waitForText("Add a secret to this workspace");
		await scrollIntoViewTestId("secret-form");
	},
};

export const SecretsAddGlobalForm: Story = {
	name: "Secrets — Add global form — Add a global secret",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-add-global");
		await waitForTestId("secret-form");
		await waitForText("Add a global secret");
		await scrollIntoViewTestId("secret-form");
	},
};

export const SecretsOverrideForm: Story = {
	name: "Secrets — Override form — Override GITHUB_TOKEN here",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-override-GITHUB_TOKEN");
		await waitForTestId("secret-form");
		await waitForText("Override GITHUB_TOKEN here");
		await scrollIntoViewTestId("secret-form");
	},
};

export const SecretsRotateForm: Story = {
	name: "Secrets — Rotate form — Replace NPM_TOKEN",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-rotate-NPM_TOKEN");
		await waitForTestId("secret-rotate-form-NPM_TOKEN");
		await waitForText("Replace NPM_TOKEN");
		await scrollIntoViewTestId("secret-rotate-form-NPM_TOKEN");
	},
};

export const SecretsValidationHosts: Story = {
	name: "Secrets — Validation — hosts required, Save disabled",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-add");
		await waitForTestId("secret-form");
		await fillTestId("secret-name", "SENTRY_DSN");
		await fillTestId("secret-description", "error reports");
		await fillTestId("secret-value", "value");
		await waitForText("This engine needs at least one host to deliver the value.");
		await waitForCondition(() => {
			const save = document.querySelector<HTMLButtonElement>('[data-testid="secret-save"]');
			return save !== null && save.disabled;
		}, "Save is disabled");
		await scrollIntoViewTestId("secret-save", "end");
	},
};

export const SecretsQueryWarning: Story = {
	name: "Secrets — Add form — query and body warning",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-add");
		await waitForTestId("secret-form");
		await clickTestId("secret-sub-query");
		await clickTestId("secret-sub-body");
		await waitForTestId("secret-query-body-warning");
		await scrollIntoViewTestId("secret-form");
	},
};

export const SecretsDeleteConfirmation: Story = {
	name: "Secrets — Delete confirmation — Forget GITHUB_TOKEN? Forget and Keep",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-delete-GITHUB_TOKEN");
		await waitForTestId("secret-delete-confirm-GITHUB_TOKEN");
		await waitForText("Forget GITHUB_TOKEN?");
	},
};

export const SecretsCopyName: Story = {
	name: "Secrets — Copy name — compact card Copy, wide table row",
	parameters: secretsStory({
		slice8: { secrets: secretsSingleSecretFixture },
	}),
	play: async () => {
		await waitForAnyTestId(["secrets-table", "secrets-cards"]);
		await waitForTestId("secret-row-NPM_TOKEN");
	},
};
