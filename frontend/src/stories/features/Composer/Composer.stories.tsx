import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import {
	attachmentChip,
	clickRemoveAttachment,
	composerCommands,
	composerFixture,
	draftAttachment,
	draftState,
	entriesWithUsage,
	firstUserEntry,
	inboxFrame,
	noModelProviders,
	openCombinedSheetIfCompact,
	openPicker,
	pressKey,
	setConversationRunning,
	setValueByTestId,
	uploadFiles,
	waitForAttachment,
	waitForCondition,
	waitForConsole,
	waitForNoTestId,
	waitForSelector,
	waitForText,
	waitMs,
} from "./composerFixture";
import { waitForTestId } from "../../../storybook/play";

const meta = {
	title: "Features/Composer",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function fixtureParameters(fixture: object) {
	return { storybook: { fixture, workspace: "home" } };
}

function noteText(text: string): HTMLElement | null {
	for (const node of document.querySelectorAll(".composer-note")) {
		if (!(node instanceof HTMLElement)) continue;
		if ((node.textContent ?? "").includes(text)) return node;
	}
	return null;
}

function pickerScreen(kind: "model" | "agent"): HTMLElement | null {
	const testId = kind === "agent" ? "agent-popover" : "model-popover";
	const node = document.querySelector(
		`[data-testid="${testId}"], [data-testid="composer-sheet"]`,
	);
	return node instanceof HTMLElement ? node : null;
}

// ---------- Rest ----------

export const RestEmpty: Story = {
	name: "Rest: Empty composer",
	parameters: fixtureParameters(composerFixture()),
	play: async () => {
		await waitForConsole();
	},
};

export const RestTyped: Story = {
	name: 'Rest: Typed "half"',
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.draft = draftState("half", [], 1700000000001);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "half" ? input : null;
		}, 'composer input did not show "half"');
	},
};

export const HarnessDown: Story = {
	name: 'Harness down: Pill, The harness is down, "died" tooltip',
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.workerUp = false;
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const pill = document.querySelector('[data-testid="ambient-pill"]');
			const input = document.querySelector('[data-testid="composer-input"]');
			if (!(pill instanceof HTMLElement) || !(input instanceof HTMLTextAreaElement)) {
				return null;
			}
			if (pill.dataset.state !== "harness-down" || pill.title !== "died") return null;
			if (!input.disabled || input.placeholder !== "The harness is down") return null;
			return pill;
		}, "harness down pill, placeholder and error tooltip did not settle");
	},
};

// ---------- Attachments ----------

export const UploadingAttachment: Story = {
	name: "Attachment: Uploading — photo.png, Uploading…",
	parameters: fixtureParameters(composerFixture({ gates: ["upload_attachment:photo.png"] })),
	play: async () => {
		await waitForConsole();
		uploadFiles([{ name: "photo.png", mime: "image/png", text: "1234" }]);
		await waitForAttachment("photo.png", "uploading");
		await waitForText("composer-status", "Uploading…");
	},
};

export const MultipleReady: Story = {
	name: "Attachments: Multiple ready — photo.png and notes.md ready",
	parameters: fixtureParameters(composerFixture()),
	play: async () => {
		await waitForConsole();
		uploadFiles([
			{ name: "photo.png", mime: "image/png", text: "1234" },
			{ name: "notes.md", mime: "text/markdown", text: "hello" },
		]);
		await waitForAttachment("photo.png", "ready");
		await waitForAttachment("notes.md", "ready");
	},
};

export const FailedAttachment: Story = {
	name: "Attachment: Failed — empty files carry nothing",
	parameters: fixtureParameters(
		composerFixture({
			uploadErrors: { "bad.txt": "empty files carry nothing" },
		}),
	),
	play: async () => {
		await waitForConsole();
		uploadFiles([{ name: "bad.txt", mime: "text/plain", text: "x" }]);
		await waitForAttachment("bad.txt", "failed");
		await waitForCondition(() => {
			const chip = attachmentChip("bad.txt");
			return chip !== null && (chip.textContent ?? "").includes("empty files carry nothing")
				? chip
				: null;
		}, "failed attachment did not show its reason");
	},
};

