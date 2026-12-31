import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactElement } from "react";
import { visibleActionsFor } from "../../../commands";
import { inputCapabilitiesFor, normalizeStoryGlobals } from "../../../storybook/installStory";
import { clickTestId, findTestId, waitForTestId } from "../../../storybook/play";
import { Transcript, type TranscriptPaging } from "../../../transcript/Transcript";
import {
	actionsTranscript,
	attachmentOnlyTranscript,
	clickSelector,
	compactionNoticeTranscript,
	failedToolTranscript,
	fixtureTranscript,
	foldedToolTranscript,
	formattedAssistantTranscript,
	imageTranscript,
	liveAssistantTranscript,
	liveReplyTranscript,
	liveThinkingTranscript,
	noticeTextTranscript,
	pendingUserTranscript,
	plainUserTranscript,
	providerErrorTranscript,
	queuedUserTranscript,
	redactedThinkingTranscript,
	resetNoticeTranscript,
	roomAuthorTranscript,
	runningToolTranscript,
	senderTranscript,
	steeredUserTranscript,
	storyCommands,
	summaryTranscript,
	thinkingTranscript,
	waitForSelectorPresence,
	waitForSelectorText,
	waitForTestIdText,
} from "./transcriptStoryData";
import type { EntryView } from "../../../wire";

