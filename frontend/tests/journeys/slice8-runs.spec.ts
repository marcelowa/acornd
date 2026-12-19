import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo, RunRow } from "../../src/bridge";
import { fakeGatewayCalls, installFakeGateway, openApp } from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function at(hour: number, minute: number, second: number): number {
	return Date.UTC(2026, 0, 2, hour, minute, second);
}

const realRuns: RunRow[] = [
	{
		workspace: "acornd",
		conversationId: "conv-1",
		title: "Refactor the SSE hub",
		running: true,
		updatedAt: at(14, 2, 11),
		tokens: 12300,
		cost: 0.42,
		model: "sonnet-4.5",
		thinking: "medium",
	},
	{
		workspace: "site",
		conversationId: "conv-2",
		title: "Budget page: images",
		running: true,
		updatedAt: at(14, 3, 14),
		tokens: 5400,
		cost: 0.19,
		model: "haiku-4.5",
		thinking: undefined,
	},
	{
		workspace: "acornd",
		conversationId: "conv-3",
		title: "Subagent review",
		running: true,
		updatedAt: at(14, 4, 2),
		tokens: 0,
		cost: 0.08,
		model: "sonnet-4.5",
		thinking: "high",
		parent: "conv-1",
	},
];

async function openRuns(page: Page, runs: RunRow[]) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		slice8: { runs },
	});
	await openApp(page, "/?view=runs");
}

async function listRunCalls(page: Page): Promise<number> {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === "list_runs").length;
}

test("shows stored runs with real columns and formatting", async ({ page }) => {
	await openRuns(page, realRuns);
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	await expect(page.locator(".title")).toContainText("Runs — all workspaces");
	await expect(page.getByText("Sandbox wake hang")).toHaveCount(0);
	await expect(page.getByText("last 24h")).toHaveCount(0);
	await expect(page.getByText("today 41 runs · $6.14")).toHaveCount(0);

	await expect(page.locator("table.mtbl thead th")).toHaveText([
		"State",
		"Session",
		"Workspace",
		"Updated",
		"Model",
		"Cost",
		"Tokens",
	]);

	const acorndRow = page.locator("table.mtbl tbody tr", { hasText: "Refactor the SSE hub" });
	await expect(acorndRow).toContainText("running");
	await expect(acorndRow).toContainText("acornd");
	await expect(acorndRow).toContainText("14:02:11");
	await expect(acorndRow).toContainText("sonnet-4.5 · medium");
	await expect(acorndRow).toContainText("$0.42");
	await expect(acorndRow.locator("td").nth(6)).toHaveText("12300");

	const siteRow = page.locator("table.mtbl tbody tr", { hasText: "Budget page: images" });
	await expect(siteRow).toContainText("haiku-4.5");
	await expect(siteRow).toContainText("$0.19");
	await expect(siteRow.locator("td").nth(6)).toHaveText("5400");

	const subagentRow = page.locator("table.mtbl tbody tr", { hasText: "Subagent review" });
	await expect(subagentRow.locator(".tag")).toHaveText("subagent");
	await expect(subagentRow).toContainText("sonnet-4.5 · high");
	await expect(subagentRow).toContainText("$0.08");
	await expect(subagentRow.locator("td").nth(6)).toHaveText("0");

	await expect(page.locator(".toolbar .chip")).toHaveText("updated 14:04:02");
	const status = page.locator(".statusbar");
	await expect(status).toContainText("3 running");
	await expect(status).toContainText("acornd 2 · site 1");
	await expect(status).toContainText("$0.69 shown");
	expect(await listRunCalls(page)).toBeGreaterThan(0);
});

