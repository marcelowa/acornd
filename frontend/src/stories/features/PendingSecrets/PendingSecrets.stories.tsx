import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	clickTestId,
	findTestId,
	waitFor,
	waitForTestId,
	waitForTestIdText,
} from "../../../storybook/play";
import { oneTimeRow, pendingFixture, queuedRow } from "../SecretRequest/secretRequestStoryData";

const meta = {
	title: "Features/PendingSecrets",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Both requests belong to the other session, so no card covers the session list. Compact keeps
 * the list on the sessions screen, which opens from the console header.
 */
const elsewhere = pendingFixture([
	queuedRow({ conversationId: "8" }),
	oneTimeRow({ conversationId: "8" }),
]);

async function showSessionList(): Promise<void> {
	const control = await waitFor(
		() => findTestId("pending-secrets-toggle") ?? findTestId("compact-sessions"),
		"neither the pending control nor the sessions button appeared",
	);
	if (control.getAttribute("data-testid") === "compact-sessions") control.click();
	await waitForTestId("pending-secrets-toggle");
}

export const PendingBadge: Story = {
	name: "Pending: Badge — Needs a secret 2, count on the session row",
	parameters: { storybook: { fixture: elsewhere, workspace: "home" } },
	play: async () => {
		await showSessionList();
		await waitForTestIdText("secret-badge-8", "2");
	},
};

export const PendingList: Story = {
	name: "Pending: List open — queued and one-time rows",
	parameters: { storybook: { fixture: elsewhere, workspace: "home" } },
	play: async () => {
		await showSessionList();
		await clickTestId("pending-secrets-toggle");
		await waitForTestId(`pending-secret-${String(queuedRow().requestId)}`);
	},
};
