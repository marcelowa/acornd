import { describe, expect, it } from "vitest";
import { runFinishedNotice, runFinishedOutcome } from "../notifications";
import type { EntryView } from "../wire";

const assistant = (error?: string): EntryView => ({
	kind: "assistant",
	id: "1",
	blocks: [],
	...(error === undefined ? {} : { error }),
});

describe("run finished notifications", () => {
	it("maps finished, failed and action-required outcomes from frontend state", () => {
		expect(
			runFinishedOutcome({
				entries: [assistant()],
				hasSecretRequest: false,
			}),
		).toBe("finished");
		expect(
			runFinishedOutcome({
				entries: [assistant("provider/sonnet: the model call failed")],
				hasSecretRequest: false,
			}),
		).toBe("failed");
		expect(
			runFinishedOutcome({
				previousRunsFailed: 1,
				currentRunsFailed: 2,
				entries: [],
				hasSecretRequest: false,
			}),
		).toBe("failed");
		expect(
			runFinishedOutcome({
				entries: [assistant("provider/sonnet: the model call failed")],
				hasSecretRequest: true,
			}),
		).toBe("action-required");
	});

	it("builds the real payload with a whole-second duration", () => {
		expect(
			runFinishedNotice({
				workspace: "acornd",
				conversation: "c1",
				sessionTitle: "Refactor the SSE hub",
				previousRunsFailed: 0,
				currentRunsFailed: 1,
				entries: [],
				hasSecretRequest: false,
				startedAt: 10_000,
				now: 192_400,
			}),
		).toEqual({
			workspace: "acornd",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
			outcome: "failed",
			durationSeconds: 182,
		});
		expect(
			runFinishedNotice({
				workspace: "acornd",
				conversation: "c1",
				sessionTitle: "Refactor the SSE hub",
				entries: [],
				hasSecretRequest: true,
				now: 10_000,
			}),
		).toEqual({
			workspace: "acornd",
			conversation: "c1",
			sessionTitle: "Refactor the SSE hub",
			outcome: "action-required",
		});
	});
});
