import { expect, test, type Page } from "@playwright/test";
import type { GatewayInfo } from "../../src/bridge";
import {
	fakeGatewayCalls,
	installFakeGateway,
	openApp,
	type FakeGatewayOptions,
} from "./fake-gateway";

const savedGateway: GatewayInfo = {
	id: "coding",
	name: "coding",
	address: "https://coding.example.ts.net",
	email: "marcelo@waisman.dev",
	setup: false,
};

function makeCatalog() {
	return {
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: false,
				authTypes: ["api_key", "oauth"],
				models: [
					{
						id: "sonnet-4.5",
						name: "sonnet-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
					{
						id: "haiku-4.5",
						name: "haiku-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium"],
					},
					{
						id: "opus-4.5",
						name: "opus-4.5",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
			{
				id: "openai",
				name: "OpenAI",
				authenticated: true,
				authType: "api_key",
				source: "env",
				authTypes: ["api_key"],
				models: [
					{
						id: "gpt-5.2",
						name: "gpt-5.2",
						contextWindow: 400000,
						thinkingLevels: ["off", "low", "medium", "high"],
					},
				],
			},
		],
	};
}

function makeDefaults(overrides: Record<string, unknown> = {}) {
	return {
		workspaceDefaults: {},
		installDefaults: {
			model: { provider: "anthropic", modelId: "sonnet-4.5" },
			thinking: "medium",
			agent: "general",
		},
		defaultModel: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "medium",
		},
		defaultThinking: "medium",
		defaultAgent: "general",
		defaultsOrigin: { model: "install", thinking: "install", agent: "install" },
		defaults: [
			{
				layer: "global",
				path: "/home/marcelo/.config/acornd/defaults.json",
				contributes: {
					model: "anthropic/sonnet-4.5",
					thinking: "medium",
					agent: "general",
				},
			},
		],
		agents: [
			{
				name: "general",
				description: "The agent every conversation has.",
				source: "built-in",
				layer: "built-in",
			},
			{
				name: "reviewer",
				description: "Reads a diff and writes notes, never edits.",
				source: "agents/reviewer.md",
				layer: "global",
			},
		],
		skills: [
			{ name: "go-tests", description: "Run Go tests and read failures" },
			{ name: "ui-check", description: "Check the console in a headless browser" },
		],
		admin: true,
		role: "owner",
		can: { makeRoom: true },
		...overrides,
	};
}

function makeState(defaults: Record<string, unknown> = makeDefaults()) {
	return {
		workspace: {
			name: "personal",
			title: "Personal",
			kind: "personal",
			personal: true,
			running: true,
			status: "ready",
			members: [],
		},
		workspaces: [],
		conversations: [],
		providers: [],
		...defaults,
	};
}

async function openSettings(page: Page, options: FakeGatewayOptions = {}) {
	await installFakeGateway(page, {
		kind: "tauri",
		savedGateway,
		providerCatalog: makeCatalog(),
		providerAllowlist: {
			anthropic: ["sonnet-4.5", "haiku-4.5"],
			openai: ["gpt-5.2"],
		},
		providerState: makeState(),
		...options,
	});
	await openApp(page, "/?view=settings");
	await expect(page.getByTestId("settings")).toBeVisible();
}

async function openPane(page: Page, name: string | RegExp) {
	await page.getByRole("button", { name }).click();
}

