import { parseSecretEvent, type WireSecretEvent } from "./wire";

/** A closed request: where its card was and how it ended. It never holds a value. */
export interface AnsweredSecret {
	requestId: string;
	conversationId: string;
	toolCallId: string;
	name: string;
	outcome: "saved" | "cancelled";
}

/** Read `State.answeredSecrets`. */
export function parseAnsweredSecrets(raw: unknown): AnsweredSecret[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((item): item is AnsweredSecret => {
		if (typeof item !== "object" || item === null) return false;
		const record = item as Record<string, unknown>;
		return (
			["requestId", "conversationId", "toolCallId", "name"].every(
				(key) => typeof record[key] === "string",
			) &&
			(record.outcome === "saved" || record.outcome === "cancelled")
		);
	});
}

/** Add closed requests to the known ones. An outcome never changes, so nothing is dropped. */
export function mergeAnsweredSecrets(
	current: readonly AnsweredSecret[],
	incoming: readonly AnsweredSecret[],
): AnsweredSecret[] {
	const known = new Set(current.map((item) => item.requestId));
	return [...current, ...incoming.filter((item) => !known.has(item.requestId))];
}

/**
 * What an outcome leaves in the transcript, before the next state says so. Only a request with a
 * card and a known tool call leaves anything.
 */
export function answeredFrom(
	request: WireSecretEvent | undefined,
	outcome: AnsweredSecret["outcome"],
): AnsweredSecret[] {
	const { requestId, conversationId, toolCallId, name } = request ?? {};
	if (
		request === undefined ||
		requestId === undefined ||
		conversationId === undefined ||
		toolCallId === undefined ||
		name === undefined ||
		!answerableSecret(request)
	) {
		return [];
	}
	return [{ requestId, conversationId, toolCallId, name, outcome }];
}

/** Read `State.pending`: the durable requests of one workspace, each shaped like its request event. */
export function parsePendingSecrets(raw: unknown): WireSecretEvent[] {
	if (!Array.isArray(raw)) return [];
	const items: WireSecretEvent[] = [];
	for (const item of raw) {
		if (typeof item !== "object" || item === null) continue;
		const parsed = parseSecretEvent({ ...item, kind: "request" });
		if (parsed !== undefined) items.push(parsed);
	}
	return items;
}

/**
 * Apply a state snapshot. The snapshot is the whole set of queued requests; a request that is not
 * queued comes from an older gateway, lives only in its event, and is kept. Known requests keep
 * their place, so the card a person is typing into does not move.
 */
export function hydratePendingSecrets(
	current: readonly WireSecretEvent[],
	snapshot: readonly WireSecretEvent[],
): WireSecretEvent[] {
	const incoming = new Map(snapshot.map((item) => [item.requestId, item]));
	const kept: WireSecretEvent[] = [];
	for (const item of current) {
		const next = incoming.get(item.requestId);
		if (next !== undefined) kept.push(next);
		else if (item.queued !== true) kept.push(item);
		incoming.delete(item.requestId);
	}
	return [...kept, ...incoming.values()];
}

/** Apply one `secret` stream event: a request is added or replaced, an outcome removes it. */
export function applySecretEvent(
	current: readonly WireSecretEvent[],
	event: WireSecretEvent,
): WireSecretEvent[] {
	if (event.kind !== "request") {
		return current.filter((item) => item.requestId !== event.requestId);
	}
	return current.some((item) => item.requestId === event.requestId)
		? current.map((item) => (item.requestId === event.requestId ? event : item))
		: [...current, event];
}

/**
 * Whether the card can answer a request. A one-time or remove request must not: saving through
 * the stored-secret card would write a value to the vault.
 */
export function answerableSecret(item: WireSecretEvent): boolean {
	return item.action !== "remove" && item.oneTime !== true;
}
