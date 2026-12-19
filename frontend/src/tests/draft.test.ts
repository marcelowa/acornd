import { describe, expect, it } from "vitest";
import { NO_DRAFT, sameDraft, shownDraft, type Draft, type StoredDraft } from "../draft";

const file = (id: string) => ({ id, name: `${id}.png`, size: 1200, mime: "image/png" });
const draft = (text: string, ids: string[] = []): Draft => ({
	text,
	attachments: ids.map(file),
});
const wire = (text: string, updatedAt: number, ids: string[] = []): StoredDraft => ({
	text,
	updatedAt,
	attachments: ids.map(file),
});

describe("the draft the composer shows", () => {
	it("an edit of this machine's wins while it is still on its way", () => {
		expect(
			shownDraft({
				edit: draft("half a tho"),
				server: wire("half", 10),
				written: wire("half", 10),
			}),
		).toEqual(draft("half a tho"));
	});

	it("another machine's newer words win when nothing local is unsaved", () => {
		expect(
			shownDraft({
				server: wire("typed on the laptop", 20, ["a1"]),
				written: wire("typed on the phone", 10),
			}),
		).toEqual(draft("typed on the laptop", ["a1"]));
	});

	it("a message sent from another machine clears this one's composer", () => {
		expect(shownDraft({ server: wire("", 30), written: wire("send me", 20) })).toEqual(
			NO_DRAFT,
		);
	});

	it("an echo raised before a save landed does not put older words back", () => {
		expect(shownDraft({ server: wire("old", 10), written: wire("newer words", 20) })).toEqual(
			draft("newer words"),
		);
	});

	it("a room with nothing anywhere is empty", () => {
		expect(shownDraft({})).toEqual(NO_DRAFT);
		expect(shownDraft({ server: wire("", 0) })).toEqual(NO_DRAFT);
	});
});

describe("sameDraft", () => {
	it("files are the same when their ids are, whatever they are called", () => {
		expect(sameDraft(draft("hi", ["a1"]), draft("hi", ["a1"]))).toBe(true);
		expect(sameDraft(draft("hi", ["a1"]), draft("hi", ["a2"]))).toBe(false);
		expect(sameDraft(draft("hi", ["a1"]), draft("hi"))).toBe(false);
		expect(sameDraft(draft("hi"), draft("bye"))).toBe(false);
	});
});