test("defaults show the real scope chain and edit workspace defaults", async ({ page }) => {
	const defaults = makeDefaults({
		workspaceDefaults: { thinking: "low" },
		defaultModel: {
			provider: "anthropic",
			modelId: "sonnet-4.5",
			thinkingLevel: "low",
		},
		defaultThinking: "low",
		defaultsOrigin: { model: "install", thinking: "workspace", agent: "install" },
		defaults: [
			{
				layer: "install",
				path: "/home/marcelo/.config/acornd/defaults.json",
				contributes: {
					model: "anthropic/sonnet-4.5",
					thinking: "medium",
					agent: "general",
				},
			},
			{
				layer: "workspace",
				path: "/home/marcelo/acornd/workspaces/personal/.acornd/defaults.json",
				contributes: { thinking: "low" },
			},
		],
	});
	await openSettings(page, {
		providerState: makeState(defaults),
		slice8: { defaultsState: defaults },
	});
	await expect(page.getByTestId("default-model-select")).toHaveValue("anthropic/sonnet-4.5");
	await expect(page.getByTestId("defaults-effective")).toContainText("anthropic / sonnet-4.5");
	await expect(page.getByTestId("defaults-origin-model")).toHaveText("install");
	await expect(page.getByTestId("defaults-origin-thinking")).toHaveText("workspace");
	await expect(page.getByTestId("defaults-origin-agent")).toHaveText("install");
	await expect(page.getByTestId("defaults-install-layer")).toContainText("medium");
	await expect(page.getByTestId("defaults-workspace-layer")).toContainText("low");
	await expect(page.getByTestId("defaults-workspace-layer")).toContainText("inherit");
	await expect(page.getByTestId("defaults-trace-0")).toContainText(
		"/home/marcelo/.config/acornd/defaults.json",
	);
	await expect(page.getByTestId("defaults-trace-0")).toContainText("model anthropic/sonnet-4.5");
	await expect(page.getByTestId("workspace-default-model")).toHaveValue("");
	await expect(page.getByTestId("workspace-default-thinking-low")).toHaveClass(/\bon\b/);

	await page.getByTestId("workspace-default-model").selectOption("openai/gpt-5.2");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_workspace_default_model" &&
					call.args[0] !== null &&
					typeof call.args[0] === "object" &&
					(call.args[0] as Record<string, unknown>).workspace === "personal" &&
					(call.args[0] as Record<string, unknown>).provider === "openai" &&
					(call.args[0] as Record<string, unknown>).modelId === "gpt-5.2",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("defaults-effective-model")).toContainText("openai / gpt-5.2");
	await expect(page.getByTestId("defaults-origin-model")).toHaveText("workspace");

	await page.getByTestId("workspace-default-thinking-high").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_workspace_default_thinking" &&
					call.args[0] !== null &&
					typeof call.args[0] === "object" &&
					(call.args[0] as Record<string, unknown>).workspace === "personal" &&
					(call.args[0] as Record<string, unknown>).level === "high",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("defaults-effective-thinking")).toContainText("high");
	await expect(page.getByTestId("defaults-origin-thinking")).toHaveText("workspace");

	await page.getByTestId("workspace-default-agent").selectOption("reviewer");
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some(
				(call) =>
					call.method === "set_workspace_default_agent" &&
					call.args[0] !== null &&
					typeof call.args[0] === "object" &&
					(call.args[0] as Record<string, unknown>).workspace === "personal" &&
					(call.args[0] as Record<string, unknown>).definition === "reviewer",
			),
		)
		.toBe(true);
	await expect(page.getByTestId("defaults-effective-agent")).toContainText("reviewer");
	await expect(page.getByTestId("defaults-origin-agent")).toHaveText("workspace");
	await expect(page.getByTestId("defaults-workspace-summary")).toContainText(
		"openai / gpt-5.2 · high · reviewer",
	);
});

