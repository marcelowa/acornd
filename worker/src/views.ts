/**
 * View frames: each attached conversation's committed view, sent whole and numbered.
 * See docs/adr/0002-layers-and-protocol.md, "Attachment and resume", and
 * docs/adr/0042-transcript-pages-on-demand.md for the paged mode.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
	type ConversationView,
	ConversationTranscript,
	type Harness,
} from "@earendil-works/pi-durable";
import type { Conversations } from "./conversations.ts";
import { MessagesDoc } from "./delegation-tasks.ts";
import { conversationIdOf } from "./meta.ts";
import { type Frame, log } from "./protocol.ts";
import type { CommandTable, WorkerContext } from "./worker.ts";

const CONTEXT = BACKGROUND_CONTEXT;

export interface Views {
	/** Watch a conversation and send its view, now and on every change. */
	attach(conversationId: string, pages?: boolean): Promise<void>;
	detach(conversationId: string, pages?: boolean): void;
	/** The last sequence number sent for a conversation and mode, 0 before the first. */
	seq(conversationId: string, pages?: boolean): number;
}

/** One live view per conversation and mode: legacy whole transcript, or paged newest window. */
function viewKey(conversationId: string, pages: boolean): string {
	return `${conversationId}\u001f${pages ? "pages" : "all"}`;
}

export function createViews({
	harness,
	conversations,
	write,
}: {
	harness: Harness;
	conversations: Conversations;
	write: (frame: Frame) => void;
}): Views {
	const subscriptions = new Map<string, { dispose: () => void }>();
	const seqs = new Map<string, number>();

	function nextSeq(key: string): number {
		const next = (seqs.get(key) ?? 0) + 1;
		seqs.set(key, next);
		return next;
	}

	/**
	 * View frames, serialized per conversation and mode, carrying our own annotation.
	 *
	 * The view mounts only durable's documents, so anything of ours the interface needs —
	 * here, which user-visible entries were sent by another conversation — travels beside
	 * the value. The chain keeps sequence numbers in order when a frame's annotation has to
	 * be read asynchronously.
	 *
	 * The paged key and the legacy key are separate caches and separate frame streams: an
	 * old browser tab and a lazy desktop client can watch the same conversation together,
	 * and neither frame shape replaces the other in the gateway.
	 */
	const viewChains = new Map<string, Promise<void>>();
	// The last view per conversation and mode, so a change to our own documents can be
	// announced without re-reading the view or waiting for durable to commit something it mounts.
	const lastViewValue = new Map<string, unknown>();

	function enqueueView(conversationId: string, pages: boolean, value: unknown): void {
		const key = viewKey(conversationId, pages);
		lastViewValue.set(key, value);
		const previous = viewChains.get(key) ?? Promise.resolve();
		const next = previous.then(async () => {
			const messages = await harness
				.snapshot(MessagesDoc, conversationIdOf(conversationId), CONTEXT)
				.catch((error: unknown) => {
					// Never swallow this: a silent failure here is why attribution looked
					// like it was never recorded.
					log(`senders read failed for ${conversationId}:`, error);
					return undefined;
				});
			const senders = messages?.senders ?? {};
			write({
				type: "view",
				conversationId,
				seq: nextSeq(key),
				value,
				...(pages ? { pages: true } : {}),
				...(Object.keys(senders).length === 0 ? {} : { acornd: { senders } }),
			});
		});
		viewChains.set(key, next);
	}

	async function attach(conversationId: string, pages = false): Promise<void> {
		const conversation = await conversations.get(conversationId);
		const key = viewKey(conversationId, pages);
		subscriptions.get(key)?.dispose();

		// The paged path forwards durable's window untouched: it starts at the newest 50 entries
		// and drops its oldest in one splice past 100, carrying `before` as the page cursor. It
		// never preloads older pages and never sends the whole transcript.
		//
		// The legacy path stays for the old browser interface, which reads a whole transcript in
		// one frame. It is the only place that pages the history in; nothing else does, and the
		// paged path never calls the entries loader here.
		const transcript = pages
			? undefined
			: new ConversationTranscript((query, limit, context) =>
					conversation.entries(query, limit, undefined, context),
				);
		// One publish at a time, in the order the frames arrived: paging the legacy history in is
		// a round trip, and a later window finishing first would hand the gateway an older value
		// with a newer sequence number.
		let publishing: Promise<void> = Promise.resolve();
		const publish = (value: ConversationView, context: Context): Promise<void> => {
			publishing = publishing.then(async () => {
				if (pages) {
					enqueueView(conversationId, true, value);
					return;
				}
				let merged = transcript!.merge(value);
				while (merged.items[0]?.kind === "earlier") {
					merged = await transcript!.loadEarlier(context);
				}
				enqueueView(conversationId, false, {
					conversation: merged.conversation,
					docs: merged.docs,
					entries: merged.items.flatMap((item) =>
						item.kind === "entry" ? [item.entry] : [],
					),
				});
			});
			publishing = publishing.catch((error: unknown) =>
				log(`view publish failed for ${conversationId}:`, error),
			);
			return publishing;
		};

		const view = await conversation.watch(CONTEXT, transcript?.resume);
		await publish(view.value, CONTEXT);
		view.start(async (call, context) => {
			// A failure the source recovers from does not end the watch: the next value arrives as
			// a replacement, and the interface redraws from it. Nothing is lost but this frame.
			if (call.kind === "failed") {
				log(`view watch failed for ${conversationId}:`, call.error);
				return;
			}
			await publish(call.value, context);
		});

		// Durable's view mounts only its own documents, so a commit that writes ours does
		// not advance it and produces no frame. `watchDoc` is the documented way to observe
		// a document of our own; when it changes, the annotation the interface reads has
		// changed with it, so the current view is emitted again.
		const messages = await harness.watchDoc(
			MessagesDoc,
			conversationIdOf(conversationId),
			CONTEXT,
		);
		messages?.start(async () => {
			const current = lastViewValue.get(key);
			if (current !== undefined) enqueueView(conversationId, pages, current);
		});

		subscriptions.set(key, {
			dispose: () => {
				void view.stop();
				void messages?.stop();
			},
		});
	}

	return {
		attach,
		detach(conversationId, pages = false) {
			const key = viewKey(conversationId, pages);
			subscriptions.get(key)?.dispose();
			subscriptions.delete(key);
		},
		seq: (conversationId, pages = false) => seqs.get(viewKey(conversationId, pages)) ?? 0,
	};
}

export function viewCommands({ views }: WorkerContext): Pick<CommandTable, "attach" | "detach"> {
	return {
		attach: async (command) => {
			const pages = command.pages === true;
			await views.attach(command.conversationId, pages);
			return {
				conversationId: command.conversationId,
				seq: views.seq(command.conversationId, pages),
			};
		},
		detach: async (command) => {
			views.detach(command.conversationId, command.pages === true);
			return undefined;
		},
	};
}
