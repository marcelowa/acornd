import { expect, test, type Page, type Route } from "@playwright/test";

interface RecordedRequest {
	method: string;
	path: string;
	contentType: string;
	body: string;
}

interface MockGateway {
	setup: boolean;
	signedIn: boolean;
	owner: string;
	requests: RecordedRequest[];
}

const personal = {
	name: "personal",
	path: "/home/marcelo/acornd/workspaces/personal",
	title: "Personal",
	kind: "personal",
	personal: true,
	members: [{ email: "ada@example.com", role: "owner" }],
	image: "",
	network: "on",
	private: false,
	keep_alive: false,
	engine: "bwrap",
	disable_vm_nesting: false,
	disable_devices: false,
	running: true,
	can_administer: true,
	status: "ready",
	stage: "",
	error: "",
};

const listing = {
	workspacesDir: "/home/marcelo/acornd/workspaces",
	workspaces: [personal],
	engines: [
		{
			name: "bwrap",
			default: true,
			isolated: true,
			installed: true,
			version: "0.11.0",
			substitutes: true,
			problem: "",
		},
	],
};

function conversation() {
	return {
		id: "c1",
		title: "Bridge session",
		root: true,
		hidden: false,
		running: false,
		lastEntryId: "100",
		updatedAt: Date.now(),
		tokens: 120,
		cost: 0.04,
	};
}

function workspaceState() {
	const conv = conversation();
	return {
		workspace: personal,
		workspaces: [personal],
		workspacesDir: listing.workspacesDir,
		engines: listing.engines,
		conversations: [conv],
		conversation: conv,
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				authenticated: true,
				authType: "api_key",
				authTypes: ["api_key"],
				models: [
					{
						id: "sonnet",
						name: "sonnet",
						contextWindow: 200000,
						thinkingLevels: ["off", "low", "medium"],
					},
				],
			},
		],
		agent: {
			provider: "anthropic",
			modelId: "sonnet",
			thinkingLevel: "medium",
			definition: "general",
		},
		defaultModel: { provider: "anthropic", modelId: "sonnet" },
		defaultThinking: "medium",
		defaultAgent: "general",
		workspaceDefaults: {},
		installDefaults: {
			model: { provider: "anthropic", modelId: "sonnet", thinkingLevel: "medium" },
			thinking: "medium",
			agent: "general",
		},
		defaultsOrigin: { model: "install", thinking: "install", agent: "install" },
		defaults: [],
		agents: [{ name: "general", description: "default", source: "built-in", layer: "global" }],
		skills: [],
		inherited: { model: true, thinking: true, agent: true },
		subagent: false,
		can: {
			makeRoom: true,
			create: true,
			fork: true,
			hide: true,
			rename: true,
			model: true,
			administer: true,
		},
		capabilities: { steer: true, subagents: false, sandbox: "" },
		workerUp: true,
		admin: true,
		role: "owner",
	};
}

function sessionAnswer(gateway: MockGateway): unknown {
	return {
		setup: gateway.setup,
		owner: gateway.owner,
		email: gateway.signedIn ? gateway.owner : "",
		signedIn: gateway.signedIn,
		verified: gateway.signedIn,
	};
}

function sseBody(state: unknown): string {
	const frame = {
		type: "view",
		conversationId: "c1",
		seq: 1,
		pages: true,
		value: {
			conversation: conversation(),
			entries: [
				{
					id: 100,
					kind: "acornd.message",
					model: [{ content: "Newest from SSE" }],
				},
			],
			before: "50",
			docs: {},
		},
		acornd: { senders: {} },
	};
	return [
		"retry: 30000",
		"",
		"event: state",
		`data: ${JSON.stringify(state)}`,
		"",
		"event: frame",
		`data: ${JSON.stringify(frame)}`,
		"",
		"event: ping",
		'data: {"at":1}',
		"",
		"",
	].join("\n");
}

async function json(route: Route, value: unknown, status = 200): Promise<void> {
	await route.fulfill({
		status,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(value),
	});
}

async function text(route: Route, value: string, status: number): Promise<void> {
	await route.fulfill({
		status,
		headers: { "content-type": "text/plain" },
		body: value,
	});
}

