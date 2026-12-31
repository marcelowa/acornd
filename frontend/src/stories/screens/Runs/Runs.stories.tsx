import type { Meta, StoryObj } from "@storybook/react-vite";
import { App } from "../../../App";
import type { RunRow } from "../../../bridge";
import {
	defaultGateways,
	defaultSlice8Runs,
	type FakeGatewayOptions,
	type FakeMethodOverride,
} from "../../../storybook/fakeGateway";
import { waitForTestId } from "../../../storybook/play";

function cloneRuns(): RunRow[] {
	return defaultSlice8Runs.map((run) => ({ ...run }));
}

interface RunsFixtureOptions {
	runs?: RunRow[];
	error?: string;
	listRuns?: FakeMethodOverride;
}

function runsFixture(options: RunsFixtureOptions = {}): FakeGatewayOptions {
	const runs = options.runs ?? cloneRuns();
	const overrides = options.listRuns === undefined ? undefined : { listRuns: options.listRuns };
	return {
		gateways: defaultGateways.map((gateway) => ({ ...gateway })),
		activeId: defaultGateways[0]?.id ?? "coding",
		session: { setup: false, signedIn: true, email: "marcelo@waisman.dev" },
		slice8: {
			runs,
			...(options.error === undefined ? {} : { errors: { listRuns: options.error } }),
		},
		...(overrides === undefined ? {} : { overrides }),
	};
}

function runsParameters(fixture: FakeGatewayOptions) {
	return {
		storybook: {
			fixture,
			route: "/runs",
			query: { view: "runs" },
		},
	};
}

interface FakeGatewayControl {
	releaseGate(name: string): boolean;
}

function releaseGate(name: string): boolean {
	const control = (window as unknown as { __ACORND_TEST_GATEWAY__?: FakeGatewayControl })
		.__ACORND_TEST_GATEWAY__;
	return control?.releaseGate(name) ?? false;
}

function bodyText(): string {
	return (document.body.textContent ?? "").replace(/\s+/g, " ");
}

function findButton(label: string): HTMLButtonElement | null {
	for (const button of document.querySelectorAll("button")) {
		const text = (button.textContent ?? "").replace(/\s+/g, " ").trim();
		if (text === label) return button;
	}
	return null;
}

function waitForCondition(predicate: () => boolean, message: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = (): void => {
			if (predicate()) {
				resolve();
				return;
			}
			if (Date.now() - started > 5000) {
				reject(new Error(message));
				return;
			}
			window.setTimeout(tick, 10);
		};
		tick();
	});
}

async function fillRunsFilter(value: string): Promise<void> {
	const input = document.querySelector<HTMLInputElement>('input[aria-label="Filter runs"]');
	if (input === null) throw new Error("Filter runs input did not appear");
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (setter === undefined) throw new Error("HTMLInputElement value setter is unavailable");
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function playRefreshRetainsRows(): Promise<void> {
	const runs = await waitForTestId("runs");
	await waitForCondition(
		() => (runs.textContent ?? "").includes("Loading runs…"),
		"Loading runs… did not appear",
	);
	await waitForCondition(
		() => releaseGate("runs-refresh-hold"),
		"the initial listRuns call did not wait on the refresh gate",
	);
	await waitForCondition(
		() => (runs.textContent ?? "").includes("Refactor the SSE hub"),
		"runs rows did not load after the first request",
	);
	const refresh = await waitForTestId("runs-refresh");
	refresh.click();
	await waitForCondition(
		() =>
			(refresh.textContent ?? "").includes("Refreshing…") &&
			refresh instanceof HTMLButtonElement &&
			refresh.disabled,
		"the refreshing state did not appear with rows retained",
	);
}

async function playSearchNoMatch(): Promise<void> {
	await waitForCondition(
		() => bodyText().includes("Refactor the SSE hub"),
		"runs rows did not load before searching",
	);
	await fillRunsFilter("zzz");
	await waitForCondition(
		() => bodyText().includes("No runs match"),
		"No runs match did not appear",
	);
}

async function playWorkspaceFilter(): Promise<void> {
	await waitForCondition(
		() => bodyText().includes("Refactor the SSE hub"),
		"runs rows did not load before filtering",
	);
	await waitForCondition(
		() => findButton("site 2") !== null,
		"site workspace chip did not appear",
	);
	const chip = findButton("site 2");
	if (chip === null) throw new Error("site workspace chip disappeared");
	chip.click();
	await waitForCondition(() => {
		const selected = findButton("site 2");
		return (
			selected?.classList.contains("on") === true &&
			!bodyText().includes("Refactor the SSE hub")
		);
	}, "workspace filter did not select site");
}

const meta = {
	title: "Screens/Runs",
	component: App,
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
	},
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
	name: "Runs: Loading — Loading runs…",
	parameters: runsParameters(runsFixture({ listRuns: { gate: "runs-loading-hold" } })),
};

export const ErrorRetry: Story = {
	name: "Runs: Error — gateway: runs unavailable, Retry",
	parameters: runsParameters(runsFixture({ error: "gateway: runs unavailable" })),
};

export const Refreshing: Story = {
	name: "Runs: Refreshing — rows retained, Refreshing…",
	parameters: runsParameters(runsFixture({ listRuns: { gate: "runs-refresh-hold" } })),
	play: playRefreshRetainsRows,
};

export const Empty: Story = {
	name: "Runs: Empty — No runs running",
	parameters: runsParameters(runsFixture({ runs: [] })),
};

export const SearchNoMatch: Story = {
	name: "Runs: Search no match — No runs match",
	parameters: runsParameters(runsFixture()),
	play: playSearchNoMatch,
};

export const WorkspaceFilter: Story = {
	name: "Runs: Workspace filter — site 2 selected, acornd hidden",
	parameters: runsParameters(runsFixture()),
	play: playWorkspaceFilter,
};

export const RunningRows: Story = {
	name: "Runs: Running and not-running rows — status counts, cost and workspace chips",
	parameters: runsParameters(
		runsFixture({
			runs: cloneRuns().map((run) =>
				run.conversationId === "2" ? { ...run, running: false } : run,
			),
		}),
	),
};

export const SubagentTag: Story = {
	name: "Runs: Subagent tag — subagent badge in session row",
	parameters: runsParameters(
		runsFixture({
			runs: cloneRuns().map((run) =>
				run.conversationId === "2" ? { ...run, parent: "3" } : run,
			),
		}),
	),
};

export const UpdateClockFallback: Story = {
	name: "Runs: Update clock fallback — clock shows —",
	parameters: runsParameters(
		runsFixture({
			runs: cloneRuns().map((run) => ({ ...run, updatedAt: 0 })),
		}),
	),
};
