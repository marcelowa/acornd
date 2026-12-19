import { expect, test, type Page } from "@playwright/test";
import type { WorkspaceEngineInfo } from "../../src/bridge";
import {
	defaultSlice8Workspaces,
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

const engines: WorkspaceEngineInfo[] = [
	{
		name: "bwrap",
		default: true,
		isolated: true,
		installed: true,
		version: "0.11.0",
		substitutes: true,
		problem: "",
	},
	{
		name: "youki",
		default: false,
		isolated: true,
		installed: true,
		version: "0.5.0",
		substitutes: true,
		problem: "",
	},
	{
		name: "microsandbox",
		default: false,
		isolated: true,
		installed: false,
		version: "",
		substitutes: true,
		problem: "",
	},
	{
		name: "host",
		default: false,
		isolated: false,
		installed: true,
		version: "",
		substitutes: false,
		problem: "not isolated",
	},
];

async function openWorkspaces(
	page: Page,
	options: FakeGatewayOptions = {},
	path = "/?view=workspaces&workspace=acornd",
) {
	await installFakeGateway(page, { kind: "tauri", ...options });
	await openApp(page, path);
	await expect(page.getByTestId("workspaces")).toBeVisible();
}

async function openCompact(
	page: Page,
	options: FakeGatewayOptions = {},
	path = "/?view=workspaces&workspace=acornd",
) {
	await page.setViewportSize({ width: 390, height: 844 });
	await installFakeGateway(page, {
		kind: "tauri",
		layout: "compact",
		host: "mobile",
		...options,
	});
	await openApp(page, path);
	await expect(page.getByTestId("workspaces")).toBeVisible();
}

async function callsWith(page: Page, method: string) {
	return (await fakeGatewayCalls(page)).filter((call) => call.method === method);
}

test("workspace create offers engines with download and refusal notes, sends the picked engine and switches", async ({
	page,
}) => {
	await openWorkspaces(page, { slice8: { engines } });
	await expect(page.getByTestId("create-engine-bwrap")).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("create-engine-microsandbox")).toBeEnabled();
	await expect(page.getByTestId("create-engine-microsandbox")).toHaveText("microVM");
	await expect(page.getByTestId("engine-note-microsandbox")).toContainText(
		"downloads on first start",
	);
	await expect(page.getByTestId("create-engine-host")).toBeDisabled();
	await expect(page.getByTestId("engine-note-host")).toContainText("not isolated");

	await page.getByTestId("create-engine-microsandbox").click();
	await page.getByLabel("New workspace name").fill("Docs Site");
	await page.getByTestId("create-workspace").click();
	await expect(page.locator(".ttl")).toHaveText("Docs Site");
	expect((await callsWith(page, "create_workspace")).at(-1)?.args[0]).toEqual({
		body: { name: "docs-site", title: "Docs Site", engine: "microsandbox" },
	});
	const switched = await page.evaluate(() => ({
		active: window.localStorage.getItem("acornd.ui.workspace"),
		last: window.localStorage.getItem("acornd.ui.workspaceSwitch"),
	}));
	expect(JSON.parse(switched.active ?? "null")).toBe("docs-site");
	expect(JSON.parse(switched.last ?? "null")).toMatchObject({ name: "docs-site" });
});

test("workspace create is hidden when can_make_room is false", async ({ page }) => {
	await openWorkspaces(page, {
		workspaceStates: { acornd: { can: { makeRoom: false } } },
	});
	await expect(page.getByTestId("real-workspace-row")).toHaveCount(3);
	await expect(page.getByTestId("create-workspace")).toHaveCount(0);
	await expect(page.getByTestId("create-engine-bwrap")).toHaveCount(0);
});

test("sandbox settings apply an image with outcome, hide private networks offline and explain effects", async ({
	page,
}) => {
	await openWorkspaces(page);
	await page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }).click();
	await expect(page.getByTestId("workspace-image")).toHaveValue("node:26-alpine");
	await page.getByTestId("workspace-image").fill("alpine:3");
	await page.getByTestId("workspace-image-apply").click();
	await expect
		.poll(async () => (await callsWith(page, "update_workspace")).at(-1)?.args[0])
		.toEqual({ workspace: "acornd", patch: { image: "alpine:3" } });
	await expect(page.getByTestId("workspace-image-outcome")).toHaveText(
		"Applied — takes effect at the next sandbox",
	);
	await expect(page.getByText(/Stopping a sandbox kills/)).toBeVisible();
	await expect(page.getByText(/reaches the network as this machine/)).toBeVisible();
	await expect(page.getByTestId("workspace-toggle-private")).toBeVisible();
	await page.getByTestId("workspace-network-off").click();
	await expect(page.getByTestId("workspace-toggle-private")).toHaveCount(0);
	await expect(page.getByText(/no network at all/)).toBeVisible();
	await page.getByTestId("workspace-network-on").click();
	await expect(page.getByTestId("workspace-toggle-private")).toBeVisible();
});

