import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	createFakeGatewayConfig,
	initFakeGateway,
	type RecordedCall,
} from "../storybook/fakeGateway";
import type { ProviderAuthEvent } from "../bridge";
import { fixtureCatalog, wireFixtures } from "../storybook/fixtures";
import {
	cleanupActiveStory,
	inputCapabilitiesFor,
	installStory,
	normalizeStoryGlobals,
} from "../storybook/installStory";
import { MobileGatewaySetupStory } from "../storybook/mobileHarness";
import { LAB, defaultSavedGateways } from "../storybook/mobileFixture";
import { clickTestId, holdBridgeMethod, waitForTestId } from "../storybook/play";

afterEach(() => {
	cleanupActiveStory();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	Reflect.deleteProperty(window, "__ACORND_TEST_GATEWAY__");
	window.history.replaceState({}, "", "/");
	document.documentElement.className = "";
	delete document.documentElement.dataset.theme;
	delete document.documentElement.dataset.ready;
});

describe("storybook axes", () => {
	it("maps the input presets to the three input capability fields", () => {
		expect(inputCapabilitiesFor("mouse")).toEqual({
			touch: false,
			hover: true,
			pointer: "fine",
		});
		expect(inputCapabilitiesFor("touch")).toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(inputCapabilitiesFor("hybrid")).toEqual({
			touch: true,
			hover: true,
			pointer: "fine",
		});
	});

	it("normalizes toolbar globals and falls back on unknown values", () => {
		expect(
			normalizeStoryGlobals({
				layout: "compact",
				input: "touch",
				host: "mobile",
				theme: "light",
			}),
		).toEqual({ layout: "compact", input: "touch", host: "mobile", theme: "light" });
		expect(
			normalizeStoryGlobals({ layout: "nope", input: "nope", host: "nope", theme: "nope" }),
		).toEqual({
			layout: "wide",
			input: "mouse",
			host: "desktop",
			theme: "dark",
		});
	});

	it("maps globals to capability record, layout, theme and bridge kind", async () => {
		const cases = [
			{ host: "desktop", kind: "tauri", shortcuts: true },
			{ host: "mobile", kind: "web", shortcuts: false },
			{ host: "web", kind: "web", shortcuts: false },
		] as const;
		for (const item of cases) {
			const installation = installStory({
				globals: {
					layout: "compact",
					input: "hybrid",
					host: item.host,
					theme: "light",
				},
				fixture: "console-default",
			});
			const bridge = window.__ACORND_TEST_BRIDGE__;
			expect(bridge).toBeDefined();
			if (bridge === undefined) continue;
			expect(bridge.kind).toBe(item.kind);
			expect(bridge.layoutMode()).toBe("compact");
			await expect(bridge.capabilities()).resolves.toMatchObject({
				host: item.host,
				shortcuts: item.shortcuts,
			});
			await expect(bridge.inputCapabilities()).resolves.toEqual({
				touch: true,
				hover: true,
				pointer: "fine",
			});
			expect(document.documentElement.dataset.theme).toBe("light");
			expect(window.localStorage.getItem("acornd.ui.theme")).toBe('"light"');
			expect(installation.config.layout).toBe("compact");
		}
	});
});