export const RemovedAttachment: Story = {
	name: "Attachment: Removed — notes.md gone, photo.png ready",
	parameters: fixtureParameters(composerFixture()),
	play: async () => {
		await waitForConsole();
		uploadFiles([
			{ name: "photo.png", mime: "image/png", text: "1234" },
			{ name: "notes.md", mime: "text/markdown", text: "hello" },
		]);
		await waitForAttachment("notes.md", "ready");
		clickRemoveAttachment("notes.md");
		await waitForCondition(() => {
			const photo = attachmentChip("photo.png");
			return attachmentChip("notes.md") === null &&
				photo !== null &&
				photo.dataset.status === "ready"
				? photo
				: null;
		}, "notes.md was not removed while photo.png stayed");
	},
};

export const AttachmentOnly: Story = {
	name: "Attachment: Only — n.txt ready, Send enabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.draft = draftState(
					"",
					[draftAttachment("a1", "n.txt", 3, "text/plain")],
					1700000000001,
				);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForAttachment("n.txt", "ready");
		await waitForCondition(() => {
			const send = document.querySelector('[data-testid="send"]');
			return send instanceof HTMLButtonElement && !send.disabled ? send : null;
		}, "attachment-only Send button did not enable");
	},
};

export const RestoredDraft: Story = {
	name: "Draft: Restored — half, n.txt ready, draft stamp",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.draft = draftState(
					"half",
					[draftAttachment("a1", "n.txt", 3, "text/plain")],
					1700000000001,
				);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForAttachment("n.txt", "ready");
		await waitForText("draft-stamp", "draft ·");
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "half" ? input : null;
		}, "restored draft text did not appear");
	},
};

// ---------- Status ----------

export const Sending: Story = {
	name: 'Sending: "Sending…", Stop shown',
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.draft = draftState("half", [], 1700000000001);
			},
			gates: ["send_message:home/7"],
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "half" ? input : null;
		}, "draft text before send did not appear");
		await waitMs(150);
		const send = await waitForTestId("send");
		send.click();
		await waitForText("composer-status", "Sending…");
		await waitForTestId("composer-stop");
	},
};

export const Working: Story = {
	name: 'Working: "Working…" status',
	parameters: fixtureParameters(
		composerFixture({
			entries: firstUserEntry(),
			mutateState: (state) => {
				setConversationRunning(state, true);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForText("composer-status", "Working…");
	},
};

export const ContextMeter: Story = {
	name: "Context meter: 41% (82.0k of 200.0k)",
	parameters: fixtureParameters(composerFixture({ entries: entriesWithUsage(82000) })),
	play: async () => {
		await waitForConsole();
		await waitForText("composer-context", "82.0k tok of 200.0k tok (41%)");
	},
};

export const HighContextCompact: Story = {
	name: "High context: 75% and Compact button",
	parameters: fixtureParameters(composerFixture({ entries: entriesWithUsage(150000) })),
	play: async () => {
		await waitForConsole();
		await waitForText("composer-context", "150.0k tok of 200.0k tok (75%)");
		await waitForTestId("composer-compact");
	},
};

// ---------- Running and queued ----------

export const RunningStop: Story = {
	name: "Running: Stop shown, Queue and Steer disabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				setConversationRunning(state, true);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForTestId("composer-stop");
		await waitForCondition(() => {
			const queue = document.querySelector('[data-testid="queue-send"]');
			const steer = document.querySelector('[data-testid="steer-send"]');
			return queue instanceof HTMLButtonElement &&
				queue.disabled &&
				steer instanceof HTMLButtonElement &&
				steer.disabled
				? queue
				: null;
		}, "empty running composer did not keep Queue and Steer disabled");
	},
};

export const RunningWithText: Story = {
	name: "Running with text: Queue and Steer enabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				setConversationRunning(state, true);
				state.draft = draftState("half", [], 1700000000001);
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			const queue = document.querySelector('[data-testid="queue-send"]');
			const steer = document.querySelector('[data-testid="steer-send"]');
			return input instanceof HTMLTextAreaElement &&
				input.value === "half" &&
				queue instanceof HTMLButtonElement &&
				!queue.disabled &&
				steer instanceof HTMLButtonElement &&
				!steer.disabled
				? queue
				: null;
		}, "running composer with text did not enable Queue and Steer");
	},
};

export const QueuedRow: Story = {
	name: 'Queued row: "Wait please", tag queued',
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => setConversationRunning(state, true),
			streamEvents: {
				"home/7": [inboxFrame([{ id: "u1", mode: "followUp", content: "Wait please" }])],
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForTestId("queued-u1");
		await waitForText("queued-u1", "queued");
		await waitForText("queued-u1", "Wait please");
	},
};

