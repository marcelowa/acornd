import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	secretsRestartFixture,
	secretsStory,
} from "../../screens/Settings/settingsAgentsSecretsStoryData";
import { SecretGroupAsAsked, SecretGroupWithExtras } from "./SecretList";
import { settle } from "./storyKit";
import { withMocks } from "./withMocks";

const meta = {
	title: "Changes/UI fixes round (Jan 2027)/4 Secrets",
	component: App,
	decorators: withMocks({ plainSecrets: true, SecretGroup: SecretGroupAsAsked }),
	parameters: { layout: "fullscreen", docs: { disable: true } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {
	name: "4.1 + 4.2 Secrets list: name and rotated, no meta text",
	parameters: secretsStory(),
	play: async () => {
		await waitForTestId("secret-row-NPM_TOKEN");
	},
};

export const Detail: Story = {
	name: "4.2a Secret details: only the fields asked for",
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-row-GITHUB_TOKEN");
		await waitForTestId("secret-detail");
	},
};

export const DetailExtras: Story = {
	name: "4.2b Secret details: with the recommended extra fields",
	decorators: withMocks({ plainSecrets: true, SecretGroup: SecretGroupWithExtras }),
	parameters: secretsStory(),
	play: async () => {
		await clickTestId("secret-row-GITHUB_TOKEN");
		await waitForTestId("secret-detail");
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
