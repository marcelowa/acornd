import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	latestWorkspaceSwitch,
	onWorkspaceSwitch,
	readActiveWorkspace,
	readStoredWorkspace,
	rememberActiveWorkspace,
	requestWorkspaceSwitch,
	useActiveWorkspace,
	useSettingsWorkspace,
} from "../workspaceScope";

afterEach(() => {
	window.history.replaceState({}, "", "/");
});

describe("the active workspace a window reads", () => {
	it("prefers the URL's workspace, then storage, then personal", () => {
		expect(readActiveWorkspace()).toBe("personal");
		rememberActiveWorkspace("acornd");
		expect(readStoredWorkspace()).toBe("acornd");
		expect(readActiveWorkspace()).toBe("acornd");
		window.history.replaceState({}, "", "/?workspace=site");
		expect(readActiveWorkspace()).toBe("site");
		expect(readStoredWorkspace()).toBe("acornd");
	});

	it("remembers a workspace once and announces the change", () => {
		const seen: string[] = [];
		const stop = onWorkspaceSwitch((name) => seen.push(name));
		window.addEventListener("acornd:workspace-changed", () => seen.push("changed"));
		rememberActiveWorkspace(" acornd ");
		rememberActiveWorkspace("acornd");
		expect(seen).toEqual(["changed"]);
		stop();
		window.history.replaceState({}, "", "/");
	});

	it("requests a switch through storage and events", () => {
		const seen: string[] = [];
		const stop = onWorkspaceSwitch((name) => seen.push(name));
		requestWorkspaceSwitch("acornd");
		expect(latestWorkspaceSwitch()).toBe("acornd");
		expect(readStoredWorkspace()).toBe("acornd");
		expect(seen).toEqual(["acornd"]);
		stop();
	});
});

describe("settings workspace hook", () => {
	it("uses an explicit workspace or follows the active one", () => {
		const explicit = renderHook(() => useSettingsWorkspace("acornd"));
		expect(explicit.result.current).toBe("acornd");
		explicit.unmount();

		const active = renderHook(() => useActiveWorkspace());
		expect(active.result.current).toBe("personal");
		act(() => requestWorkspaceSwitch("site"));
		expect(active.result.current).toBe("site");
		expect(active.result.current).toBe("site");
	});
});
