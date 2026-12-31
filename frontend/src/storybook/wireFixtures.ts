import stateJson from "../../../fixtures/wire/state.json" with { type: "json" };
import framesJson from "../../../fixtures/wire/frames.json" with { type: "json" };
import commandsJson from "../../../fixtures/wire/commands.json" with { type: "json" };
import viewJson from "../../../desktop/testdata/view.json" with { type: "json" };
import type { WireView } from "../wire";

function cloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Canonical gateway shapes written by Go tests, shared by Playwright fakes and Storybook. */
export const wireFixtures = {
	state: cloneJson(recordOf(stateJson)),
	frames: cloneJson(recordOf(framesJson)),
	commands: cloneJson(recordOf(commandsJson)),
	// The view fixture is generated desktop testdata, trusted as a WireView at this boundary.
	view: cloneJson(viewJson) as unknown as WireView,
};

export function cloneFixture<T>(value: T): T {
	return cloneJson(value);
}