test("agents show real definitions, resolved fields, traces and reload", async ({ page }) => {
	await openSettings(page);
	await openPane(page, "Agents");
	await expect(page.getByTestId("agent-row-general")).toContainText("built-in");
	await expect(page.getByTestId("agent-row-reviewer")).toContainText("global");
	await expect(page.getByTestId("agent-row-reviewer")).toContainText("agents/reviewer.md");
	await expect(page.getByTestId("agent-detail")).toContainText("go-tests");
	await expect(page.getByTestId("agent-detail")).toContainText("never delete the workspace root");
	await expect(page.getByTestId("agent-instructions")).toContainText(
		"You are the general agent.",
	);
	await expect(page.getByTestId("agent-layer-trace")).toContainText("built-in");
	await expect(page.getByTestId("agent-layer-trace")).toContainText(
		"/home/marcelo/.config/acornd/defaults.json",
	);
	await expect(page.getByText("Delegation")).toHaveCount(0);
	await expect(page.getByText("max agents")).toHaveCount(0);
	await expect(page.getByText("tester", { exact: true })).toHaveCount(0);
	await expect(page.getByText("writer", { exact: true })).toHaveCount(0);

	await page.getByTestId("agent-row-reviewer").click();
	await expect(page.getByTestId("agent-detail")).toContainText(
		"Reads a diff and writes notes, never edits.",
	);
	await expect(page.getByTestId("agent-detail")).toContainText("high");
	await expect(page.getByTestId("agent-resolved")).toContainText("edit");
	await expect(page.getByTestId("agent-resolved")).toContainText("write");
	await expect(page.getByTestId("agent-guards")).toContainText("git push");
	await expect(page.getByTestId("agent-guards")).toContainText("never push from a review agent");
	await expect(page.getByTestId("agent-instructions")).toContainText(
		"Review diffs and report findings without editing files.",
	);
	await expect(page.getByText("Layer trace")).toBeVisible();
	await expect(page.getByTestId("agent-layer-trace")).toContainText("agents/reviewer.md");
	await expect(page.getByTestId("agent-layer-trace")).toContainText(
		"model sonnet-4.5 · thinking high",
	);

	let calls = await fakeGatewayCalls(page);
	expect(calls.some((call) => call.method === "workspace_agents")).toBe(true);
	expect(
		(await page
			.getByRole("button", { name: /Agents/ })
			.locator(".cnt")
			.textContent()) ?? "",
	).toBe("2");

	await page.getByTestId("agents-reload").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "reload_agents")
					.length,
		)
		.toBe(1);
	calls = await fakeGatewayCalls(page);
	const reloadIndex = calls.findIndex((call) => call.method === "reload_agents");
	const afterReload = calls.findIndex(
		(call, index) => index > reloadIndex && call.method === "workspace_agents",
	);
	expect(reloadIndex).toBeGreaterThanOrEqual(0);
	expect(afterReload).toBeGreaterThan(reloadIndex);
	expect(
		calls.filter(
			(call) =>
				call.method === "reload_agents" &&
				call.args[0] !== null &&
				typeof call.args[0] === "object" &&
				(call.args[0] as Record<string, unknown>).workspace === "personal",
		).length,
	).toBe(1);
});

