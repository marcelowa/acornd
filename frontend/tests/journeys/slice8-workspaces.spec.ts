import { expect, test, type Page } from "@playwright/test";
import type { Gateway, WorkspaceSupportPreview } from "../../src/bridge";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeSlice8Config,
} from "./fake-gateway";

async function openWorkspaces(page: Page, slice8: FakeSlice8Config = {}): Promise<void> {
	await installFakeGateway(page, { kind: "tauri", slice8 });
	await openApp(page, "/?view=workspaces&workspace=acornd");
	await expect(page.getByTestId("workspaces")).toBeVisible();
}

async function callArgs(page: Page, method: string): Promise<unknown[]> {
	const calls = await fakeGatewayCalls(page);
	return calls.filter((call) => call.method === method).map((call) => call.args[0]);
}

test("loads real rows, folder and engine choices", async ({ page }) => {
	await openWorkspaces(page);
	const rows = page.getByTestId("real-workspace-row");
	await expect(rows).toHaveCount(3);
	await expect(rows.nth(0)).toContainText("Personal");
	await expect(rows.nth(1)).toContainText("acornd");
	await expect(rows.nth(1)).toContainText("room · ready · 2 members");
	await expect(rows.nth(1)).toContainText("bwrap");
	await expect(rows.filter({ hasText: "infra" })).toHaveCount(0);
	await expect(page.locator(".ttl")).toHaveText("Personal");
	await expect(page.getByTestId("workspace-folder")).toHaveText(
		"/home/marcelo/acornd/workspaces",
	);

	await rows.filter({ hasText: "acornd" }).click();
	const engine = page.getByTestId("workspace-engine");
	await expect(engine).toHaveValue("bwrap");
	const unavailable = engine.locator("option", { hasText: "needs /dev/kvm" });
	await expect(unavailable).toBeDisabled();
	await expect(engine.locator("option", { hasText: "youki" })).toContainText("0.5.0");
});

test("shows loading and retries the listing after a gateway error", async ({ page }) => {
	await installFakeGateway(page, {
		kind: "tauri",
		slice8: { delayMs: { workspaceListing: 400 } },
	});
	await openApp(page, "/?view=workspaces");
	await expect(page.getByText("Loading…")).toBeVisible();
	await expect(page.getByTestId("real-workspace-row")).toHaveCount(3);

	await installFakeGateway(page, {
		kind: "tauri",
		slice8: { errors: { workspaceListing: "gateway is offline" } },
	});
	await openApp(page, "/?view=workspaces");
	await expect(page.getByTestId("workspace-error")).toContainText("gateway is offline");
	await expect(page.getByTestId("workspace-retry")).toBeVisible();
	expect((await callArgs(page, "list_workspaces")).length).toBeGreaterThanOrEqual(1);
	const before = (await callArgs(page, "list_workspaces")).length;
	await page.getByTestId("workspace-retry").click();
	await expect
		.poll(async () => (await callArgs(page, "list_workspaces")).length)
		.toBeGreaterThan(before);
	await expect(page.getByTestId("workspace-error")).toContainText("gateway is offline");
});

test("creates a workspace with slug, clears input and selects it", async ({ page }) => {
	await openWorkspaces(page);
	const rows = page.getByTestId("real-workspace-row");
	const input = page.getByLabel("New workspace name");
	await expect(page.getByTestId("create-workspace")).toBeDisabled();
	await input.fill("Docs Site");
	await page.getByTestId("create-workspace").click();
	await expect(page.locator(".ttl")).toHaveText("Docs Site");
	await expect(rows).toHaveCount(4);
	await expect(rows.filter({ hasText: "Docs Site" })).toHaveClass(/\bon\b/);
	await expect(input).toHaveValue("");
	await expect(page.getByTestId("workspace-title")).toHaveValue("Docs Site");
	expect(await callArgs(page, "create_workspace")).toEqual([
		{ body: { name: "docs-site", title: "Docs Site", engine: "bwrap" } },
	]);
});

test("shows a create conflict sentence and keeps the input", async ({ page }) => {
	await openWorkspaces(page, {
		errors: { createWorkspace: "workspace docs already exists" },
	});
	const input = page.getByLabel("New workspace name");
	await input.fill("docs");
	await page.getByTestId("create-workspace").click();
	await expect(page.getByTestId("workspace-error")).toContainText(
		"workspace docs already exists",
	);
	await expect(input).toHaveValue("docs");
	await expect(page.getByTestId("real-workspace-row")).toHaveCount(3);
	await expect(page.getByTestId("create-workspace")).toBeEnabled();
});