describe("storybook general installer", () => {
	it("installs a canonical console fixture without inventing workspace data", async () => {
		const original = window.location.href;
		const installation = installStory({
			globals: { layout: "wide", input: "mouse", host: "desktop", theme: "dark" },
			fixture: "console-default",
			route: "/settings/general?workspace=home",
			storage: { "acornd.ui.railCollapsed": true },
		});
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		expect(window.location.pathname).toBe("/settings/general");
		expect(window.location.search).toBe("?workspace=home");
		expect(window.localStorage.getItem("acornd.ui.workspace")).toBe('"home"');
		expect(window.localStorage.getItem("acornd.ui.railCollapsed")).toBe("true");
		expect(window.localStorage.getItem("acornd.gateways.v1")).toContain('"coding"');
		const workspace = await bridge.loadWorkspace("home");
		expect(workspace).toMatchObject({
			workspace: { name: "home", title: "Home" },
			conversation: { id: "7", title: "First", hidden: false },
		});
		const page = await bridge.loadEntries("home", "7", undefined, 50);
		expect(page.entries.length).toBeGreaterThan(0);
		expect(page.hasMore).toBe(false);
		const status = await bridge.updateStatus();
		const update = (workspace as { update?: Record<string, unknown> }).update;
		expect(status.current).toBe(update?.current);
		expect(status.restartRequired).toBe(update?.restartRequired);

		installation.cleanup();
		expect(window.location.href).toBe(original);
		expect(window.__ACORND_TEST_BRIDGE__).toBeUndefined();
		expect(window.localStorage.getItem("acornd.ui.theme")).toBeNull();
		expect(document.documentElement.dataset.theme).toBeUndefined();
	});

	it("keeps hidden, empty, opening and offline variants as fixture modifications", async () => {
		expect(fixtureCatalog["console-hidden"].workspace).toBe("home");
		const hidden = installStory({ fixture: "console-hidden" });
		const hiddenState = (await window.__ACORND_TEST_BRIDGE__?.loadWorkspace("home")) as {
			conversations?: Array<{ hidden?: boolean }>;
		};
		expect(hiddenState.conversations?.[0]?.hidden).toBe(true);
		hidden.cleanup();

		installStory({ fixture: "console-empty" });
		const emptyState = (await window.__ACORND_TEST_BRIDGE__?.loadWorkspace("home")) as {
			conversations?: unknown[];
		};
		expect(emptyState.conversations).toEqual([]);

		installStory({ fixture: "console-opening" });
		await expect(window.__ACORND_TEST_BRIDGE__?.loadWorkspaceStatus("home")).resolves.toEqual({
			status: "opening",
			stage: "attaching",
		});

		const offline = installStory({ fixture: "console-offline" });
		expect(offline.config.activeId).toBe("coding");
		expect(offline.config.outcomes.coding).toBe("offline");
	});

	it("supports per-method delay, gate, error and empty overrides", async () => {
		initFakeGateway(
			createFakeGatewayConfig({
				kind: "preview",
				overrides: {
					listRuns: { gate: "runs-gate", empty: true },
					listPeople: { delayMs: 20, empty: true },
					listSecrets: { error: "secrets are locked" },
					listPasskeys: { empty: true },
				},
			}),
		);
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		const runsPromise = bridge.listRuns();
		let resolved = false;
		void runsPromise.then(() => {
			resolved = true;
		});
		await Promise.resolve();
		expect(resolved).toBe(false);
		const control = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { releaseGate(name: string): boolean };
			}
		).__ACORND_TEST_GATEWAY__;
		expect(control?.releaseGate("runs-gate")).toBe(true);
		await expect(runsPromise).resolves.toEqual({ runs: [] });

		const started = Date.now();
		await expect(bridge.listPeople()).resolves.toEqual({ people: [] });
		expect(Date.now() - started).toBeGreaterThanOrEqual(10);
		await expect(bridge.listSecrets("home")).rejects.toThrow("secrets are locked");
		await expect(bridge.listPasskeys()).resolves.toEqual({ passkeys: [] });
	});

	it("serves scripted provider auth, secret stream events and session probe state", async () => {
		const frames = wireFixtures.frames;
		const authEvent = (frames.auth_prompt as { event: ProviderAuthEvent }).event;
		const secretRequest = frames.secret_request;
		initFakeGateway(
			createFakeGatewayConfig({
				kind: "preview",
				providerAuthScripts: {
					anthropic: [{ immediate: true, event: authEvent }],
				},
				streamEvents: {
					"home/7": [{ delayMs: 0, kind: "secret", data: secretRequest }],
				},
				streamDelayMs: 0,
				session: {
					setup: false,
					signedIn: true,
					email: "ada@example.com",
					probeError: "probe refused",
				},
			}),
		);
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		await expect(bridge.probeGateway("https://home.example.ts.net")).rejects.toThrow(
			"probe refused",
		);
		const authEvents: unknown[] = [];
		await bridge.subscribeProviderAuth("home", (payload) => authEvents.push(payload));
		await bridge.startProviderLogin("home", "anthropic", "oauth");
		expect(authEvents).toEqual([
			expect.objectContaining({
				kind: "auth",
				event: expect.objectContaining({ kind: "prompt" }),
			}),
		]);
		const secret = await new Promise<unknown>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error("secret event timed out")), 200);
			void bridge
				.subscribeGateway("home", "7", false, (event) => {
					if (event.kind !== "secret") return;
					window.clearTimeout(timer);
					resolve(event.data);
				})
				.then(() => undefined, reject);
		});
		expect(secret).toEqual(secretRequest);
		await bridge.answerSecretRequest("home", "7", "s1", {
			value: "token",
			description: "for gh",
			hosts: ["github.com"],
			scope: "workspace",
			substitution: { headers: true, query: false, body: true },
		});
		const calls = (
			window as unknown as {
				__ACORND_TEST_GATEWAY__?: { calls: RecordedCall[] };
			}
		).__ACORND_TEST_GATEWAY__?.calls;
		expect(calls?.some((call) => call.method === "answer_secret_request")).toBe(true);
	});

	it("keeps the gateway store outcomes, switch delay and check state", async () => {
		initFakeGateway(
			createFakeGatewayConfig({
				kind: "tauri",
				gateways: [
					{
						id: "coding",
						name: "coding",
						address: "https://coding.example.ts.net",
						state: "connected",
					},
					{
						id: "home",
						name: "home",
						address: "http://home.example.ts.net",
						state: "saved",
					},
					{
						id: "studio",
						name: "studio",
						address: "http://studio.example.ts.net",
						state: "offline",
					},
				],
				switchDelayMs: 5,
				checkDelayMs: 1,
				outcomes: { studio: "unauthorized" },
			}),
		);
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		await expect(bridge.gateways.check("studio")).resolves.toBe("unauthorized");
		await bridge.gateways.switch("home");
		await new Promise((resolve) => window.setTimeout(resolve, 20));
		const store = bridge.gateways.read();
		expect(store.activeId).toBe("home");
		expect(store.gateways.find((gateway) => gateway.id === "home")?.state).toBe("connected");
		expect(store.gateways.find((gateway) => gateway.id === "coding")?.state).toBe("saved");
	});

	it("mounts the mobile setup harness with saved gateways and a native probe fixture", async () => {
		const originalFetch = window.fetch;
		installStory({
			globals: { layout: "compact", input: "touch", host: "mobile", theme: "dark" },
			fixture: "test-defaults",
			route: "/",
			hash: "#gateways",
			mobile: { list: defaultSavedGateways, down: [LAB] },
		});
		const nativeWindow = window as unknown as {
			__TAURI_INTERNALS__?: { invoke(command: string, args: object): Promise<unknown> };
			__ACORND_MOBILE_HOST__?: boolean;
		};
		expect(nativeWindow.__TAURI_INTERNALS__).toBeDefined();
		expect(nativeWindow.__ACORND_MOBILE_HOST__).toBe(true);
		const view = render(<MobileGatewaySetupStory />);
		expect(await screen.findByTestId("mobile-gateways")).toBeInTheDocument();
		await waitFor(() => {
			expect(screen.getByTestId("saved-gateway-acorn.example.ts.net")).toHaveTextContent(
				"connected",
			);
			expect(screen.getByTestId("saved-gateway-lab.example.ts.net")).toHaveTextContent(
				"offline",
			);
		});
		expect(await nativeWindow.__TAURI_INTERNALS__?.invoke("mobile_gateway_list", {})).toEqual(
			defaultSavedGateways,
		);
		view.unmount();
		cleanupActiveStory();
		expect(nativeWindow.__TAURI_INTERNALS__).toBeUndefined();
		expect(window.fetch).toBe(originalFetch);
	});
});

describe("storybook play helpers", () => {
	it("keeps an attachment upload in flight without resolving", async () => {
		installStory({ fixture: "console-default" });
		const bridge = window.__ACORND_TEST_BRIDGE__;
		expect(bridge).toBeDefined();
		if (bridge === undefined) return;
		holdBridgeMethod("uploadAttachmentFile");
		let settled = false;
		void bridge
			.uploadAttachmentFile("home", new File(["x"], "photo.png", { type: "image/png" }))
			.then(() => {
				settled = true;
			});
		await Promise.resolve();
		expect(settled).toBe(false);
	});

	it("clicks a real control by data-testid and waits for a delayed one", async () => {
		const container = document.createElement("div");
		document.body.append(container);
		let clicks = 0;
		const button = document.createElement("button");
		button.dataset.testid = "real-control";
		button.addEventListener("click", () => {
			clicks += 1;
		});
		container.append(button);
		await clickTestId("real-control");
		expect(clicks).toBe(1);
		const delayed = waitForTestId("delayed-control");
		const added = document.createElement("span");
		added.dataset.testid = "delayed-control";
		window.setTimeout(() => container.append(added), 5);
		await expect(delayed).resolves.toBe(added);
		container.remove();
	});
});