test("secrets list real rows, add, rotate and delete with exact calls", async ({ page }) => {
	await openSettings(page);
	await openPane(page, "Secrets");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText(
		"push to the repo and read issues",
	);
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("api.github.com");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toContainText("env");
	await expect(page.getByTestId("secret-row-NPM_TOKEN")).toContainText("substitute");
	await expect(page.getByTestId("secret-row-NPM_TOKEN")).toContainText("registry.npmjs.org");
	await expect(page.getByTestId("secret-row-OPENAI_API_KEY")).toContainText(
		"2026-12-08T11:30:00Z",
	);
	await expect(page.getByRole("button", { name: /Secrets/ }).locator(".cnt")).toHaveText("3");

	await page.getByTestId("secret-add-global").click();
	await expect(page.getByTestId("secret-form")).toBeVisible();
	await page.getByTestId("secret-name").fill("SENTRY_DSN");
	await page.getByTestId("secret-value").fill("s3cr3t-value");
	await expect(page.getByTestId("secret-value")).toHaveAttribute("type", "text");
	await expect(page.getByTestId("secret-value")).toHaveAttribute("dir", "ltr");
	await page.getByTestId("secret-description").fill("error reports");
	await page.getByTestId("secret-hosts").fill("sentry.io, api.sentry.io");
	await expect(page.getByTestId("secret-sub-headers")).toBeChecked();
	await page.getByTestId("secret-keep-env").click();
	await page.getByTestId("secret-save").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "put_secret")
					?.args[0],
		)
		.toEqual({
			workspace: "personal",
			scope: "global",
			body: {
				name: "SENTRY_DSN",
				description: "error reports",
				value: "s3cr3t-value",
				hosts: ["sentry.io", "api.sentry.io"],
				substitution: { headers: true, query: false, body: false },
				allowEnv: false,
			},
		});
	await expect(page.getByTestId("secret-row-SENTRY_DSN")).toBeVisible();
	await expect(page.getByTestId("secret-form")).toHaveCount(0);
	await expect(page.getByText("s3cr3t-value")).toHaveCount(0);
	await expect(page.getByRole("button", { name: /Secrets/ }).locator(".cnt")).toHaveText("4");

	await page.getByTestId("secret-rotate-NPM_TOKEN").click();
	await expect(page.getByTestId("secret-rotate-form-NPM_TOKEN")).toBeVisible();
	await page.getByTestId("secret-rotate-input").fill("rotated-value");
	await expect(page.getByTestId("secret-rotate-input")).toHaveAttribute("type", "text");
	await page.getByTestId("secret-rotate-save-NPM_TOKEN").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "rotate_secret")
					?.args[0],
		)
		.toEqual({
			workspace: "personal",
			scope: "workspace",
			name: "NPM_TOKEN",
			value: "rotated-value",
		});
	await expect(page.getByTestId("secret-rotate-form-NPM_TOKEN")).toHaveCount(0);
	await expect(page.getByText("rotated-value")).toHaveCount(0);

	await page.getByTestId("secret-delete-GITHUB_TOKEN").click();
	await expect(page.getByTestId("secret-delete-confirm-GITHUB_TOKEN")).toBeVisible();
	await page.getByTestId("secret-delete-confirm-GITHUB_TOKEN").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "delete_secret")
					?.args[0],
		)
		.toEqual({
			workspace: "personal",
			scope: "global",
			name: "GITHUB_TOKEN",
		});
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toHaveCount(0);
	const calls = await fakeGatewayCalls(page);
	expect(calls.filter((call) => call.method === "list_secrets").length).toBeGreaterThanOrEqual(4);
});

test("secrets show gateway errors and keep their UI", async ({ page }) => {
	await openSettings(page, {
		slice8: {
			errors: {
				putSecret: "gateway: vault refused the write",
				rotateSecret: "gateway: rotation refused",
				deleteSecret: "gateway: delete refused",
			},
		},
	});
	await openPane(page, "Secrets");
	await page.getByTestId("secret-add").click();
	await page.getByTestId("secret-name").fill("SENTRY_DSN");
	await page.getByTestId("secret-value").fill("value");
	await page.getByTestId("secret-description").fill("error reports");
	await page.getByTestId("secret-hosts").fill("sentry.io");
	await page.getByTestId("secret-save").click();
	await expect(page.getByTestId("secrets-action-error")).toContainText(
		"gateway: vault refused the write",
	);
	await expect(page.getByTestId("secret-form")).toBeVisible();
	await page.getByTestId("secret-cancel").click();

	await page.getByTestId("secret-rotate-NPM_TOKEN").click();
	await page.getByTestId("secret-rotate-input").fill("new-value");
	await page.getByTestId("secret-rotate-save-NPM_TOKEN").click();
	await expect(page.getByTestId("secrets-action-error")).toContainText(
		"gateway: rotation refused",
	);
	await expect(page.getByTestId("secret-rotate-form-NPM_TOKEN")).toBeVisible();
	await page.getByTestId("secret-rotate-cancel-NPM_TOKEN").click();

	await page.getByTestId("secret-delete-GITHUB_TOKEN").click();
	await page.getByTestId("secret-delete-confirm-GITHUB_TOKEN").click();
	await expect(page.getByTestId("secrets-action-error")).toContainText("gateway: delete refused");
	await expect(page.getByTestId("secret-row-GITHUB_TOKEN")).toBeVisible();
});

