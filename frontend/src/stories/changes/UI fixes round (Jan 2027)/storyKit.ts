import type { StoryGlobals } from "../../../storybook/installStory";
import { clickTestId, findTestId, waitForAnyTestId } from "../../../storybook/play";

/** Phone-only items open as a phone; the toolbar can still change every axis. */
export const phone: Partial<StoryGlobals> = { layout: "compact", input: "touch", host: "mobile" };

/** On compact the session list is its own screen; on wide it is already the rail. */
export async function showSessionList(): Promise<void> {
	await waitForAnyTestId(["entry-1", "empty-sessions", "rail-resizer", "compact-sessions"]);
	if (findTestId("compact-shell") !== null) await clickTestId("compact-sessions");
}

export function settle(ms = 150): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
