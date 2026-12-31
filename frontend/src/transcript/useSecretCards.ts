import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EntryView, WireSecretEvent } from "../wire";

/** How much of a card must be inside the view before it counts as seen. */
const SEEN = 48;

interface SecretCue {
	requestId: string;
	above: boolean;
}

function cardOf(container: HTMLElement, requestId: string): HTMLElement | null {
	return (
		[...container.querySelectorAll<HTMLElement>("[data-secret-request]")].find(
			(card) => card.dataset.secretRequest === requestId,
		) ?? null
	);
}

/** Where to point when no waiting card is in view; null while one is. */
function cueFor(container: HTMLElement, waiting: readonly WireSecretEvent[]): SecretCue | null {
	const view = container.getBoundingClientRect();
	let cue: SecretCue | null = null;
	for (const { requestId } of waiting) {
		const rect = cardOf(container, requestId)?.getBoundingClientRect();
		// Not rendered: it is in history that is not loaded yet, which is above.
		if (rect === undefined) {
			cue ??= { requestId, above: true };
			continue;
		}
		if (rect.bottom >= view.top + SEEN && rect.top <= view.bottom - SEEN) return null;
		cue = { requestId, above: rect.top < view.top };
	}
	return cue;
}

/**
 * The off-screen cue and the jump to a card. A jump to a card in unloaded history loads earlier
 * pages until the card is there.
 */
export function useSecretCards({
	container,
	waiting,
	entries,
	jump,
	focusValue,
	hasEarlier,
	loadingEarlier,
	onLoadEarlier,
	onScrolled,
	onJumped,
}: {
	container: RefObject<HTMLDivElement | null>;
	waiting: readonly WireSecretEvent[];
	/** What the transcript draws: a card can appear when it changes. */
	entries: readonly EntryView[];
	/** A request the person chose elsewhere. */
	jump: string | undefined;
	/** Set with a mouse only: on touch the keyboard would cover most of the card. */
	focusValue: boolean;
	hasEarlier: boolean;
	loadingEarlier: boolean;
	onLoadEarlier: (() => void) | undefined;
	onScrolled: () => void;
	onJumped: (() => void) | undefined;
}) {
	const [cue, setCue] = useState<SecretCue | null>(null);
	const [chosen, setChosen] = useState<string | undefined>(undefined);
	const askedFrom = useRef<string | undefined>(undefined);
	const target = chosen ?? jump;

	const update = (): void => {
		const element = container.current;
		if (element === null) return;
		const next = cueFor(element, waiting);
		setCue((current) =>
			current?.requestId === next?.requestId && current?.above === next?.above
				? current
				: next,
		);
	};
	const updateRef = useRef(update);
	updateRef.current = update;

	useLayoutEffect(update);

	useEffect(() => {
		const element = container.current;
		if (element === null || typeof ResizeObserver === "undefined") return;
		// The composer and a phone keyboard change the view without a render here.
		const observer = new ResizeObserver(() => updateRef.current());
		observer.observe(element);
		return () => observer.disconnect();
	}, [container]);

	useLayoutEffect(() => {
		const element = container.current;
		if (element === null || target === undefined) return;
		if (!waiting.some((request) => request.requestId === target)) return;
		const card = cardOf(element, target);
		if (card === null) {
			// Once per page, so a failed load is not asked for again and again.
			const firstId = entries[0]?.id;
			if (hasEarlier && !loadingEarlier && askedFrom.current !== firstId) {
				askedFrom.current = firstId;
				onLoadEarlier?.();
			}
			return;
		}
		element.scrollTop +=
			card.getBoundingClientRect().top - element.getBoundingClientRect().top - 8;
		if (focusValue) {
			card.querySelector<HTMLElement>('[data-testid="secret-request-value"]')?.focus({
				preventScroll: true,
			});
		}
		askedFrom.current = undefined;
		setChosen(undefined);
		onScrolled();
		onJumped?.();
		updateRef.current();
	}, [
		container,
		target,
		waiting,
		entries,
		focusValue,
		hasEarlier,
		loadingEarlier,
		onLoadEarlier,
		onScrolled,
		onJumped,
	]);

	return { cue, update, jumpTo: setChosen };
}