test("edits title, engine, network and sandbox switches from the returned listing", async ({
	page,
}) => {
	await openWorkspaces(page);
	const rows = page.getByTestId("real-workspace-row");
	await rows.filter({ hasText: "acornd" }).click();

	const title = page.getByTestId("workspace-title");
	await title.fill("Acorn Desktop");
	await expect(page.getByTestId("workspace-title-dirty")).toHaveText("unsaved");
	await title.press("Enter");
	await expect(page.locator(".ttl")).toHaveText("Acorn Desktop");
	await expect(page.getByTestId("workspace-title-dirty")).toHaveCount(0);
	await expect(rows.filter({ hasText: "Acorn Desktop" })).toBeVisible();

	await title.fill("Acorn Console");
	await page.getByTestId("workspace-save").click();
	await expect(page.locator(".ttl")).toHaveText("Acorn Console");
	await expect(title).toHaveValue("Acorn Console");

	const engine = page.getByTestId("workspace-engine");
	await engine.selectOption("youki");
	await expect(engine).toHaveValue("youki");

	const keepAlive = page.getByTestId("workspace-toggle-keep_alive");
	await expect(keepAlive).toHaveAttribute("aria-pressed", "false");
	await keepAlive.click();
	await expect(keepAlive).toHaveAttribute("aria-pressed", "true");

	const privateNetworks = page.getByTestId("workspace-toggle-private");
	await expect(privateNetworks).toHaveAttribute("aria-pressed", "true");
	await privateNetworks.click();
	await expect(privateNetworks).toHaveAttribute("aria-pressed", "false");

	const disableDevices = page.getByTestId("workspace-toggle-disable_devices");
	await disableDevices.click();
	await expect(disableDevices).toHaveAttribute("aria-pressed", "true");

	const disableNesting = page.getByTestId("workspace-toggle-disable_vm_nesting");
	await disableNesting.click();
	await expect(disableNesting).toHaveAttribute("aria-pressed", "true");

	const networkOff = page.getByTestId("workspace-network-off");
	await networkOff.click();
	await expect(networkOff).toHaveAttribute("aria-pressed", "true");

	const updates = await callArgs(page, "update_workspace");
	expect(updates).toEqual(
		expect.arrayContaining([
			{ workspace: "acornd", patch: { title: "Acorn Desktop" } },
			{ workspace: "acornd", patch: { title: "Acorn Console" } },
			{ workspace: "acornd", patch: { engine: "youki" } },
			{ workspace: "acornd", patch: { keep_alive: true } },
			{ workspace: "acornd", patch: { private: false } },
			{ workspace: "acornd", patch: { disable_devices: true } },
			{ workspace: "acornd", patch: { disable_vm_nesting: true } },
			{ workspace: "acornd", patch: { network: "off" } },
		]),
	);
});

test("invites and removes members and keeps the owner unremovable", async ({ page }) => {
	await openWorkspaces(page);
	await page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }).click();
	const members = page.getByTestId("workspace-member-row");
	await expect(members).toHaveCount(2);
	const owner = members.filter({ hasText: "marcelo@waisman.dev" });
	await expect(owner).toContainText("owner");
	await expect(owner.getByRole("button", { name: "Remove" })).toHaveCount(0);

	const invite = page.getByTestId("workspace-invite");
	await expect(invite).toHaveAttribute("aria-label", "Invite by email");
	await expect(invite).toHaveAttribute("placeholder", "Invite by email");
	await invite.fill("new@example.com");
	await page.getByTestId("workspace-invite-submit").click();
	await expect(members).toHaveCount(3);
	await expect(members.filter({ hasText: "new@example.com" })).toContainText("guest");
	await expect(invite).toHaveValue("");
	await expect(
		page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }),
	).toContainText("3 members");

	await members
		.filter({ hasText: "sofia@example.com" })
		.getByRole("button", { name: "Remove" })
		.click();
	await expect(members).toHaveCount(2);
	await expect(members.filter({ hasText: "sofia@example.com" })).toHaveCount(0);

	expect(await callArgs(page, "add_workspace_member")).toEqual([
		{ workspace: "acornd", email: "new@example.com" },
	]);
	expect(await callArgs(page, "remove_workspace_member")).toEqual([
		{ workspace: "acornd", email: "sofia@example.com" },
	]);
});

