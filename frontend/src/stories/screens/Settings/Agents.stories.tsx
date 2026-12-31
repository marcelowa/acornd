import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import { clickTestId, waitForTestId } from "../../../storybook/play";
import {
	agentsEmptySectionsData,
	agentsStory,
	scrollIntoViewTestId,
	waitForSettled,
	waitForText,
} from "./settingsAgentsSecretsStoryData";

const meta = {
	title: "Screens/Settings/Agents",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AgentsLoading: Story = {
	name: "Agents: Loading — pane skeleton",
	parameters: agentsStory({ overrides: { workspaceAgents: { gate: true } } }),
	play: async () => {
		await waitForTestId("agents-loading");
	},
};

export const AgentsLoadError: Story = {
	name: "Agents: Load error — gateway: agents unavailable, Retry",
	parameters: agentsStory({
		slice8: { errors: { workspaceAgents: "gateway: agents unavailable" } },
	}),
	play: async () => {
		await waitForTestId("agents-error");
	},
};

export const AgentsActionError: Story = {
	name: "Agents: Action error — gateway: agents unavailable, Retry and Dismiss",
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
	name: "Agents: Empty — No agents",
	parameters: agentsStory({
		slice8: { agentsData: { defaults: [], skills: [], agents: [] } },
	}),
	play: async () => {
		await waitForTestId("agents-empty");
	},
};

export const AgentsListDetail: Story = {
	name: "Agents: List and detail — resolved fields, skills, guards, instructions and layer trace",
	parameters: agentsStory(),
	play: async () => {
		await waitForTestId("agent-row-general");
		await waitForTestId("agent-layer-trace");
	},
};

export const AgentsReviewerDetail: Story = {
	name: "Agents: Reviewer detail — high thinking, deny tools and guards",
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
	name: "Agents: Empty sections — none in Skills, Guards and Layer trace",
	parameters: agentsStory({ slice8: { agentsData: agentsEmptySectionsData } }),
	play: async () => {
		await waitForTestId("agent-row-general");
		await waitForTestId("agent-detail");
		await scrollIntoViewTestId("agent-detail");
	},
};

export const AgentsReloading: Story = {
	name: "Agents: Reloading — Reloading… button",
	parameters: agentsStory({ overrides: { reloadAgents: { gate: true } } }),
	play: async () => {
		await waitForTestId("agent-row-general");
		await clickTestId("agents-reload");
		await waitForText("Reloading…");
	},
};
