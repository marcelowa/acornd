import { describe, expect, it } from "vitest";
import type { WindowName } from "../bridge";
import {
	createDesktopNavigationHost,
	parseRouteTarget,
	routeFromDeepLink,
	routeTargetToPath,
	routeTargetToWindow,
	type RouteTarget,
} from "../routes";

const routeCases: Array<{
	name: string;
	target: RouteTarget;
	path: string;
	window: WindowName | null;
}> = [
	{
		name: "console without a workspace or conversation",
		target: { kind: "console" },
		path: "/c",
		window: null,
	},
	{
		name: "console with a workspace",
		target: { kind: "console", workspace: "acornd" },
		path: "/c/acornd",
		window: null,
	},
	{
		name: "console with a conversation",
		target: { kind: "console", conversation: "42" },
		path: "/c?conversation=42",
		window: null,
	},
	{
		name: "console with a workspace and conversation",
		target: { kind: "console", workspace: "acornd", conversation: "42" },
		path: "/c/acornd/42",
		window: null,
	},
	{
		name: "sessions",
		target: { kind: "sessions" },
		path: "/sessions",
		window: null,
	},
	{
		name: "inspector",
		target: { kind: "inspector" },
		path: "/inspector",
		window: null,
	},
	{
		name: "settings",
		target: { kind: "settings" },
		path: "/settings",
		window: "settings",
	},
	{
		name: "settings pane",
		target: { kind: "settings", pane: "secrets" },
		path: "/settings/secrets",
		window: "settings",
	},
	{
		name: "settings pane for a workspace",
		target: { kind: "settings", pane: "secrets", workspace: "acornd" },
		path: "/settings/secrets?workspace=acornd",
		window: "settings",
	},
	{
		name: "workspaces",
		target: { kind: "workspaces" },
		path: "/workspaces",
		window: "workspaces",
	},
	{
		name: "workspace with an encoded name",
		target: { kind: "workspace", workspace: "budget page" },
		path: "/w/budget%20page",
		window: "workspaces",
	},
	{
		name: "runs",
		target: { kind: "runs" },
		path: "/runs",
		window: "runs",
	},
	{
		name: "gateways",
		target: { kind: "gateways" },
		path: "/gateways",
		window: "gateways",
	},
	{
		name: "update",
		target: { kind: "update" },
		path: "/update",
		window: null,
	},
	{
		name: "one provider's settings",
		target: { kind: "settings", pane: "models", provider: "openai", workspace: "home" },
		path: "/settings/models/openai?workspace=home",
		window: "settings",
	},
	{
		name: "update for a tag",
		target: { kind: "update", tag: "v0.14.4" },
		path: "/update/v0.14.4",
		window: null,
	},
	{
		name: "onboarding",
		target: { kind: "onboarding" },
		path: "/setup",
		window: "onboarding",
	},
	{
		name: "onboarding step",
		target: { kind: "onboarding", step: "provider" },
		path: "/setup/provider",
		window: "onboarding",
	},
];

describe("route target mapping", () => {
	it("maps every target to its web path, desktop window and back", () => {
		for (const testCase of routeCases) {
			expect(routeTargetToPath(testCase.target), testCase.name).toBe(testCase.path);
			expect(routeTargetToWindow(testCase.target), testCase.name).toBe(testCase.window);
			expect(parseRouteTarget(testCase.path), testCase.name).toEqual(testCase.target);
			expect(
				parseRouteTarget(`https://coding.tailed76ef.ts.net${testCase.path}`),
				testCase.name,
			).toEqual(testCase.target);
			expect(
				parseRouteTarget(new URL(`http://127.0.0.1:7777${testCase.path}`)),
				testCase.name,
			).toEqual(testCase.target);
		}
	});

	it("parses root and in-app paths, and rejects malformed or unknown addresses", () => {
		expect(parseRouteTarget("/")).toEqual({ kind: "console" });
		expect(parseRouteTarget("/settings/")).toEqual({ kind: "settings" });
		expect(parseRouteTarget("/settings/secrets/openai")).toBeNull();
		expect(parseRouteTarget("/settings/secrets?workspace=team")).toEqual({
			kind: "settings",
			pane: "secrets",
			workspace: "team",
		});
		expect(parseRouteTarget("/c/team%2Fone/7")).toEqual({
			kind: "console",
			workspace: "team/one",
			conversation: "7",
		});
		expect(parseRouteTarget("")).toBeNull();
		expect(parseRouteTarget("/unknown")).toBeNull();
		expect(parseRouteTarget("/c/a/b/c")).toBeNull();
		expect(parseRouteTarget("/w/a/b")).toBeNull();
		expect(parseRouteTarget("/settings/a/b")).toBeNull();
		expect(parseRouteTarget("/setup/a/b")).toBeNull();
		expect(parseRouteTarget("/w/%E0%A4%A")).toBeNull();
	});
});

describe("deep-link routes", () => {
	it("accepts acornd scheme links, open hosts and web URLs", () => {
		const cases: Array<[string, RouteTarget | null]> = [
			[
				"acornd://open/c/acornd/1",
				{ kind: "console", workspace: "acornd", conversation: "1" },
			],
			["acornd://c/acornd/1", { kind: "console", workspace: "acornd", conversation: "1" }],
			["acornd://w/acornd", { kind: "workspace", workspace: "acornd" }],
			["acornd://settings/secrets", { kind: "settings", pane: "secrets" }],
			["acornd://open/sessions", { kind: "sessions" }],
			["acornd://open?route=%2Fruns", { kind: "runs" }],
			[
				"https://coding.tailed76ef.ts.net/c/team/7",
				{ kind: "console", workspace: "team", conversation: "7" },
			],
			["not-a-link", null],
			["acornd://open/unknown", null],
		];
		for (const [url, expected] of cases) {
			expect(routeFromDeepLink(url), url).toEqual(expected);
		}
	});
});

describe("desktop navigation host", () => {
	it("maps targets to openWindow calls and tracks the current target", async () => {
		const opened: WindowName[] = [];
		const host = createDesktopNavigationHost({
			async openWindow(name: WindowName): Promise<void> {
				opened.push(name);
			},
		});
		expect(host.current()).toBeNull();

		await host.open({ kind: "settings", pane: "people" });
		expect(opened).toEqual(["settings"]);
		expect(host.current()).toEqual({ kind: "settings", pane: "people" });

		await host.open({ kind: "console", workspace: "acornd" });
		expect(opened).toEqual(["settings"]);
		expect(host.current()).toEqual({ kind: "console", workspace: "acornd" });

		await host.open({ kind: "workspace", workspace: "acornd" });
		expect(opened).toEqual(["settings", "workspaces"]);

		await host.back();
		expect(host.current()).toEqual({ kind: "workspace", workspace: "acornd" });
	});
});
