import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CommandRegistry } from "../commands";
import { transcriptRows, type TranscriptRow } from "../transcript/secretRows";
import { Transcript, type TranscriptSecrets } from "../transcript/Transcript";
import type { EntryView, WireSecretEvent } from "../wire";

function tool(id: string, callId: string, name = "secret"): EntryView {
	return {
		kind: "tool",
		id,
		block: { kind: "tool", id, callId, name, args: "", status: "done", output: "" },
	};
}

function ask(requestId: string, toolCallId?: string): WireSecretEvent {
	return { kind: "request", requestId, conversationId: "7", name: "TOKEN", toolCallId };
}

const describeRow = (row: TranscriptRow): string =>
	row.kind === "entry"
		? row.entry.id
		: row.kind === "waiting"
			? `card ${row.request.requestId}`
			: `answered ${row.answered.requestId}`;

describe("where a secret card goes", () => {
	const entries = [tool("1", "a"), tool("2", "code", "codemode"), tool("3", "b")];

	it("takes the secret block's place and follows any other tool's block", () => {
		const answered = {
			requestId: "done",
			conversationId: "7",
			toolCallId: "b",
			name: "TOKEN",
			outcome: "saved" as const,
		};
		const rows = transcriptRows(entries, [ask("x", "a"), ask("y", "code")], [answered], false);
		expect(rows.map(describeRow)).toEqual(["card x", "2", "card y", "answered done"]);
	});

	it("waits for older history that may hold the call, then falls back to the end", () => {
		expect(
			transcriptRows(entries, [ask("old", "gone")], [], true).map(describeRow),
		).not.toContain("card old");
		expect(describeRow(transcriptRows(entries, [ask("old", "gone")], [], false)[3]!)).toBe(
			"card old",
		);
		// A request stored before its call was recorded.
		expect(describeRow(transcriptRows(entries, [ask("legacy")], [], true)[3]!)).toBe(
			"card legacy",
		);
		expect(transcriptRows([], [ask("early")], [], false)).toEqual([]);
	});
});

const commands = { available: () => false, run: vi.fn() } as unknown as CommandRegistry;
const nothing = async (): Promise<void> => undefined;

function secrets(extra: Partial<TranscriptSecrets>): TranscriptSecrets {
	return { waiting: [], answered: [], onAnswer: nothing, onCancel: nothing, ...extra };
}

function view(
	entries: EntryView[],
	extra: Partial<TranscriptSecrets>,
	hasEarlier: boolean,
	onLoadEarlier: () => void,
) {
	return (
		<Transcript
			entries={entries}
			commands={commands}
			secrets={secrets(extra)}
			paging={{ hasEarlier, loadingEarlier: false, onLoadEarlier, resetKey: "home:7" }}
		/>
	);
}

describe("jumping to a secret card", () => {
	it("loads earlier pages until the card is there, then focuses the value once", () => {
		const load = vi.fn();
		const onJumped = vi.fn();
		const extra = { waiting: [ask("x", "a")], jump: "x", focusValue: true, onJumped };
		const { rerender } = render(view([tool("9", "z", "bash")], extra, true, load));
		expect(load).toHaveBeenCalledTimes(1);
		rerender(view([tool("9", "z", "bash")], extra, true, load));
		expect(load).toHaveBeenCalledTimes(1);
		expect(onJumped).not.toHaveBeenCalled();
		rerender(view([tool("1", "a"), tool("9", "z", "bash")], extra, true, load));
		expect(screen.getByTestId("secret-request-value")).toHaveFocus();
		expect(onJumped).toHaveBeenCalled();
	});

	it("leaves focus alone without a mouse", () => {
		render(
			view([tool("1", "a")], { waiting: [ask("x", "a")], jump: "x" }, false, () => undefined),
		);
		expect(screen.getByTestId("secret-request-value")).not.toHaveFocus();
	});

	it("points up to a card in unloaded history, and the cue goes there", () => {
		const load = vi.fn();
		render(view([tool("9", "z", "bash")], { waiting: [ask("x", "a")] }, true, load));
		expect(screen.getByTestId("secret-cue")).toHaveTextContent("Needs a secret 1↑");
		expect(load).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("secret-cue"));
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("keeps what was typed when the card moves to its place", () => {
		const extra = { waiting: [ask("x", "a")] };
		const load = () => undefined;
		const { rerender } = render(view([tool("9", "z", "bash")], extra, false, load));
		fireEvent.change(screen.getByTestId("secret-request-value"), {
			target: { value: "typed" },
		});
		rerender(view([tool("9", "z", "bash"), tool("10", "a")], extra, false, load));
		expect(screen.getByTestId("secret-request-value")).toHaveValue("typed");
	});
});