async function installMockGateway(page: Page, gateway: MockGateway): Promise<void> {
	await page.route("**/api/**", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = `${url.pathname}${url.search}`;
		const method = request.method();
		const body = request.postData() ?? "";
		gateway.requests.push({
			method,
			path,
			contentType: request.headers()["content-type"] ?? "",
			body,
		});

		if (url.pathname === "/api/session" && method === "GET") {
			await json(route, sessionAnswer(gateway));
			return;
		}
		if (url.pathname === "/api/session" && method === "POST") {
			const parsed = JSON.parse(body) as { email?: string; password?: string };
			if (parsed.email !== gateway.owner || parsed.password !== "ada password") {
				await text(route, "that email address and password do not match", 401);
				return;
			}
			gateway.setup = false;
			gateway.signedIn = true;
			await json(route, sessionAnswer(gateway));
			return;
		}
		if (url.pathname === "/api/session/token" && method === "POST") {
			const parsed = JSON.parse(body) as { secret?: string };
			if (parsed.secret !== "install-token") {
				await text(
					route,
					"that is not this install's token or its setup code: read it again with `acornd token`",
					401,
				);
				return;
			}
			gateway.setup = false;
			gateway.signedIn = true;
			gateway.owner = "ada@example.com";
			await json(route, sessionAnswer(gateway));
			return;
		}
		if (url.pathname === "/api/session" && method === "DELETE") {
			gateway.signedIn = false;
			await json(route, sessionAnswer(gateway));
			return;
		}
		if (url.pathname === "/api/session/passkey/begin" && method === "POST") {
			await json(route, {
				ceremony: "login-ceremony",
				publicKey: { challenge: "AQID", rpId: "127.0.0.1" },
			});
			return;
		}
		if (url.pathname === "/api/session/passkey/finish" && method === "POST") {
			gateway.setup = false;
			gateway.signedIn = true;
			gateway.owner = "ada@example.com";
			await json(route, sessionAnswer(gateway));
			return;
		}
		if (url.pathname === "/api/setup/claim" && method === "POST") {
			const parsed = JSON.parse(body) as {
				code?: string;
				email?: string;
				name?: string;
				password?: string;
			};
			if (parsed.code !== "K7QM-2XPD") {
				await text(
					route,
					"that is not this install's setup code: read it again with `acornd setup-code`",
					401,
				);
				return;
			}
			gateway.setup = false;
			gateway.signedIn = true;
			gateway.owner = parsed.email ?? "ada@example.com";
			await json(route, { email: gateway.owner, name: parsed.name ?? "Ada" });
			return;
		}
		if (!gateway.signedIn) {
			await text(route, "this request needs a session", 401);
			return;
		}
		if (url.pathname === "/api/workspaces" && method === "GET") {
			await json(route, listing);
			return;
		}
		if (url.pathname === "/api/workspaces/personal/status") {
			await json(route, { status: "ready", stage: "", error: "" });
			return;
		}
		if (url.pathname === "/api/workspaces/personal/state") {
			await json(route, workspaceState());
			return;
		}
		if (url.pathname === "/api/workspaces/personal/stream") {
			await route.fulfill({
				status: 200,
				headers: { "content-type": "text/event-stream" },
				body: sseBody(workspaceState()),
			});
			return;
		}
		if (
			url.pathname === "/api/workspaces/personal/conversations/c1/entries" &&
			method === "GET"
		) {
			await json(route, {
				entries: [
					{
						id: 42,
						kind: "acornd.message",
						model: [{ content: "Older entry from page" }],
					},
				],
				hasMore: false,
			});
			return;
		}
		if (
			url.pathname === "/api/workspaces/personal/conversations/c1/messages" &&
			method === "POST"
		) {
			await json(route, { status: "accepted" }, 202);
			return;
		}
		if (url.pathname === "/api/workspaces/personal/attachments" && method === "POST") {
			await json(route, { id: "att-1", name: "note.txt", size: 5, mime: "text/plain" }, 201);
			return;
		}
		if (url.pathname === "/api/workspaces/personal/support/preview") {
			await json(route, {
				workspace: "personal",
				created: "2026-01-01T00:00:00Z",
				files: [{ name: "workspace/state.json", size: 120 }],
				redactions: ["secret values"],
				warnings: [],
			});
			return;
		}
		if (url.pathname === "/api/workspaces/personal/support/bundle") {
			await route.fulfill({
				status: 200,
				headers: {
					"content-type": "application/gzip",
					"content-disposition":
						'attachment; filename="acornd-support-personal-20260101-000000.tar.gz"',
				},
				body: Buffer.from("bundle-bytes"),
			});
			return;
		}
		if (url.pathname === "/api/providers/catalog") {
			await json(route, {
				providers: [
					{
						id: "anthropic",
						name: "Anthropic",
						authenticated: true,
						authTypes: ["api_key"],
						models: [{ id: "sonnet", name: "sonnet" }],
					},
				],
			});
			return;
		}
		if (url.pathname === "/api/providers/allowlist") {
			await json(route, { providers: { anthropic: ["sonnet"] } });
			return;
		}
		if (url.pathname === "/api/people") {
			await json(route, {
				people: [
					{
						email: "ada@example.com",
						name: "Ada",
						role: "admin",
						state: "active",
						models: [],
						can_create: true,
						has_password: true,
					},
				],
			});
			return;
		}
		if (url.pathname === "/api/runs") {
			await json(route, {
				runs: [
					{
						workspace: "personal",
						conversationId: "c1",
						title: "Bridge session",
						running: true,
						updatedAt: Date.now(),
						tokens: 120,
						cost: 0.04,
						model: "sonnet",
						thinking: "medium",
					},
				],
			});
			return;
		}
		await text(route, `unexpected ${method} ${path}`, 404);
	});
}