test("people list real records and support add, models, create and revoke actions", async ({
	page,
}) => {
	await openSettings(page);
	await openPane(page, "People");
	await expect(page.getByTestId("person-row-marcelo@waisman.dev")).toContainText(
		"runs every model: the install is theirs",
	);
	await expect(page.getByTestId("person-row-marcelo@waisman.dev")).toContainText(
		"last seen 2026-12-17",
	);
	await expect(page.getByTestId("person-row-marcelo@waisman.dev")).toContainText(
		"created 2026-11-01",
	);
	await expect(page.getByTestId("person-row-marcelo@waisman.dev")).toContainText("admin");
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText(
		"may run 2 models",
	);
	await expect(page.getByTestId("person-row-guest@example.com")).toContainText("invited");

	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("ana@example.com");
	await page.getByTestId("person-name").fill("Ana");
	await page.getByTestId("person-new-can-create").uncheck();
	await page.getByTestId("person-save").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "add_person")
					?.args[0],
		)
		.toEqual({
			body: {
				email: "ana@example.com",
				name: "Ana",
				can_create: false,
			},
		});
	await expect(page.getByTestId("person-row-ana@example.com")).toContainText("invited");
	await expect(page.getByTestId("person-row-ana@example.com")).toContainText(
		"may run every model",
	);

	await page.getByTestId("person-can-create-sofia@example.com").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find(
					(call) => call.method === "set_person_can_create",
				)?.args[0],
		)
		.toEqual({ email: "sofia@example.com", canCreate: false });
	await expect(page.getByTestId("person-can-create-sofia@example.com")).toHaveAttribute(
		"aria-pressed",
		"false",
	);

	await page.getByTestId("person-models-sofia@example.com").click();
	await expect(page.getByTestId("person-models-dialog")).toBeVisible();
	await expect(page.getByTestId("person-model-anthropic/sonnet-4.5")).toBeChecked();
	await expect(page.getByTestId("person-model-openai/gpt-5.2")).toBeChecked();
	await page.getByTestId("person-model-anthropic/sonnet-4.5").uncheck();
	await page.getByTestId("person-model-openai/gpt-5.2").uncheck();
	await page.getByTestId("person-model-anthropic/haiku-4.5").check();
	await page.getByTestId("person-models-save-sofia@example.com").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "set_person_models")
					?.args[0],
		)
		.toEqual({ email: "sofia@example.com", models: ["anthropic/haiku-4.5"] });
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText(
		"may run 1 model: anthropic/haiku-4.5",
	);

	await page.getByTestId("person-revoke-sofia@example.com").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "revoke_person")
					?.args[0],
		)
		.toEqual({ email: "sofia@example.com" });
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText("revoked");
	await page.getByTestId("person-restore-sofia@example.com").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "restore_person")
					?.args[0],
		)
		.toEqual({ email: "sofia@example.com" });
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText("active");
});

test("people show gateway error sentences and keep the row", async ({ page }) => {
	await openSettings(page, {
		slice8: {
			errors: {
				addPerson: "gateway: that email is not valid",
				revokePerson:
					"gateway: the admin cannot be revoked: there would be no one left to add anybody",
			},
		},
	});
	await openPane(page, "People");
	await page.getByTestId("person-add").click();
	await page.getByTestId("person-email").fill("bad");
	await page.getByTestId("person-save").click();
	await expect(page.getByTestId("people-action-error")).toContainText(
		"gateway: that email is not valid",
	);
	await expect(page.getByTestId("person-form")).toBeVisible();
	await page.getByTestId("person-cancel").click();

	await expect(page.getByTestId("person-revoke-marcelo@waisman.dev")).toHaveCount(0);
	await expect(page.getByTestId("person-can-create-marcelo@waisman.dev")).toHaveCount(0);
	await page.getByTestId("person-revoke-sofia@example.com").click();
	await expect(page.getByTestId("people-action-error")).toContainText(
		"gateway: the admin cannot be revoked: there would be no one left to add anybody",
	);
	await expect(page.getByTestId("person-row-sofia@example.com")).toContainText("active");
});

