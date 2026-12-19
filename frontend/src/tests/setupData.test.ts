import { describe, expect, it } from "vitest";
import { setupDone, setupSteps, type SetupInput } from "../settings/setupData";

const fresh: SetupInput = {
	hasProvider: false,
	hasModel: false,
	remoteConfigured: false,
	remoteRestartRequired: false,
	memberCount: 1,
};

describe("the Getting started checklist", () => {
	it("asks a fresh install four things in order", () => {
		const steps = setupSteps(fresh);
		expect(steps.map((step) => step.id)).toEqual(["provider", "models", "remote", "people"]);
		expect(steps.every((step) => !step.done)).toBe(true);
		expect(steps.map((step) => step.pane)).toEqual(["models", "models", "remote", "people"]);
	});

	it("marks only the step an answer belongs to", () => {
		for (const [change, id] of [
			[{ hasProvider: true }, "provider"],
			[{ hasModel: true }, "models"],
			[{ remoteConfigured: true }, "remote"],
			[{ memberCount: 2 }, "people"],
		] as const) {
			const steps = setupSteps({ ...fresh, ...change });
			expect(steps.find((step) => step.id === id)?.done).toBe(true);
			expect(steps.filter((step) => step.done)).toHaveLength(1);
		}
	});

	it("treats a door that needs a restart as not done and names the press", () => {
		const steps = setupSteps({ ...fresh, remoteConfigured: true, remoteRestartRequired: true });
		const remote = steps.find((step) => step.id === "remote");
		expect(remote?.done).toBe(false);
		expect(remote?.action).toBe("Turn it on");
	});

	it("omits the people step until the book has been read", () => {
		const steps = setupSteps({ ...fresh, memberCount: undefined });
		expect(steps.map((step) => step.id)).toEqual(["provider", "models", "remote"]);
	});

	it("is done only when every shown step is answered", () => {
		expect(
			setupDone(
				setupSteps({
					...fresh,
					hasProvider: true,
					hasModel: true,
					remoteConfigured: true,
					memberCount: 2,
				}),
			),
		).toBe(true);
		expect(setupDone(setupSteps({ ...fresh, hasProvider: true }))).toBe(false);
	});
});
