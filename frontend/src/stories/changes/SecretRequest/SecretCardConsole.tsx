import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { App } from "../../../App";
import { SecretCard, type SecretCardRequest } from "./SecretCard";
import "./secretCard.css";

interface Placement {
	transcript: HTMLElement;
	hosts: HTMLElement[];
	cue: HTMLElement;
}

interface Cue {
	index: number;
	count: number;
	above: boolean;
}

/**
 * The real console with the proposed cards. Each card takes the place of the nth `secret` tool
 * block, which is where the agent asked. Product code is untouched, so the card, the cue and the
 * jump are wired here from the outside.
 */
export function SecretCardConsole({
	requests,
	admin = true,
	optionsOpen = false,
}: {
	requests: readonly SecretCardRequest[];
	admin?: boolean | undefined;
	optionsOpen?: boolean | undefined;
}) {
	const [placement, setPlacement] = useState<Placement | null>(null);
	const [cue, setCue] = useState<Cue | null>(null);
	// A list row can be chosen before its transcript is on screen (compact leaves the list).
	const wanted = useRef<number | undefined>(undefined);

	useEffect(() => {
		document.documentElement.classList.add("secret-card-mock");
		let made: Placement | null = null;
		const place = (): void => {
			// The proposed placeholder, until the shipped composer says the same.
			const input = document.querySelector<HTMLTextAreaElement>(
				'[data-testid="composer-input"]',
			);
			if (input !== null && !input.disabled) input.placeholder = "Message";
			// Compact swaps the console for the session list, so the transcript can be replaced.
			if (made?.transcript.isConnected === true) return;
			const transcript = document.querySelector<HTMLElement>('[data-testid="transcript"]');
			const blocks = [
				...(transcript?.querySelectorAll<HTMLElement>('[data-testid="tool-secret"]') ?? []),
			];
			if (transcript === null || blocks.length < requests.length) return;
			const hosts = blocks.slice(0, requests.length).map((block) => {
				const host = document.createElement("div");
				block.style.display = "none";
				block.after(host);
				return host;
			});
			const anchor = document.createElement("div");
			anchor.className = "secret-cue-anchor";
			transcript.after(anchor);
			made?.cue.remove();
			made = { transcript, hosts, cue: anchor };
			setPlacement(made);
		};
		const observer = new MutationObserver(place);
		observer.observe(document.body, { subtree: true, childList: true });
		place();
		return () => {
			observer.disconnect();
			made?.hosts.forEach((host) => host.remove());
			made?.cue.remove();
			document.documentElement.classList.remove("secret-card-mock");
		};
	}, [requests]);

	useEffect(() => {
		if (placement === null) return;
		const { transcript, hosts } = placement;
		const update = (): void => {
			const view = transcript.getBoundingClientRect();
			const waiting = requests.flatMap((request, index) =>
				request.outcome === undefined ? [index] : [],
			);
			const hidden = waiting.filter((index) => {
				const rect = hosts[index]?.getBoundingClientRect();
				return (
					rect !== undefined &&
					(rect.bottom < view.top + 48 || rect.top > view.bottom - 48)
				);
			});
			const index = hidden[hidden.length - 1];
			const rect = index === undefined ? undefined : hosts[index]?.getBoundingClientRect();
			setCue(
				index === undefined || rect === undefined || hidden.length < waiting.length
					? null
					: { index, count: waiting.length, above: rect.top < view.top },
			);
		};
		const jump = (event: Event): void => {
			const row = (event.target as Element).closest?.('[data-testid^="pending-secret-"]');
			const requestId = row?.getAttribute("data-testid")?.replace("pending-secret-", "");
			const index = requests.findIndex((request) => request.requestId === requestId);
			if (index < 0) return;
			// The product reselects the conversation here, which blanks the story's transcript.
			// The mock closes the list itself instead.
			event.stopPropagation();
			if (transcript.isConnected) {
				click('[data-testid="pending-secrets-toggle"]');
				jumpTo(hosts[index]);
				return;
			}
			wanted.current = index;
			click('[data-testid="pending-secret-sheet"] [aria-label="Close"]');
			click('[data-testid="compact-sessions-close"]');
		};
		transcript.scrollTop = transcript.scrollHeight;
		const settle = window.setTimeout(() => {
			if (wanted.current !== undefined) jumpTo(hosts[wanted.current]);
			wanted.current = undefined;
			update();
		}, 300);
		transcript.addEventListener("scroll", update);
		document.addEventListener("click", jump, true);
		return () => {
			window.clearTimeout(settle);
			transcript.removeEventListener("scroll", update);
			document.removeEventListener("click", jump, true);
		};
	}, [placement, requests]);

	return (
		<>
			<App />
			{placement === null
				? null
				: requests.map((request, index) => {
						const host = placement.hosts[index];
						return host === undefined
							? null
							: createPortal(
									<SecretCard
										request={request}
										admin={admin}
										optionsOpen={optionsOpen}
									/>,
									host,
									request.requestId,
								);
					})}
			{placement === null || cue === null
				? null
				: createPortal(
						<button
							type="button"
							className="secret-cue"
							data-testid="secret-cue"
							onClick={() => jumpTo(placement.hosts[cue.index])}
						>
							Needs a secret <b>{cue.count}</b>
							<span aria-hidden="true">{cue.above ? "↑" : "↓"}</span>
						</button>,
						placement.cue,
					)}
		</>
	);
}

function click(selector: string): void {
	document.querySelector<HTMLElement>(selector)?.click();
}

function jumpTo(host: HTMLElement | undefined): void {
	const card = host?.firstElementChild;
	if (!(card instanceof HTMLElement)) return;
	revealCard(card);
	card.querySelector("input")?.focus({ preventScroll: true });
}

/** Scroll only the transcript, so no other container moves with it. */
export function revealCard(card: HTMLElement): void {
	const transcript = card.closest<HTMLElement>('[data-testid="transcript"]');
	if (transcript === null) return;
	transcript.scrollTop +=
		card.getBoundingClientRect().top - transcript.getBoundingClientRect().top - 8;
}
