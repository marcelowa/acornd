export type RestartKind = "worker" | "sandbox" | "worker-sandbox";

/** What a secret change restarts, in the words the card and Settings share. */
export function restartLabel(kind: RestartKind): string {
	if (kind === "worker-sandbox") return "worker and sandbox will restart";
	return kind === "sandbox" ? "sandbox will restart" : "worker will restart";
}
