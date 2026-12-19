import { describe, expect, it } from "vitest";
import { pendingUserEntry, prunePendingEntries, type EntryView } from "../wire";

function committedUser(id: string, text: string): EntryView {
	return { kind: "user", id, text };
}

describe("optimistic pending entries", () => {
	it("maps pending records to user entries with sending and queued state", () => {
		expect(
			pendingUserEntry({ id: "pending-1", text: "Hello", queued: false, baseline: [] }),
		).toEqual({
			kind: "user",
			id: "pending-1",
			text: "Hello",
			pending: true,
		});
		expect(
			pendingUserEntry({ id: "pending-2", text: "Hello", queued: true, baseline: [] }),
		).toEqual({
			kind: "user",
			id: "pending-2",
			text: "Hello",
			pending: true,
			queued: true,
		});
	});

	it("matches committed entries oldest first and ignores entries that existed before the send", () => {
		const pending = [
			{ id: "pending-1", text: "Hello", queued: true, baseline: ["1"] },
			{ id: "pending-2", text: "Hello", queued: true, baseline: ["1"] },
		];
		const committed: EntryView[] = [
			committedUser("1", "Hello"),
			committedUser("2", "Hello"),
			{ kind: "assistant", id: "3", blocks: [] },
		];
		const remaining = prunePendingEntries(pending, committed);
		expect(remaining.map((item) => item.id)).toEqual(["pending-2"]);
		const done = prunePendingEntries(remaining, [...committed, committedUser("4", "Hello")]);
		expect(done).toEqual([]);
	});

	it("keeps unmatched pending messages", () => {
		const pending = [{ id: "pending-1", text: "Other", queued: false, baseline: [] }];
		expect(prunePendingEntries(pending, [committedUser("1", "Hello")])).toEqual(pending);
	});
});