test("web bridge signs in, streams SSE, pages earlier entries, sends and hides gateway switching", async ({
	page,
}) => {
	const gateway: MockGateway = {
		setup: false,
		signedIn: false,
		owner: "ada@example.com",
		requests: [],
	};
	await installMockGateway(page, gateway);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");

	expect(await page.getByTestId("web-sign-in-email").isVisible()).toBe(true);
	expect(await page.getByTestId("web-sign-in-secret").count()).toBe(0);
	await page.getByTestId("web-sign-in-email").fill("ada@example.com");
	await page.getByTestId("web-sign-in-password").fill("wrong password value");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("web-session-error")).toContainText(
		"that email address and password do not match",
	);

	await page.getByTestId("web-sign-in-password").fill("ada password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Newest from SSE");
	await expect(page.getByTestId("gateway-switcher")).toBeDisabled();
	await expect(page.getByTestId("gateway-popover")).toHaveCount(0);

	await page.getByTestId("load-earlier").click();
	await expect(page.getByTestId("transcript")).toContainText("Older entry from page");
	const entriesCall = gateway.requests.find((item) => item.path.includes("/entries?"));
	expect(entriesCall?.path).toBe(
		"/api/workspaces/personal/conversations/c1/entries?before=100&limit=50",
	);
	expect(entriesCall?.method).toBe("GET");

	await page.getByTestId("composer-input").fill("Hello from the browser");
	await page.getByTestId("send").click();
	await expect(page.getByTestId("transcript")).toContainText("Hello from the browser");
	const sent = gateway.requests.find((item) => item.path.endsWith("/messages"));
	expect(sent?.method).toBe("POST");
	expect(JSON.parse(sent?.body ?? "{}")).toEqual({
		text: "Hello from the browser",
		whenBusy: "followUp",
		attachments: [],
	});
	expect(gateway.requests.every((item) => item.path.startsWith("/api/"))).toBe(true);
});

test("web bridge claims, uploads, downloads, and opens settings and runs", async ({ page }) => {
	const gateway: MockGateway = {
		setup: true,
		signedIn: false,
		owner: "",
		requests: [],
	};
	await installMockGateway(page, gateway);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/setup?code=K7QM-2XPD");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");

	await expect(page.getByTestId("web-claim-code")).toHaveValue("K7QM-2XPD");
	await expect(page.getByLabel(/address/i)).toHaveCount(0);
	await page.getByTestId("web-claim-code").fill("WRONG");
	await page.getByTestId("web-claim-email").fill("ada@example.com");
	await page.getByTestId("web-claim-name").fill("Ada");
	await page.getByTestId("web-claim-password").fill("ada password");
	await page.getByTestId("web-claim-submit").click();
	await expect(page.getByTestId("web-session-error")).toContainText(
		"that is not this install's setup code",
	);

	await page.getByTestId("web-claim-code").fill("K7QM-2XPD");
	await page.getByTestId("web-claim-submit").click();
	await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
	await page.goto("/");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("transcript")).toContainText("Newest from SSE");

	await page.getByTestId("attach-input").setInputFiles({
		name: "note.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("hello"),
	});
	await expect(page.locator(".att").filter({ hasText: "note.txt" })).toContainText("5 B");
	const upload = gateway.requests.find((item) => item.path.endsWith("/attachments"));
	expect(upload?.method).toBe("POST");
	expect(upload?.contentType).toContain("multipart/form-data");
	expect(upload?.body).toContain('filename="note.txt"');
	expect(upload?.body).toContain("hello");

	await page.goto("/workspaces");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("workspaces")).toBeVisible();
	await page.getByTestId("workspace-support-preview").click();
	await expect(page.getByTestId("workspace-support-panel")).toContainText("workspace/state.json");
	const downloadPromise = page.waitForEvent("download");
	await page.getByTestId("workspace-download-bundle").click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toBe("acornd-support-personal-20260101-000000.tar.gz");
	await expect(page.getByTestId("workspace-support-path")).toContainText(
		"Downloaded acornd-support-personal-20260101-000000.tar.gz",
	);

	await page.goto("/settings");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("settings")).toBeVisible();
	await expect(page.getByTestId("defaults-effective-model")).toContainText("anthropic / sonnet");
	await page.getByRole("button", { name: /People/ }).click();
	await expect(page.getByText("ada@example.com")).toBeVisible();
	await page.getByTestId("web-sign-out").click();
	await expect(page.getByTestId("web-sign-in-email")).toBeVisible();

	gateway.signedIn = true;
	await page.goto("/runs");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("runs")).toBeVisible();
	await expect(page.getByText("Bridge session")).toBeVisible();

	await page.goto("/gateways");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("gateways")).toBeVisible();
	await expect(page.getByTestId("connect-gateway")).toHaveCount(0);
	await expect(page.getByTestId("gateway-form")).toHaveCount(0);
});

