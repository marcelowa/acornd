import type { RunFinishedNotice, RunFinishedOutcome } from "./bridgeContract";
import type { EntryView, WireSecretEvent } from "./wire";

export interface RunFinishedInput {
	workspace: string;
	conversation: string;
	sessionTitle: string;
	previousRunsFailed?: number | undefined;
	currentRunsFailed?: number | undefined;
	entries: readonly EntryView[];
	hasSecretRequest: boolean;
	startedAt?: number | undefined;
	now?: number | undefined;
}

/** The queued secret requests waiting in one session, by id. */
export function queuedSecretIds(
	pending: readonly WireSecretEvent[],
	conversation: string,
): ReadonlySet<string> {
	return new Set(
		pending
			.filter((item) => item.queued === true && item.conversationId === conversation)
			.map((item) => item.requestId),
	);
}

export function runFinishedOutcome(input: {
	previousRunsFailed?: number | undefined;
	currentRunsFailed?: number | undefined;
	entries: readonly EntryView[];
	hasSecretRequest: boolean;
}): RunFinishedOutcome {
	if (input.hasSecretRequest) return "action-required";
	if (
		input.previousRunsFailed !== undefined &&
		input.currentRunsFailed !== undefined &&
		input.currentRunsFailed > input.previousRunsFailed
	) {
		return "failed";
	}
	const last = [...input.entries]
		.reverse()
		.find((entry) => entry.kind === "assistant" || entry.kind === "tool");
	if (last?.kind === "assistant" && last.error !== undefined) return "failed";
	if (last?.kind === "tool" && last.block.status === "failed") return "failed";
	return "finished";
}

export function runFinishedNotice(input: RunFinishedInput): RunFinishedNotice {
	const now = input.now ?? Date.now();
	const durationSeconds =
		input.startedAt === undefined
			? undefined
			: Math.max(0, Math.round((now - input.startedAt) / 1000));
	const notice: RunFinishedNotice = {
		workspace: input.workspace,
		conversation: input.conversation,
		sessionTitle: input.sessionTitle,
		outcome: runFinishedOutcome(input),
	};
	if (durationSeconds !== undefined) notice.durationSeconds = durationSeconds;
	return notice;
}
