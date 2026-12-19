import type { DraftAttachmentInfo } from "./gatewayData";

/**
 * The composer's draft, as a value: the words, and the files that already staged. It is the
 * workspace's, not the browser's: one is saved and shown in the room it was written in, so
 * this module is where the console decides which of two copies is the one on screen.
 */
export interface Draft {
	text: string;
	attachments: DraftAttachmentInfo[];
}

export interface StoredDraft extends Draft {
	updatedAt?: number | undefined;
}

export const NO_DRAFT: Draft = { text: "", attachments: [] };

/** Same words and same files. Ids are the identity: a file of the same name is another upload. */
export function sameDraft(a: Draft, b: Draft): boolean {
	return (
		a.text === b.text &&
		a.attachments.length === b.attachments.length &&
		a.attachments.every((file, index) => file.id === b.attachments[index]?.id)
	);
}

/**
 * The draft the composer shows, from the three copies that exist: this machine's own edit
 * while it may not have landed, the server's copy, and the last value this client wrote or
 * read. The newest copy wins, and only the gateway's stamp can say which that is.
 *
 * 1. A local edit wins while it is still on its way.
 * 2. The server's copy wins when it moved after the last thing this client wrote or read.
 * 3. Otherwise the last value this client wrote stays on screen, so an older echo cannot
 *    put older words back.
 */
export function shownDraft(copies: {
	edit?: Draft | undefined;
	server?: StoredDraft | undefined;
	written?: StoredDraft | undefined;
}): Draft {
	const { edit, server, written } = copies;
	if (edit !== undefined) return edit;
	if (server !== undefined && (server.updatedAt ?? 0) > (written?.updatedAt ?? 0)) {
		return { text: server.text, attachments: server.attachments };
	}
	if (written !== undefined) {
		return { text: written.text, attachments: written.attachments };
	}
	return NO_DRAFT;
}