export const SteerRow: Story = {
	name: 'Steer row: "Now please", tag steer',
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => setConversationRunning(state, true),
			streamEvents: {
				"home/7": [inboxFrame([{ id: "u1", mode: "steer", content: "Now please" }])],
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForTestId("queued-u1");
		await waitForText("queued-u1", "steer");
		await waitForText("queued-u1", "Now please");
	},
};

export const WaitingForNextTurn: Story = {
	name: "Waiting for next turn: Queued row",
	parameters: fixtureParameters(
		composerFixture({
			streamEvents: {
				"home/7": [inboxFrame([{ id: "u1", mode: "followUp", content: "Wait please" }])],
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForTestId("queued-u1");
		await waitForText("queued-u1", "waiting for the next turn");
	},
};

export const CancellingRow: Story = {
	name: "Cancelling queued row: Wait please, cancel disabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => setConversationRunning(state, true),
			streamEvents: {
				"home/7": [inboxFrame([{ id: "u1", mode: "followUp", content: "Wait please" }])],
			},
			gates: ["withdraw_submission"],
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForTestId("queued-u1");
		const cancel = await waitForTestId("queued-cancel-u1");
		cancel.click();
		await waitForCondition(() => {
			const row = document.querySelector('[data-testid="queued-u1"]');
			const button = document.querySelector('[data-testid="queued-cancel-u1"]');
			return row instanceof HTMLElement &&
				row.classList.contains("is-cancelling") &&
				button instanceof HTMLButtonElement &&
				button.disabled
				? row
				: null;
		}, "queued row did not enter cancelling state");
	},
};

export const OptimisticQueuedRow: Story = {
	name: "Optimistic queued row: half, Sending…, cancel disabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				setConversationRunning(state, true);
				state.draft = draftState("half", [], 1700000000001);
			},
			gates: ["send_message:home/7"],
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "half" ? input : null;
		}, "draft text before queue did not appear");
		await waitMs(150);
		const queue = await waitForTestId("queue-send");
		queue.click();
		const row = await waitForSelector('[data-testid^="queued-optimistic-"]');
		await waitForText(row.dataset.testid ?? "", "half");
		await waitForText("composer-status", "Sending…");
		await waitForCondition(() => {
			const button = row.querySelector("button");
			return button instanceof HTMLButtonElement && button.disabled ? button : null;
		}, "optimistic queued row cancel did not stay disabled");
	},
};

// ---------- Blocked, subagent and stale pin ----------

export const BlockedNoProvider: Story = {
	name: "Blocked: No provider connected — pin not available here",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.providers = [];
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForText("composer-blocked", "No provider connected");
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.disabled ? input : null;
		}, "blocked composer input did not disable");
	},
};

export const BlockedNoModel: Story = {
	name: "Blocked: No model allowed — pin not available here",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.providers = noModelProviders();
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForText("composer-blocked", "No model allowed");
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.disabled ? input : null;
		}, "blocked composer input did not disable");
	},
};

export const Subagent: Story = {
	name: "Subagent: Set by its creator, pickers disabled",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.subagent = true;
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(
			() => noteText("set by its creator"),
			"subagent note did not appear",
		);
		await waitForCondition(() => {
			const chip =
				document.querySelector('[data-testid="model-chip"]') ??
				document.querySelector('[data-testid="composer-summary-chip"]');
			return chip instanceof HTMLButtonElement && chip.disabled ? chip : null;
		}, "subagent picker chip did not disable");
	},
};

export const StalePin: Story = {
	name: "Stale pin: Not available here",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "claude-sonnet-5-5",
					thinkingLevel: "medium",
					definition: "general",
				};
				state.defaultModel = { provider: "anthropic", modelId: "claude-sonnet-5-5" };
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(
			() => noteText("not available here"),
			"stale pin note did not appear",
		);
	},
};

// ---------- Ambient ----------