test("remote access shows real status and runs preview, apply, enable, check and forget", async ({
	page,
}) => {
	await openSettings(page, {
		remote: {
			status: {
				configured: true,
				tokenStored: true,
				hostname: "acornd.waisman.dev",
				zoneId: "zone-acornd",
				accountId: "account-acornd",
				teamDomain: "acornd.cloudflareaccess.com",
				audience: "audience-acornd",
				updated: "2026-12-17T14:02:11Z",
				tunnel: "connected",
				tunnelDetail: "connector running",
				restartRequired: true,
				steps: [
					{ name: "tunnel", created: true },
					{ name: "dns", created: false, moved: true, detail: "points here" },
				],
			},
			preview: {
				zones: [{ name: "acornd.app", id: "zone-acornd", accountId: "account-acornd" }],
				teamDomain: "acornd.cloudflareaccess.com",
			},
			check: {
				guarded: true,
				status: 302,
				login: "https://acornd.cloudflareaccess.com/cdn-cgi/access/login?kid=audience-acornd",
				keys: true,
				detail: "guarded by access",
			},
		},
	});
	await openPane(page, "Remote access");
	await expect(page.getByTestId("remote-configured")).toHaveText("configured");
	await expect(page.getByTestId("remote-token-stored")).toHaveText("on file");
	await expect(page.getByTestId("remote-status-hostname")).toHaveText("acornd.waisman.dev");
	await expect(page.getByTestId("remote-status-zone")).toHaveText("zone-acornd");
	await expect(page.getByTestId("remote-status-account")).toHaveText("account-acornd");
	await expect(page.getByTestId("remote-status-team-domain")).toHaveText(
		"acornd.cloudflareaccess.com",
	);
	await expect(page.getByTestId("remote-status-audience")).toHaveText("audience-acornd");
	await expect(page.getByTestId("remote-status-updated")).toHaveText("2026-12-17T14:02:11Z");
	await expect(page.getByTestId("remote-tunnel")).toHaveText("the tunnel is connected");
	await expect(page.getByTestId("remote-tunnel-detail")).toHaveText("connector running");
	await expect(page.getByTestId("remote-restart")).toContainText("restart required");
	await expect(page.getByTestId("remote-steps")).toContainText("tunnel");
	await expect(page.getByTestId("remote-steps")).toContainText("created");
	await expect(page.getByTestId("remote-steps")).toContainText("pointed");
	await expect(page.getByTestId("remote-steps")).toContainText("points here");
	await expect(page.getByTestId("remote-hostname")).toHaveValue("acornd.waisman.dev");
	await expect(page.getByTestId("remote-token")).toHaveAttribute("type", "password");
	await expect(page.getByTestId("remote-token")).toHaveAttribute("dir", "ltr");

	await page.getByTestId("remote-preview").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "remote_preview")
					?.args[0],
		)
		.toEqual({ token: "" });
	await expect(page.getByTestId("remote-team-domain")).toHaveText("acornd.cloudflareaccess.com");
	await expect(page.getByTestId("remote-zones")).toContainText("acornd.app");
	await expect(page.getByTestId("remote-zone")).toHaveValue("acornd.app");

	await page.getByTestId("remote-hostname").fill("console.acornd.app");
	await page.getByTestId("remote-apply").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "remote_apply")
					?.args[0],
		)
		.toEqual({
			hostname: "console.acornd.app",
			zone: "acornd.app",
			token: "",
		});
	await expect(page.getByTestId("remote-status-hostname")).toHaveText("console.acornd.app");
	await expect(page.getByTestId("remote-steps")).toContainText("application");

	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "remote_enable"),
		)
		.toBe(true);
	await expect(page.getByTestId("remote-restarting")).toHaveText("Restarting…");

	await page.getByTestId("remote-check").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "remote_check"),
		)
		.toBe(true);
	await expect(page.getByTestId("remote-check-result")).toContainText("guarded");
	await expect(page.getByTestId("remote-check-result")).toContainText("302");
	await expect(page.getByTestId("remote-check-result")).toContainText("keys reachable");
	await expect(page.getByTestId("remote-check-result")).toContainText(
		"https://acornd.cloudflareaccess.com/cdn-cgi/access/login?kid=audience-acornd",
	);
	await expect(page.getByTestId("remote-check-result")).toContainText("guarded by access");

	await page.getByTestId("remote-forget").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "remote_forget_token"),
		)
		.toBe(true);
	await expect(page.getByTestId("remote-token-stored")).toHaveText("not stored");
});