const meta = {
	title: "Features/Transcript",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default", workspace: "home" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

interface RenderContext {
	globals: Record<string, unknown>;
}

interface TranscriptExtras {
	actionsVisible?: boolean;
	working?: boolean;
	ready?: boolean;
	opening?: { stage?: string };
	paging?: Partial<TranscriptPaging>;
}

function renderTranscript(
	context: RenderContext,
	entries: EntryView[],
	extras: TranscriptExtras = {},
): ReactElement {
	const globals = normalizeStoryGlobals(context.globals);
	const compact = globals.layout === "compact";
	const input = inputCapabilitiesFor(globals.input);
	const actionsVisible = extras.actionsVisible ?? visibleActionsFor(input);
	const paging =
		extras.paging === undefined
			? undefined
			: {
					hasEarlier: extras.paging.hasEarlier ?? false,
					loadingEarlier: extras.paging.loadingEarlier ?? false,
					onLoadEarlier: extras.paging.onLoadEarlier ?? (() => undefined),
					resetKey: extras.paging.resetKey ?? "story",
				};
	const transcript = (
		<Transcript
			entries={entries}
			commands={storyCommands()}
			actionsVisible={actionsVisible}
			compact={compact}
			{...(extras.working === undefined ? {} : { working: extras.working })}
			{...(extras.ready === undefined ? {} : { ready: extras.ready })}
			{...(extras.opening === undefined ? {} : { opening: extras.opening })}
			{...(paging === undefined ? {} : { paging })}
		/>
	);
	if (compact) {
		return (
			<div className="compact">
				<div className="compact-transcript">{transcript}</div>
			</div>
		);
	}
	return (
		<div className="app">
			<main className="conv">{transcript}</main>
		</div>
	);
}

export const TranscriptOpening: Story = {
	name: "Transcript opening: Opening this workspace… attaching",
	render: (_args, context) => renderTranscript(context, [], { opening: { stage: "attaching" } }),
};

export const TranscriptLoading: Story = {
	name: "Transcript loading: Loading…",
	render: (_args, context) => renderTranscript(context, [], { ready: false }),
};

export const TranscriptEmpty: Story = {
	name: "Transcript empty: Start a conversation",
	render: (_args, context) => renderTranscript(context, []),
};

export const TranscriptWorking: Story = {
	name: "Transcript working: Working… dots",
	render: (_args, context) => renderTranscript(context, fixtureTranscript(), { working: true }),
};

export const TranscriptLoadEarlier: Story = {
	name: "Transcript paging: Load earlier",
	render: (_args, context) =>
		renderTranscript(context, fixtureTranscript(), { paging: { hasEarlier: true } }),
};

export const TranscriptLoadingEarlier: Story = {
	name: "Transcript paging: Loading earlier…",
	render: (_args, context) =>
		renderTranscript(context, fixtureTranscript(), {
			paging: { hasEarlier: true, loadingEarlier: true },
		}),
};

export const UserPlain: Story = {
	name: "User plain: text bubble",
	render: (_args, context) => renderTranscript(context, plainUserTranscript()),
};

export const UserPendingSending: Story = {
	name: "User pending sending: dimmed bubble, no actions",
	render: (_args, context) => renderTranscript(context, pendingUserTranscript(false)),
};

export const UserPendingQueued: Story = {
	name: "User pending queued: fainter bubble, no actions",
	render: (_args, context) => renderTranscript(context, pendingUserTranscript(true)),
};

export const UserSteered: Story = {
	name: "User steered: steered this turn",
	render: (_args, context) => renderTranscript(context, steeredUserTranscript()),
};

export const UserQueued: Story = {
	name: "User queued: queued behind the turn",
	render: (_args, context) => renderTranscript(context, queuedUserTranscript()),
};

export const UserSender: Story = {
	name: "User sender: reviewer task, Fixture drift in wire tests",
	render: (_args, context) => renderTranscript(context, senderTranscript()),
};

export const UserRoomAuthor: Story = {
	name: "User room author: Sofia",
	render: (_args, context) => renderTranscript(context, roomAuthorTranscript()),
};

export const UserAttachmentOnly: Story = {
	name: "User attachment only: Attached: notes.md (3 B)",
	render: (_args, context) => renderTranscript(context, attachmentOnlyTranscript()),
};

export const UserImages: Story = {
	name: "User images: photo.png and screen.jpeg captions",
	render: (_args, context) => renderTranscript(context, imageTranscript()),
};

export const AssistantFormatted: Story = {
	name: "Assistant formatted: bold text, Raw toggle",
	render: (_args, context) =>
		renderTranscript(context, formattedAssistantTranscript(), { actionsVisible: true }),
};

export const AssistantRaw: Story = {
	name: "Assistant raw: **bold** text source, Formatted toggle",
	render: (_args, context) =>
		renderTranscript(context, formattedAssistantTranscript(), { actionsVisible: true }),
	play: async () => {
		await clickSelector('[data-testid="entry-1"] .raw-toggle');
		await waitForSelectorText('[data-testid="entry-1"] .raw-toggle', "Formatted");
	},
};

export const AssistantLiveStreaming: Story = {
	name: "Assistant live streaming: partial reply, no actions",
	render: (_args, context) => renderTranscript(context, liveAssistantTranscript()),
};

export const AssistantProviderError: Story = {
	name: "Assistant provider error: provider failed",
	render: (_args, context) => renderTranscript(context, providerErrorTranscript()),
};

export const ThinkingFolded: Story = {
	name: "Thinking folded: 1 line",
	render: (_args, context) => renderTranscript(context, thinkingTranscript()),
};

export const ThinkingOpen: Story = {
	name: "Thinking open: thinking text shown",
	render: (_args, context) => renderTranscript(context, thinkingTranscript()),
	play: async () => {
		await clickTestId("thinking-toggle");
		await waitForSelectorPresence(".think-text");
	},
};

export const ThinkingLive: Story = {
	name: "Thinking live: open, live thinking",
	render: (_args, context) => renderTranscript(context, liveThinkingTranscript()),
};

export const ThinkingRedacted: Story = {
	name: "Thinking redacted: Hidden by safety filters.",
	render: (_args, context) => renderTranscript(context, redactedThinkingTranscript()),
	play: async () => {
		await clickTestId("thinking-toggle");
		await waitForSelectorText(".think-text", "Hidden by safety filters.");
	},
};

export const ToolRunning: Story = {
	name: "Tool running: go test, working dots",
	render: (_args, context) => renderTranscript(context, runningToolTranscript()),
};

export const ToolDoneFolded: Story = {
	name: "Tool done folded: 4 more lines",
	render: (_args, context) => renderTranscript(context, foldedToolTranscript()),
};

export const ToolDoneOpen: Story = {
	name: "Tool done open: Show less",
	render: (_args, context) => renderTranscript(context, foldedToolTranscript()),
	play: async () => {
		await clickTestId("tool-fold-5");
		await waitForTestIdText("tool-fold-5", "Show less");
	},
};

export const ToolFailed: Story = {
	name: "Tool failed: 2 errors",
	render: (_args, context) => renderTranscript(context, failedToolTranscript()),
};

export const NoticeCompacted: Story = {
	name: "Notice compacted: context compacted",
	render: (_args, context) => renderTranscript(context, compactionNoticeTranscript()),
};

export const NoticeReset: Story = {
	name: "Notice reset: context reset",
	render: (_args, context) => renderTranscript(context, resetNoticeTranscript()),
};

export const NoticeStopped: Story = {
	name: "Notice stopped: Marcelo stopped the run",
	render: (_args, context) =>
		renderTranscript(context, noticeTextTranscript("Marcelo stopped the run")),
};

export const NoticeOther: Story = {
	name: "Notice other: Folded 3 entries into one note",
	render: (_args, context) =>
		renderTranscript(context, noticeTextTranscript("Folded 3 entries (1 turn) into one note.")),
};

export const SummaryFolded: Story = {
	name: "Summary folded: Context compacted, Show summary",
	render: (_args, context) => renderTranscript(context, summaryTranscript()),
};

export const SummaryOpen: Story = {
	name: "Summary open: Show less, full summary",
	render: (_args, context) => renderTranscript(context, summaryTranscript()),
	play: async () => {
		await clickTestId("summary-toggle");
		await waitForTestIdText("summary-toggle", "Show less");
	},
};

export const MessageActions: Story = {
	name: "Message actions: Copy and Fork",
	render: (_args, context) =>
		renderTranscript(context, actionsTranscript(), { actionsVisible: true }),
	play: async () => {
		const menu = findTestId("entry-menu-3");
		if (menu === null) return;
		menu.click();
		await waitForTestId("entry-menu-popover-3");
	},
};

export const MessageActionsLive: Story = {
	name: "Message actions live: no Copy, Fork or Raw",
	render: (_args, context) => renderTranscript(context, liveReplyTranscript()),
};