export const AmbientReconnecting: Story = {
	name: 'Ambient reconnecting: Pill "reconnecting", input enabled',
	parameters: fixtureParameters(
		composerFixture({
			streamEvents: {
				"home/7": [
					{
						delayMs: 0,
						kind: "error",
						data: "gateway stream failed: reset",
					},
				],
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await waitForCondition(() => {
			const pill = document.querySelector('[data-testid="ambient-pill"]');
			const input = document.querySelector('[data-testid="composer-input"]');
			return pill instanceof HTMLElement &&
				pill.textContent === "reconnecting" &&
				input instanceof HTMLTextAreaElement &&
				!input.disabled
				? pill
				: null;
		}, "reconnecting ambient pill did not appear");
	},
};

// ---------- Slash menu ----------

export const SlashFiltered: Story = {
	name: "Slash menu: Filtered — /compact and /context",
	parameters: fixtureParameters(composerFixture({ commands: composerCommands })),
	play: async () => {
		await waitForConsole();
		setValueByTestId("composer-input", "/co");
		const menu = await waitForTestId("slash-menu");
		await waitForCondition(() => {
			const text = menu.textContent ?? "";
			const rows = menu.querySelectorAll('[role="option"]');
			return text.includes("/compact") && text.includes("/context") && rows.length === 2
				? menu
				: null;
		}, "filtered slash menu did not show /compact and /context");
	},
};

export const SlashHighlighted: Story = {
	name: "Slash menu: Highlighted — /context row active",
	parameters: fixtureParameters(composerFixture({ commands: composerCommands })),
	play: async () => {
		await waitForConsole();
		setValueByTestId("composer-input", "/");
		await waitForTestId("slash-menu");
		pressKey("ArrowDown");
		await waitForCondition(() => {
			const active = document.querySelector(
				'[data-testid="slash-menu"] [data-active="true"] .name',
			);
			return active !== null && active.textContent === "/context" ? active : null;
		}, "slash menu did not highlight /context");
	},
};

export const SlashOverflow: Story = {
	name: "Slash menu: Overflow — first 8 rows, +4 more",
	parameters: fixtureParameters(composerFixture({ commands: composerCommands })),
	play: async () => {
		await waitForConsole();
		setValueByTestId("composer-input", "/");
		await waitForTestId("slash-menu");
		await waitForText("slash-menu", "+4 more — keep typing to narrow");
	},
};

export const SlashDismissed: Story = {
	name: "Slash menu: Dismissed — /co, menu hidden",
	parameters: fixtureParameters(composerFixture({ commands: composerCommands })),
	play: async () => {
		await waitForConsole();
		setValueByTestId("composer-input", "/co");
		await waitForTestId("slash-menu");
		pressKey("Escape");
		await waitForNoTestId("slash-menu");
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "/co" ? input : null;
		}, "composer text changed after dismissing the slash menu");
	},
};

export const SlashCompletion: Story = {
	name: "Slash menu: Completion — /context, menu hidden",
	parameters: fixtureParameters(composerFixture({ commands: composerCommands })),
	play: async () => {
		await waitForConsole();
		setValueByTestId("composer-input", "/co");
		await waitForTestId("slash-menu");
		pressKey("ArrowDown");
		await waitForCondition(() => {
			const active = document.querySelector(
				'[data-testid="slash-menu"] [data-active="true"] .name',
			);
			return active !== null && active.textContent === "/context" ? active : null;
		}, "slash menu did not highlight /context before completion");
		pressKey("Enter");
		await waitForNoTestId("slash-menu");
		await waitForCondition(() => {
			const input = document.querySelector('[data-testid="composer-input"]');
			return input instanceof HTMLTextAreaElement && input.value === "/context "
				? input
				: null;
		}, "slash command completion did not fill /context");
	},
};

// ---------- Pickers ----------

export const ModelInherited: Story = {
	name: "Model picker: Inherits install, provider groups and selected",
	parameters: fixtureParameters(composerFixture()),
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForCondition(() => {
			const screen = pickerScreen("model");
			if (screen === null) return null;
			const text = screen.textContent ?? "";
			const selected = document.querySelector('[data-testid="model-option-sonnet-4.5"]');
			return text.includes("inherits install") &&
				text.includes("Anthropic") &&
				text.includes("OpenAI") &&
				selected instanceof HTMLElement &&
				selected.classList.contains("on")
				? screen
				: null;
		}, "model picker did not show inherited provider groups with sonnet selected");
	},
};

export const ModelPinned: Story = {
	name: "Model picker: Pinned — opus-4.5 selected, Reset to defaults",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "opus-4.5",
					thinkingLevel: "medium",
					definition: "general",
				};
				state.inherited = { model: false, thinking: true, agent: true };
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForCondition(() => {
			const screen = pickerScreen("model");
			if (screen === null) return null;
			const selected = document.querySelector('[data-testid="model-option-opus-4.5"]');
			return (screen.textContent ?? "").includes("pinned") &&
				selected instanceof HTMLElement &&
				selected.classList.contains("on") &&
				screen.querySelector('[data-testid="reset-defaults"]') !== null
				? screen
				: null;
		}, "pinned model picker did not show opus selected and Reset to defaults");
	},
};