test("sandbox image refusal is reported on the image field", async ({ page }) => {
	await openWorkspaces(page, {
		slice8: { errors: { updateWorkspace: "update failed: image not found" } },
	});
	await page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }).click();
	await page.getByTestId("workspace-image").fill("missing:latest");
	await page.getByTestId("workspace-image-apply").click();
	await expect(page.getByTestId("workspace-image-outcome")).toContainText(
		"Refused: update failed: image not found",
	);
});

test("sharing shows only the active non-personal room, and a guest reads without controls", async ({
	page,
}) => {
	await openWorkspaces(page);
	const rows = page.getByTestId("real-workspace-row");
	await rows.filter({ hasText: "Personal" }).click();
	await expect(page.getByTestId("workspace-member-row")).toHaveCount(0);
	await expect(page.getByTestId("workspace-invite")).toHaveCount(0);
	await expect(page.getByText(/^Share /)).toHaveCount(0);

	await rows.filter({ hasText: "acornd" }).click();
	await expect(page.getByTestId("workspace-member-row")).toHaveCount(2);
	await expect(page.getByText("Share acornd")).toBeVisible();
	await expect(
		page.getByText(
			"Anyone you add speaks in this room's conversations. They cannot make, rename or delete one.",
		),
	).toBeVisible();
	await expect(page.getByTestId("workspace-invite")).toBeVisible();

	await rows.filter({ hasText: "site" }).click();
	await expect(page.getByTestId("workspace-member-row")).toHaveCount(0);
	await expect(page.getByTestId("workspace-invite")).toHaveCount(0);

	const readOnly = structuredClone(defaultSlice8Workspaces).map((workspace) =>
		workspace.name === "acornd" ? { ...workspace, can_administer: false } : workspace,
	);
	await openWorkspaces(page, { slice8: { workspaces: readOnly } });
	await page.getByTestId("real-workspace-row").filter({ hasText: "acornd" }).click();
	await expect(page.getByText("read-only", { exact: true })).toBeVisible();
	await expect(page.getByText("The room's owner adds and removes guests.")).toBeVisible();
	await expect(page.getByTestId("workspace-invite")).toHaveCount(0);
	await expect(page.getByTestId("workspace-remove-member")).toHaveCount(0);
	await expect(page.getByTestId("workspace-image-apply")).toHaveCount(0);
	await expect(page.getByTestId("workspace-toggle-keep_alive")).toHaveCount(0);
	await expect(page.getByTestId("workspace-save")).toHaveCount(0);
	await expect(page.getByTestId("workspace-support-preview")).toHaveCount(0);
	await expect(page.getByTestId("workspace-image")).toHaveText("node:26-alpine");
});

test("compact workspaces create on an engine, apply an image, hide private networks offline and scope sharing", async ({
	page,
}) => {
	await openCompact(page, { slice8: { engines } });
	await expect(page.getByTestId("create-engine-microsandbox")).toBeVisible();
	await expect(page.getByTestId("engine-note-microsandbox")).toContainText(
		"downloads on first start",
	);
	await page.getByTestId("create-engine-microsandbox").click();
	await page.getByLabel("New workspace name").fill("Docs Site");
	await page.getByTestId("create-workspace").click();
	await expect(page.getByTestId("workspace-detail")).toBeVisible();
	await expect(page.getByTestId("workspace-title")).toHaveValue("Docs Site");
	expect((await callsWith(page, "create_workspace")).at(-1)?.args[0]).toEqual({
		body: { name: "docs-site", title: "Docs Site", engine: "microsandbox" },
	});
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("workspace-row-acornd").click();
	await expect(page.getByTestId("workspace-image")).toHaveValue("node:26-alpine");
	await page.getByTestId("workspace-image").fill("alpine:3");
	await page.getByTestId("workspace-image-apply").click();
	await expect
		.poll(async () => (await callsWith(page, "update_workspace")).at(-1)?.args[0])
		.toEqual({ workspace: "acornd", patch: { image: "alpine:3" } });
	await expect(page.getByTestId("workspace-image-outcome")).toContainText(
		"Applied — takes effect at the next sandbox",
	);
	await expect(page.getByTestId("workspace-switch-private")).toBeVisible();
	await page.getByTestId("workspace-network-off").click();
	await expect(page.getByTestId("workspace-switch-private")).toHaveCount(0);
	await expect(page.getByText(/no network at all/)).toBeVisible();
	await expect(page.getByText(/Stopping a sandbox kills/)).toBeVisible();
	await expect(page.getByText("Share acornd")).toBeVisible();
	await page.getByRole("button", { name: "Back" }).click();
	await page.getByTestId("workspace-row-personal").click();
	await expect(page.getByText("Share Personal")).toHaveCount(0);
	await expect(page.getByTestId("workspace-invite")).toHaveCount(0);
});