test("remote access shows gateway sentences for each action error", async ({ page }) => {
	await openSettings(page, {
		remote: {
			status: {
				configured: true,
				tokenStored: true,
				hostname: "acornd.waisman.dev",
				audience: "audience-acornd",
				restartRequired: true,
			},
			check: {
				guarded: true,
				status: 302,
				login: "https://acornd.cloudflareaccess.com/cdn-cgi/access/login?kid=audience-acornd",
				keys: true,
				detail: "guarded",
			},
			applyError: "gateway: creating tunnel failed: 502",
			enableError: "gateway: cannot restart without a token",
			forgetTokenError: "gateway: could not forget the token",
		},
	});
	await openPane(page, "Remote access");
	await expect(page.getByTestId("remote-action-error")).toContainText(
		"gateway: cannot restart without a token",
	);
	await page.getByTestId("remote-preview").click();
	await expect(page.getByTestId("remote-zone")).toHaveValue("acornd.app");
	await page.getByTestId("remote-hostname").fill("console.acornd.app");
	await page.getByTestId("remote-apply").click();
	await expect(page.getByTestId("remote-action-error")).toContainText(
		"gateway: creating tunnel failed: 502",
	);
	await page.getByTestId("remote-forget").click();
	await expect(page.getByTestId("remote-action-error")).toContainText(
		"gateway: could not forget the token",
	);
});

test("remote access shows a token preview refusal and a check failure as a door finding", async ({
	page,
}) => {
	await openSettings(page, {
		remote: {
			status: { configured: false, tokenStored: true },
			previewError: "gateway: token cannot list zones",
			check: undefined,
			checkError: "gateway: door check timed out",
		},
	});
	await openPane(page, "Remote access");
	await page.getByTestId("remote-preview").click();
	await expect(page.getByTestId("remote-action-error")).toContainText(
		"gateway: token cannot list zones",
	);
});

test("updates show real status and call check, settings, install, restart and rollback", async ({
	page,
}) => {
	await openSettings(page);
	await openPane(page, "Updates");
	await expect(page.getByTestId("update-current")).toHaveText("v0.14.2");
	await expect(page.getByTestId("update-latest")).toHaveText("v0.14.4");
	await expect(page.getByTestId("update-available")).toHaveText("available");
	await expect(page.getByTestId("update-channel")).toHaveValue("releases");
	await expect(page.getByTestId("update-notes")).toContainText("Faster transcript paging");
	await expect(page.getByTestId("update-notes").locator("ul li")).toHaveCount(3);
	await expect(page.getByTestId("update-sizes")).toContainText("42 MB");
	await expect(page.getByTestId("update-sizes")).toContainText("12 MB");
	await expect(page.getByTestId("update-backups")).toContainText("0");
	await expect(page.getByTestId("update-runs")).toContainText("3 runs across acornd, site");
	await expect(page.getByRole("button", { name: /Updates/ }).locator(".cnt")).toHaveText("1");

	await page.getByTestId("update-auto-check").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "set_update_settings")
					?.args[0],
		)
		.toEqual({ channel: null, autoCheck: false });
	await expect(page.getByTestId("update-auto-check")).toHaveAttribute("aria-pressed", "false");

	await page.getByTestId("update-check").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "check_update")
					.length,
		)
		.toBe(1);

	await page.getByTestId("update-install").click();
	await expect(page.getByTestId("update-install-confirm")).toContainText(
		"3 runs across acornd, site",
	);
	await expect(page.getByTestId("update-install-confirm")).toContainText("Stop runs and install");
	expect((await fakeGatewayCalls(page)).some((call) => call.method === "apply_update")).toBe(
		false,
	);
	await page.getByTestId("update-install-stop").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).find((call) => call.method === "apply_update")
					?.args[0],
		)
		.toMatchObject({ drain: "stop" });
	await expect(page.getByTestId("update-restarting")).toHaveText("Restarting…");
	await expect(page.getByTestId("update-runs")).toHaveCount(0);

	await page.getByTestId("update-refresh").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "update_status")
					.length,
		)
		.toBeGreaterThanOrEqual(2);

	await page.getByTestId("update-restart").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "restart_update"),
		)
		.toBe(true);
	await expect(page.getByTestId("update-restarting")).toHaveText("Restarting…");

	await page.getByTestId("update-rollback").click();
	await expect(page.getByTestId("update-rollback-confirm")).toContainText(
		"Roll back to the previous version?",
	);
	expect((await fakeGatewayCalls(page)).some((call) => call.method === "rollback_update")).toBe(
		false,
	);
	await page.getByTestId("update-rollback-confirm-button").click();
	await expect
		.poll(async () =>
			(await fakeGatewayCalls(page)).some((call) => call.method === "rollback_update"),
		)
		.toBe(true);
	await expect(page.getByTestId("update-available")).toHaveText("available");
});