test("web bridge signs in with a passkey through browser credential glue", async ({ page }) => {
	const gateway: MockGateway = {
		setup: false,
		signedIn: false,
		owner: "ada@example.com",
		requests: [],
	};
	await installMockGateway(page, gateway);
	await page.addInitScript(() => {
		Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
		Object.defineProperty(window, "PublicKeyCredential", {
			configurable: true,
			value: function PublicKeyCredential() {},
		});
		Object.defineProperty(navigator, "credentials", {
			configurable: true,
			value: {
				create: async () => {
					throw new Error("unexpected registration ceremony");
				},
				get: async () => ({
					id: "AQID",
					rawId: new Uint8Array([1, 2, 3]).buffer,
					type: "public-key",
					response: {
						clientDataJSON: new Uint8Array([4]).buffer,
						authenticatorData: new Uint8Array([5]).buffer,
						signature: new Uint8Array([6]).buffer,
						userHandle: new Uint8Array([7]).buffer,
					},
					getClientExtensionResults: () => ({}),
				}),
			},
		});
	});
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto("/");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("web-sign-in-passkey")).toBeVisible();
	await page.getByTestId("web-sign-in-passkey").click();
	await expect(page.getByTestId("transcript")).toContainText("Newest from SSE");
	const begin = gateway.requests.find(
		(item) => item.path === "/api/session/passkey/begin" && item.method === "POST",
	);
	expect(begin).toBeDefined();
	const finish = gateway.requests.find(
		(item) => item.path === "/api/session/passkey/finish" && item.method === "POST",
	);
	expect(finish).toBeDefined();
	expect(JSON.parse(finish?.body ?? "{}")).toEqual({
		ceremony: "login-ceremony",
		credential: {
			id: "AQID",
			rawId: "AQID",
			type: "public-key",
			response: {
				clientDataJSON: "BA",
				authenticatorData: "BQ",
				signature: "Bg",
				userHandle: "Bw",
			},
			clientExtensionResults: {},
		},
		client: "web",
	});
});

test("mobile webview gate uses compact layout and posts the mobile client label", async ({
	page,
}) => {
	const gateway: MockGateway = {
		setup: false,
		signedIn: false,
		owner: "ada@example.com",
		requests: [],
	};
	await page.addInitScript(() => {
		(window as unknown as { __ACORND_MOBILE_HOST__?: boolean }).__ACORND_MOBILE_HOST__ = true;
		let nextId = 1;
		const internals = {
			invoke: async (command: string) => {
				if (command === "platform_capabilities") {
					return {
						host: "mobile",
						nativeWindows: false,
						multiGateway: true,
						shortcuts: false,
						tray: false,
						nativeFilePicker: true,
						shareSheet: true,
						push: false,
						backgroundStreams: false,
						secureStore: "keychain",
					};
				}
				if (command === "plugin:event|listen") return nextId++;
				if (command === "plugin:notification|is_permission_granted") return false;
				return null;
			},
			transformCallback: () => nextId++,
			unregisterCallback: () => {},
			convertFileSrc: (path: string) => path,
		};
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			configurable: true,
			value: internals,
		});
	});
	await installMockGateway(page, gateway);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
	await expect(page.getByTestId("web-session-gate")).toBeVisible();
	await expect(page.locator(".compact.compact-onboarding")).toBeVisible();
	await expect(page.getByTestId("web-session-gate")).toHaveClass(/touch-targets/);
	await page.getByTestId("web-sign-in-email").fill("ada@example.com");
	await page.getByTestId("web-sign-in-password").fill("ada password");
	await page.getByTestId("web-sign-in-submit").click();
	await expect(page.getByTestId("transcript")).toContainText("Newest from SSE");
	await expect(page.getByTestId("compact-shell")).toBeVisible();
	const signIn = gateway.requests.find(
		(item) => item.path === "/api/session" && item.method === "POST",
	);
	expect(signIn).toBeDefined();
	expect(JSON.parse(signIn?.body ?? "{}")).toEqual({
		email: "ada@example.com",
		password: "ada password",
		client: "mobile",
	});
});