export const ModelNoMatches: Story = {
	name: "Model picker: No matches for zzz",
	parameters: fixtureParameters(composerFixture()),
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForTestId("model-filter");
		setValueByTestId("model-filter", "zzz");
		await waitForCondition(() => {
			const screen = pickerScreen("model");
			return screen !== null && (screen.textContent ?? "").includes("No matches")
				? screen
				: null;
		}, "model picker did not show No matches");
	},
};

export const ModelStale: Story = {
	name: "Model picker: Stale model, not available here",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "claude-sonnet-5-5",
					thinkingLevel: "medium",
					definition: "general",
				};
				state.defaultModel = { provider: "anthropic", modelId: "claude-sonnet-5-5" };
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForCondition(() => {
			const screen = pickerScreen("model");
			return screen !== null && (screen.textContent ?? "").includes("not available here")
				? screen
				: null;
		}, "stale model picker did not show not available here");
	},
};

export const EffortRequested: Story = {
	name: "Effort picker: Levels and xhigh was asked",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "sonnet-4.5",
					thinkingLevel: "high",
					thinkingRequested: "xhigh",
					definition: "general",
				};
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await openPicker("model");
		await waitForCondition(() => {
			const screen = pickerScreen("model");
			if (screen === null) return null;
			const text = screen.textContent ?? "";
			const high = screen.querySelector('[data-testid="effort-high"]');
			return text.includes("xhigh was asked") &&
				text.includes("off") &&
				text.includes("low") &&
				text.includes("medium") &&
				high instanceof HTMLElement &&
				high.classList.contains("on")
				? screen
				: null;
		}, "effort picker did not show levels and xhigh was asked");
	},
};

export const AgentPicker: Story = {
	name: "Agent picker: Reviewer selected, pinned, Use the default",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "sonnet-4.5",
					thinkingLevel: "medium",
					definition: "reviewer",
				};
				state.inherited = { model: true, thinking: true, agent: false };
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		await openPicker("agent");
		await waitForCondition(() => {
			const screen = pickerScreen("agent");
			if (screen === null) return null;
			const selected = screen.querySelector('[data-testid="agent-option-reviewer"]');
			const text = screen.textContent ?? "";
			return text.includes("pinned") &&
				text.includes("Use the default") &&
				selected instanceof HTMLElement &&
				selected.classList.contains("on")
				? screen
				: null;
		}, "agent picker did not show reviewer selected and pinned");
	},
};

export const CombinedSheet: Story = {
	name: "Agent, model and effort: Reviewer, haiku-4.5 and low",
	parameters: fixtureParameters(
		composerFixture({
			mutateState: (state) => {
				state.agent = {
					provider: "anthropic",
					modelId: "haiku-4.5",
					thinkingLevel: "low",
					definition: "reviewer",
				};
				state.inherited = { model: false, thinking: false, agent: false };
			},
		}),
	),
	play: async () => {
		await waitForConsole();
		const summary = document.querySelector('[data-testid="composer-summary-chip"]');
		if (summary instanceof HTMLButtonElement) {
			await openCombinedSheetIfCompact();
		} else {
			const chip = await waitForTestId("model-chip");
			chip.click();
			await waitForTestId("model-popover");
		}
		await waitForCondition(() => {
			const selectedAgent = document.querySelector('[data-testid="agent-option-reviewer"]');
			const agentChip = document.querySelector('[data-testid="agent-chip"]');
			const selectedModel = document.querySelector('[data-testid="model-option-haiku-4.5"]');
			const effort = document.querySelector('[data-testid="effort-low"]');
			const screen = pickerScreen("model");
			const agentOn =
				(selectedAgent instanceof HTMLElement && selectedAgent.classList.contains("on")) ||
				(agentChip !== null && (agentChip.textContent ?? "").includes("reviewer"));
			return screen !== null &&
				agentOn &&
				selectedModel instanceof HTMLElement &&
				selectedModel.classList.contains("on") &&
				effort instanceof HTMLElement &&
				effort.classList.contains("on")
				? screen
				: null;
		}, "combined picker did not show reviewer, haiku-4.5 and low selected");
	},
};