test("filters by workspace chips and search with live counts", async ({ page }) => {
	await openRuns(page, realRuns);
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();

	const filter = page.locator(".seg", { has: page.getByRole("button", { name: "All" }) });
	await expect(filter.getByRole("button", { name: "All" })).toBeVisible();
	await expect(filter.getByRole("button", { name: "acornd 2" })).toBeVisible();
	await expect(filter.getByRole("button", { name: "site 1" })).toBeVisible();

	await filter.getByRole("button", { name: "site 1" }).click();
	await expect(page.getByText("Budget page: images")).toBeVisible();
	await expect(page.getByText("Refactor the SSE hub")).toHaveCount(0);
	await expect(page.locator(".statusbar")).toContainText("1 running");
	await expect(page.locator(".statusbar")).toContainText("$0.19 shown");

	await filter.getByRole("button", { name: "All" }).click();
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	await expect(page.getByText("Subagent review")).toBeVisible();

	const search = page.getByLabel("Filter runs");
	await expect(search).toHaveAttribute("placeholder", "Filter by session, workspace, model…");
	await search.fill("budget");
	await expect(page.getByText("Budget page: images")).toBeVisible();
	await expect(page.getByText("Refactor the SSE hub")).toHaveCount(0);
	await expect(filter.getByRole("button", { name: "acornd 0" })).toBeVisible();
	await expect(filter.getByRole("button", { name: "site 1" })).toBeVisible();

	await search.fill("haiku-4.5");
	await expect(page.getByText("Budget page: images")).toBeVisible();
	await expect(page.getByText("Subagent review")).toHaveCount(0);

	await search.fill("medium");
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	await expect(page.getByText("Budget page: images")).toHaveCount(0);

	await search.fill("conv-3");
	await expect(page.getByText("Subagent review")).toBeVisible();
	await expect(page.getByText("Refactor the SSE hub")).toHaveCount(0);
	await expect(page.locator(".title")).toContainText("Runs — all workspaces");

	await search.fill("zzz");
	await expect(page.locator(".empty-pane")).toHaveText("No runs match");
	await expect(page.locator(".statusbar")).toContainText("0 running");
});

test("refresh calls list_runs and shows the pending state while keeping rows", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		slice8: { runs: realRuns, delayMs: { listRuns: 150 } },
	});
	await openApp(page, "/?view=runs");
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	const before = await listRunCalls(page);
	const refresh = page.getByTestId("runs-refresh");
	await expect(refresh).toHaveText("Refresh");
	await refresh.click();
	await expect(refresh).toHaveText("Refreshing…");
	await expect(refresh).toBeDisabled();
	await expect.poll(() => listRunCalls(page)).toBeGreaterThan(before);
	await expect(refresh).toHaveText("Refresh");
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	await expect(page.getByText("Subagent review")).toBeVisible();
});

test("shows the empty state when the gateway returns no runs", async ({ page }) => {
	await openRuns(page, []);
	await expect(page.locator(".empty-pane")).toHaveText("No runs running");
	await expect(page.locator("table.mtbl tbody tr")).toHaveCount(0);
	await expect(page.locator(".statusbar")).toContainText("0 running");
});

test("shows the gateway error sentence and retries list_runs", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		slice8: {
			runs: realRuns,
			errors: { listRuns: "gateway: runs unavailable" },
		},
	});
	await openApp(page, "/?view=runs");
	const alert = page.getByTestId("runs-error");
	await expect(alert).toBeVisible();
	await expect(alert).toContainText("gateway: runs unavailable");
	await expect(page.getByText("Refactor the SSE hub")).toHaveCount(0);
	const before = await listRunCalls(page);
	await alert.getByTestId("runs-retry").click();
	await expect.poll(() => listRunCalls(page)).toBeGreaterThan(before);
	await expect(page.getByTestId("runs-error")).toContainText("gateway: runs unavailable");
});

test("reloads runs after switching the active gateway", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		gateways: [
			{
				id: "coding",
				name: "coding",
				address: "https://coding.example.ts.net",
				state: "connected",
				email: "marcelo@waisman.dev",
			},
			{
				id: "home",
				name: "home",
				address: "http://192.168.50.86:7777",
				state: "saved",
				email: "marcelo@waisman.dev",
			},
		],
		activeId: "coding",
		slice8: { runs: realRuns },
	});
	await openApp(page, "/?view=runs");
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
	const before = await listRunCalls(page);
	await page.evaluate(async () => {
		const bridge = (
			window as unknown as {
				__ACORND_TEST_BRIDGE__?: {
					gateways?: { switch(id: string): Promise<void> };
				};
			}
		).__ACORND_TEST_BRIDGE__;
		await bridge?.gateways?.switch("home");
	});
	await expect.poll(() => listRunCalls(page)).toBeGreaterThan(before);
	await expect(page.getByText("Refactor the SSE hub")).toBeVisible();
});

test("preview mode keeps the existing preview runs screen", async ({ page }) => {
	await installFakeGateway(page);
	await openApp(page, "/?view=runs");
	await expect(page.getByTestId("runs")).toBeVisible();
	await expect(page.getByText("Sandbox wake hang")).toBeVisible();
	await expect(page.getByText("last 24h")).toBeVisible();
	await expect(page.getByPlaceholder("Filter by session, command…")).toBeVisible();
	const calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "list_runs")).toHaveLength(0);
});
