/** What the composer's ambient row has to announce, or nothing. */
export type AmbientState = "harness-down" | "reconnecting";

export interface AmbientInput {
	/** The first state request has been answered: before that, nothing here is known. */
	ready: boolean;
	workerUp: boolean;
	connection: "live" | "reconnecting";
}

export function ambientState(platform: AmbientInput): AmbientState | undefined {
	if (!platform.ready) return undefined;
	if (!platform.workerUp) return "harness-down";
	return platform.connection === "reconnecting" ? "reconnecting" : undefined;
}
