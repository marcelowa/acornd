import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	envEngines,
	secretsOverriddenFixture,
	secretsRestartFixture,
	secretsStory,
} from "../../screens/Settings/settingsAgentsSecretsStoryData";
import { SecretGroup } from "./SecretList";
import { settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/4 Secrets",
	component: App,
	decorators: withMocks({ plainSecrets: true, SecretGroup }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

async function openDetail(row: string): Promise<void> {
	await waitForTestId(row);
	await settle();
	await clickTestId(row);
	await waitForTestId("secret-detail");
}

async function openEdit(row: string): Promise<void> {
	await openDetail(row);
	await clickTestId("secret-detail-edit");
	await waitForTestId("secret-form");
}

const overridden = () => secretsStory({ slice8: { secrets: secretsOverriddenFixture } });
// The host engine is the one engine that cannot substitute; the fixture says the same of its engine.
const noSandbox = () => secretsStory({ slice8: { engines: envEngines } });

export const List: Story = {
	name: "4.1 + 4.2 Secrets list: name and rotated, no meta text",
	parameters: secretsStory(),
	play: async () => {
		await waitForTestId("secret-row-NPM_TOKEN");
	},
};

export const DetailExtras: Story = {
	name: "4.2 Secret details",
	parameters: secretsStory(),
	play: async () => {
		await openDetail("secret-global-row-GITHUB_TOKEN");
	},
};

export const Forget: Story = {
	name: "4.2c Secret details: Forget confirmation with restart",
	parameters: secretsStory({ slice8: { secrets: secretsRestartFixture } }),
	play: async () => {
		await clickTestId("secret-row-NPM_TOKEN");
		await clickTestId("secret-detail-forget");
	},
};

export const AddWorkspace: Story = {
	name: "4.3a Add a secret to this workspace",
	parameters: secretsStory(),
	play: async () => {
		await waitForTestId("secret-row-NPM_TOKEN");
		await settle();
		await clickTestId("secret-add");
		await waitForTestId("secret-form");
	},
};

export const AddGlobal: Story = {
	name: "4.3b Add a global secret",
	parameters: secretsStory(),
	play: async () => {
		await waitForTestId("secret-row-NPM_TOKEN");
		await settle();
		await clickTestId("secret-add-global");
		await waitForTestId("secret-form");
	},
};

export const OverrideList: Story = {
	name: "4.4a Workspace replaces a global secret: the list",
	parameters: overridden(),
	play: async () => {
		await waitForTestId("secret-row-GITHUB_TOKEN");
	},
};

export const OverrideForget: Story = {
	name: "4.4b Workspace replaces a global secret: Forget goes back to global",
	parameters: overridden(),
	play: async () => {
		await openDetail("secret-row-GITHUB_TOKEN");
		await clickTestId("secret-detail-forget");
	},
};

export const EditGlobal: Story = {
	name: "4.5a Edit a global secret: all workspaces",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
	},
};

export const EditGlobalHere: Story = {
	name: "4.5b Edit a global secret: only this workspace",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
		await clickTestId("secret-only-here");
	},
};

export const EditWorkspace: Story = {
	name: "4.5c Edit a workspace secret",
	parameters: secretsStory(),
	play: async () => {
		await openEdit("secret-row-NPM_TOKEN");
	},
};

export const EditReplacedGlobal: Story = {
	name: "4.5d Edit a global secret that this workspace replaces",
	parameters: overridden(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
	},
};

export const NoSandboxList: Story = {
	name: "4.6a Workspace without a sandbox: no workspace secrets",
	parameters: noSandbox(),
	play: async () => {
		await waitForTestId("secret-global-row-GITHUB_TOKEN");
	},
};

export const NoSandboxAdd: Story = {
	name: "4.6b Workspace without a sandbox: add a global secret",
	parameters: noSandbox(),
	play: async () => {
		await waitForTestId("secret-global-row-GITHUB_TOKEN");
		await settle();
		await clickTestId("secret-add-global");
		await waitForTestId("secret-form");
	},
};

export const NoSandboxEdit: Story = {
	name: "4.6c Workspace without a sandbox: edit a global secret",
	parameters: noSandbox(),
	play: async () => {
		await openEdit("secret-global-row-GITHUB_TOKEN");
	},
};
