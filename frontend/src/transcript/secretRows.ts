import type { AnsweredSecret } from "../pendingSecrets";
import type { EntryView, WireSecretEvent } from "../wire";

export type TranscriptRow =
	| { kind: "entry"; entry: EntryView }
	| { kind: "waiting"; request: WireSecretEvent }
	| { kind: "answered"; answered: AnsweredSecret };

/**
 * Put each request where the agent asked for it: in place of the `secret` tool block, or after
 * the block of the tool that made the call. A waiting request whose call is in no loaded entry
 * goes to the end once there is no older history left that could hold it.
 */
export function transcriptRows(
	entries: readonly EntryView[],
	waiting: readonly WireSecretEvent[],
	answered: readonly AnsweredSecret[],
	hasEarlier: boolean,
): TranscriptRow[] {
	// The last block with a call id wins: some providers reuse ids.
	const calls = new Map<string, string>();
	for (const entry of entries) {
		if (entry.kind === "tool" && entry.block.callId !== undefined) {
			calls.set(entry.block.callId, entry.id);
		}
	}
	const placed = new Map<string, TranscriptRow[]>();
	const tail: TranscriptRow[] = [];
	const place = (callId: string | undefined, row: TranscriptRow): boolean => {
		const entryId = callId === undefined ? undefined : calls.get(callId);
		if (entryId === undefined) return false;
		placed.set(entryId, [...(placed.get(entryId) ?? []), row]);
		return true;
	};
	for (const item of answered) place(item.toolCallId, { kind: "answered", answered: item });
	for (const request of waiting) {
		const row: TranscriptRow = { kind: "waiting", request };
		if (place(request.toolCallId, row)) continue;
		if (entries.length > 0 && (request.toolCallId === undefined || !hasEarlier)) tail.push(row);
	}
	const rows: TranscriptRow[] = [];
	for (const entry of entries) {
		const cards = placed.get(entry.id) ?? [];
		const replaced = cards.length > 0 && entry.kind === "tool" && entry.block.name === "secret";
		if (!replaced) rows.push({ kind: "entry", entry });
		rows.push(...cards);
	}
	return [...rows, ...tail];
}
