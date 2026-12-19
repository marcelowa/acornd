import { describe, expect, it } from "vitest";
import { ambientState } from "../ambient";

const platform = (
	over: Partial<{ ready: boolean; workerUp: boolean; connection: "live" | "reconnecting" }> = {},
) => ({ ready: true, workerUp: true, connection: "live" as const, ...over });

describe("what the composer announces", () => {
	it("nothing before the page has heard back, even though workerUp is false", () => {
		expect(ambientState(platform({ ready: false, workerUp: false }))).toBeUndefined();
	});

	it("nothing while everything is well", () => {
		expect(ambientState(platform())).toBeUndefined();
	});

	it("the harness, once the state says so", () => {
		expect(ambientState(platform({ workerUp: false }))).toBe("harness-down");
	});

	it("a dropped stream, while the state still has a live harness", () => {
		expect(ambientState(platform({ connection: "reconnecting" }))).toBe("reconnecting");
	});

	it("a dead harness outranks a dropped stream: it is the cause, not the symptom", () => {
		expect(ambientState(platform({ workerUp: false, connection: "reconnecting" }))).toBe(
			"harness-down",
		);
	});
});
