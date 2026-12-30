import { afterEach, describe, expect, it } from "vitest";
import type { Host, GatewayEvent } from "../bridge";
import {
	createConsoleStoryBridge,
	inputCapabilitiesFor,
	installConsoleStory,
	normalizeStoryGlobals,
} from "../storybook/consoleStory";

afterEach(() => {
	delete document.documentElement.dataset.theme;
});

describe("storybook console axes", () => {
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

	it("maps each host to its capability record and fake bridge kind", async () => {
		const expected: Array<{ host: Host; kind: "tauri" | "web" }> = [
			{ host: "desktop", kind: "tauri" },
			{ host: "mobile", kind: "web" },
			{ host: "web", kind: "web" },
		];
		for (const { host, kind } of expected) {
			const bridge = createConsoleStoryBridge({
				globals: { layout: "wide", input: "mouse", host, theme: "dark" },
			});
			expect(bridge.kind).toBe(kind);
			const capabilities = await bridge.capabilities();
			expect(capabilities.host).toBe(host);
			expect(capabilities.shortcuts).toBe(host === "desktop");
		}
	});

	it("serves the fixture workspace, state and transcript without inventing data", async () => {
		const bridge = createConsoleStoryBridge({
			globals: { layout: "wide", input: "mouse", host: "desktop", theme: "dark" },
		});
		const workspace = await bridge.loadWorkspace("home");
		expect(workspace).toMatchObject({
			workspace: { name: "home", title: "Home" },
			conversation: { id: "7", hidden: false },
		});
		const page = await bridge.loadEntries("home", "7", undefined, 50);
		expect(Array.isArray(page.entries)).toBe(true);
		expect(page.entries.length).toBeGreaterThan(0);
		expect(page.hasMore).toBe(false);

		const events: GatewayEvent[] = [];
		const unsubscribe = await bridge.subscribeGateway("home", "7", true, (event) => {
			events.push(event);
		});
		await new Promise((resolve) => window.setTimeout(resolve, 10));
		expect(events.map((event) => event.kind)).toEqual(["state", "frame"]);
		await unsubscribe();
	});

	it("reports the same update build as the state fixture", async () => {
		const bridge = createConsoleStoryBridge({
			globals: { layout: "wide", input: "mouse", host: "desktop", theme: "dark" },
		});
		const workspace = await bridge.loadWorkspace("home");
		const status = await bridge.updateStatus();
		expect(workspace).toMatchObject({
			update: {
				current: status.current,
				latest: status.latest,
				available: status.available,
				failed: status.failed,
				restartRequired: status.restartRequired,
			},
		});
		expect(status.current).toBe("1.0.0");
	});

	it("builds the empty and opening frames from the same fixture", async () => {
		const empty = createConsoleStoryBridge({
			globals: { layout: "wide", input: "mouse", host: "desktop", theme: "dark" },
			frame: "empty",
		});
		const emptyState = await empty.loadWorkspace("home");
		expect(emptyState).toMatchObject({ conversations: [] });
		expect(emptyState).not.toHaveProperty("conversation");

		const opening = createConsoleStoryBridge({
			globals: { layout: "wide", input: "mouse", host: "desktop", theme: "dark" },
			frame: "opening",
		});
		await expect(opening.loadWorkspaceStatus("home")).resolves.toEqual({
			status: "opening",
			stage: "attaching",
		});
	});

	it("installs the selected theme and active workspace before the app mounts", () => {
		const bridge = installConsoleStory({
			globals: { layout: "compact", input: "touch", host: "web", theme: "light" },
		});
		expect(window.__ACORND_TEST_BRIDGE__).toBe(bridge);
		expect(document.documentElement.dataset.theme).toBe("light");
		expect(window.localStorage.getItem("acornd.ui.theme")).toBe('"light"');
		expect(window.localStorage.getItem("acornd.ui.workspace")).toBe('"home"');
	});
});