test("previews support files and downloads a bundle path", async ({ page }) => {
	const supportPreview: WorkspaceSupportPreview = {
		workspace: "acornd",
		created: "2026-12-17T14:02:11Z",
		files: [
			{ name: "workspace/state.json", size: 18432 },
			{ name: "workspace/worker.log", size: 210000 },
		],
		redactions: ["secret values", "home paths"],
		warnings: ["worker.log was trimmed"],
	};
	await openWorkspaces(page, {
		supportPreview,
		supportPath: "/tmp/custom-support.tar.gz",
	});
	await page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }).click();
	await page.getByTestId("workspace-support-preview").click();
	const panel = page.getByTestId("workspace-support-panel");
	await expect(panel).toBeVisible();
	await expect(panel).toContainText("acornd");
	await expect(panel).toContainText("2026-12-17T14:02:11Z");
	await expect(panel).toContainText("workspace/state.json");
	await expect(panel).toContainText("18 KB");
	await expect(panel).toContainText("workspace/worker.log");
	await expect(panel).toContainText("210 KB");
	await expect(panel).toContainText("secret values");
	await expect(panel).toContainText("home paths");
	await expect(panel).toContainText("worker.log was trimmed");
	await panel.getByRole("button", { name: "Close" }).click();
	await expect(panel).toHaveCount(0);

	await page.getByTestId("workspace-download-bundle").click();
	await expect(page.getByText("Saved to /tmp/custom-support.tar.gz")).toBeVisible();

	expect(await callArgs(page, "workspace_support_preview")).toEqual([{ workspace: "acornd" }]);
	expect(await callArgs(page, "download_workspace_support")).toEqual([{ workspace: "acornd" }]);
});

test("disables forgetting personal and forgets a room into the next workspace", async ({
	page,
}) => {
	await openWorkspaces(page);
	const rows = page.getByTestId("real-workspace-row");
	await rows.filter({ hasText: "Personal" }).click();
	await expect(page.locator(".ttl")).toHaveText("Personal");
	await expect(page.getByTestId("forget-workspace")).toBeDisabled();

	await rows.filter({ hasText: "acornd" }).click();
	await expect(page.getByTestId("forget-workspace")).toBeEnabled();
	await page.getByTestId("forget-workspace").click();
	await expect(rows).toHaveCount(2);
	await expect(rows.filter({ hasText: "acornd" })).toHaveCount(0);
	await expect(page.locator(".ttl")).toHaveText("site");
	expect(await callArgs(page, "remove_workspace")).toEqual([{ workspace: "acornd" }]);
});

test("shows gateway action errors and keeps the old values and UI usable", async ({ page }) => {
	await openWorkspaces(page, {
		errors: {
			updateWorkspace: "update failed: sandbox busy",
			addWorkspaceMember: "new@example.com is not in People",
			removeWorkspace: "room is still running",
		},
	});
	const rows = page.getByTestId("real-workspace-row");
	await rows.filter({ hasText: "acornd" }).click();

	const keepAlive = page.getByTestId("workspace-toggle-keep_alive");
	await keepAlive.click();
	await expect(page.getByTestId("workspace-error")).toContainText("update failed: sandbox busy");
	await expect(keepAlive).toHaveAttribute("aria-pressed", "false");

	const title = page.getByTestId("workspace-title");
	await title.fill("Broken title");
	await title.press("Enter");
	await expect(page.getByTestId("workspace-error")).toContainText("update failed: sandbox busy");
	await expect(title).toHaveValue("acornd");

	await rows.filter({ hasText: "site" }).click();
	await expect(page.locator(".ttl")).toHaveText("site");
	await rows.filter({ hasText: "acornd" }).click();
	await expect(page.locator(".ttl")).toHaveText("acornd");

	const invite = page.getByTestId("workspace-invite");
	await invite.fill("new@example.com");
	await page.getByTestId("workspace-invite-submit").click();
	await expect(page.getByTestId("workspace-invite-error")).toContainText(
		"new@example.com is not in People",
	);
	await expect(page.getByTestId("workspace-member-row")).toHaveCount(2);
	await expect(invite).toHaveValue("");

	await page.getByTestId("forget-workspace").click();
	await expect(page.getByTestId("workspace-error")).toContainText("room is still running");
	await expect(rows).toHaveCount(3);
	await expect(rows.filter({ hasText: "acornd" })).toBeVisible();
});

test("reloads when the active gateway changes", async ({ page }) => {
	const gateways: Gateway[] = [
		{
			id: "coding",
			name: "coding",
			address: "https://coding.example.ts.net",
			state: "connected",
		},
		{
			id: "home",
			name: "home",
			address: "http://home.example.ts.net:7777",
			state: "saved",
		},
	];
	await installFakeGateway(page, {
		kind: "tauri",
		gateways,
		activeId: "coding",
		slice8: {},
	});
	await openApp(page, "/?view=workspaces");
	await expect(page.getByTestId("real-workspace-row")).toHaveCount(3);
	const before = (await callArgs(page, "list_workspaces")).length;
	await page.evaluate(() => {
		const bridge = (
			window as unknown as {
				__ACORND_TEST_BRIDGE__?: { gateways: { switch(id: string): Promise<void> } };
			}
		).__ACORND_TEST_BRIDGE__;
		void bridge?.gateways.switch("home");
	});
	await expect
		.poll(async () => (await callArgs(page, "list_workspaces")).length)
		.toBeGreaterThan(before);
});
