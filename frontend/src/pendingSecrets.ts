import { parseSecretEvent, type WireSecretEvent } from "./wire";

/** A closed request: where its card was and how it ended. It never holds a value. */
export interface AnsweredSecret {
	requestId: string;
	conversationId: string;
	toolCallId: string;
	name: string;
	oneTime?: boolean | undefined;
	/** A one-time value is not saved: it is "active", then "used" or "unused". */
	outcome: "saved" | "cancelled" | "active" | "used" | "unused";
}

const OUTCOMES: readonly unknown[] = ["saved", "cancelled", "active", "used", "unused"];

/** Read `State.answeredSecrets`. */
export function parseAnsweredSecrets(raw: unknown): AnsweredSecret[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((item): item is AnsweredSecret => {
		if (typeof item !== "object" || item === null) return false;
		const record = item as Record<string, unknown>;
		return (
			["requestId", "conversationId", "toolCallId", "name"].every(
				(key) => typeof record[key] === "string",
			) && OUTCOMES.includes(record.outcome)
		);
	});
}

/**
 * Add closed requests to the known ones. Only a live one-time value moves on, from "active" to
 * how it ended; a late "active" never takes that back.
 */
export function mergeAnsweredSecrets(
	current: readonly AnsweredSecret[],
	incoming: readonly AnsweredSecret[],
): AnsweredSecret[] {
	const next = new Map(current.map((item) => [item.requestId, item]));
	for (const item of incoming) {
		const known = next.get(item.requestId);
		if (known === undefined || known.outcome === "active") next.set(item.requestId, item);
	}
	return [...next.values()];
}

/**
 * What an outcome leaves in the transcript, before the next state says so. Only a request with a
 * card and a known tool call leaves anything.
 */
export function answeredFrom(
	request: WireSecretEvent | undefined,
	outcome: "saved" | "cancelled",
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
	const closed = { requestId, conversationId, toolCallId, name };
	if (request.oneTime !== true) return [{ ...closed, outcome }];
	return [
		{
			...closed,
			oneTime: true,
			outcome: outcome === "saved" ? "active" : outcome,
		},
	];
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

/** Whether the card can answer a request. A remove request has no value to type. */
export function answerableSecret(item: WireSecretEvent): boolean {
	return item.action !== "remove";
}