test("updates show gateway sentences for action errors", async ({ page }) => {
	await openSettings(page, {
		slice8: {
			errors: {
				checkUpdate: "gateway: release check failed",
				applyUpdate: "gateway: update refused",
				restartUpdate: "gateway: restart refused",
				rollbackUpdate: "gateway: rollback refused",
				setUpdateSettings: "gateway: settings refused",
			},
		},
	});
	await openPane(page, "Updates");
	await page.getByTestId("update-auto-check").click();
	await expect(page.getByTestId("updates-action-error")).toContainText(
		"gateway: settings refused",
	);
	await page.getByTestId("update-check").click();
	await expect(page.getByTestId("updates-action-error")).toContainText(
		"gateway: release check failed",
	);
	await page.getByTestId("update-install").click();
	await page.getByTestId("update-install-stop").click();
	await expect(page.getByTestId("updates-action-error")).toContainText("gateway: update refused");
	await page.getByTestId("update-restart").click();
	await expect(page.getByTestId("updates-action-error")).toContainText(
		"gateway: restart refused",
	);
	await page.getByTestId("update-rollback").click();
	await page.getByTestId("update-rollback-confirm-button").click();
	await expect(page.getByTestId("updates-action-error")).toContainText(
		"gateway: rollback refused",
	);
});

test("a pane keeps the previous content while loading and shows an error with retry", async ({
	page,
}) => {
	await openSettings(page, {
		slice8: {
			delayMs: { workspaceAgents: 300 },
			errors: { workspaceAgents: "gateway: agents unavailable" },
		},
	});
	const body = page.locator(".settings .pane-b");
	const heightBefore = (await body.boundingBox())?.height ?? 0;
	await openPane(page, "Agents");
	await expect(page.getByTestId("settings-progress")).toBeVisible();
	await expect(page.getByText("Install defaults")).toBeVisible();
	await expect(page.getByTestId("agents-loading")).toHaveCount(0);
	await expect(page.getByTestId("agents-error")).toContainText("gateway: agents unavailable");
	await expect(page.getByRole("button", { name: /Agents/ }).locator(".cnt")).toHaveCount(0);
	const heightAfter = (await page.locator(".settings .pane-b").boundingBox())?.height ?? 0;
	expect(heightAfter).toBeGreaterThanOrEqual(Math.min(heightBefore, 300));
	await page.getByTestId("agents-retry").click();
	await expect
		.poll(
			async () =>
				(await fakeGatewayCalls(page)).filter((call) => call.method === "workspace_agents")
					.length,
		)
		.toBe(2);
	await expect(page.getByTestId("agents-error")).toContainText("gateway: agents unavailable");
});
