import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	RAIL_COLLAPSED_KEY,
	RAIL_MAX,
	RAIL_MIN,
	RAIL_WIDTH_KEY,
	THEME_KEY,
	queryThemeChoice,
	readRailCollapsed,
	readRailWidth,
	readThemeChoice,
	useRailPreferences,
	useThemePreference,
} from "../preferences";

function mockMatchMedia(initialDark: boolean) {
	let matches = initialDark;
	const listeners: Array<() => void> = [];
	const media = {
		get matches() {
			return matches;
		},
		addEventListener: (_event: string, listener: () => void) => {
			listeners.push(listener);
		},
		removeEventListener: (_event: string, listener: () => void) => {
			const index = listeners.indexOf(listener);
			if (index >= 0) listeners.splice(index, 1);
		},
	};
	vi.stubGlobal(
		"matchMedia",
		vi.fn(() => media),
	);
	return {
		set(next: boolean) {
			matches = next;
			for (const listener of [...listeners]) listener();
		},
		listenerCount: () => listeners.length,
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
	window.history.replaceState({}, "", "/");
});

describe("theme preference", () => {
	it("defaults to following the system and reads stored choices safely", () => {
		expect(readThemeChoice()).toBe("system");
		window.localStorage.setItem(THEME_KEY, JSON.stringify("light"));
		expect(readThemeChoice()).toBe("light");
		window.localStorage.setItem(THEME_KEY, JSON.stringify("purple"));
		expect(readThemeChoice()).toBe("system");
		window.localStorage.setItem(THEME_KEY, "{bad");
		expect(readThemeChoice()).toBe("system");
		expect(queryThemeChoice("?theme=dark")).toBe("dark");
		expect(queryThemeChoice("?theme=system")).toBeUndefined();
	});

	it("follows system changes while on system and saves explicit choices", () => {
		const media = mockMatchMedia(false);
		const { result } = renderHook(() => useThemePreference());
		expect(result.current.themeChoice).toBe("system");
		expect(result.current.theme).toBe("light");
		expect(document.documentElement.dataset.theme).toBe("light");

		act(() => media.set(true));
		expect(result.current.theme).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");

		act(() => result.current.setThemeChoice("light"));
		expect(result.current.theme).toBe("light");
		expect(JSON.parse(window.localStorage.getItem(THEME_KEY) ?? "null")).toBe("light");
		act(() => media.set(false));
		expect(result.current.theme).toBe("light");

		act(() => result.current.toggleTheme());
		expect(result.current.themeChoice).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(JSON.parse(window.localStorage.getItem(THEME_KEY) ?? "null")).toBe("dark");
	});

	it("does not keep system listeners after unmount", () => {
		const media = mockMatchMedia(true);
		const { unmount } = renderHook(() => useThemePreference());
		expect(media.listenerCount()).toBe(1);
		unmount();
		expect(media.listenerCount()).toBe(0);
	});
});

describe("rail preference", () => {
	it("reads stored width and fold with safe fallbacks", () => {
		expect(readRailWidth()).toBeUndefined();
		expect(readRailCollapsed()).toBe(false);
		window.localStorage.setItem(RAIL_WIDTH_KEY, JSON.stringify(320));
		window.localStorage.setItem(RAIL_COLLAPSED_KEY, JSON.stringify(true));
		expect(readRailWidth()).toBe(320);
		expect(readRailCollapsed()).toBe(true);
		window.localStorage.setItem(RAIL_WIDTH_KEY, JSON.stringify("bad"));
		expect(readRailWidth()).toBeUndefined();
	});

	it("clamps and persists width and fold across remounts", () => {
		const first = renderHook(() => useRailPreferences());
		act(() => first.result.current.setRailWidth(50));
		expect(first.result.current.railWidth).toBe(RAIL_MIN);
		expect(JSON.parse(window.localStorage.getItem(RAIL_WIDTH_KEY) ?? "null")).toBe(RAIL_MIN);
		act(() => first.result.current.setRailWidth(900));
		expect(first.result.current.railWidth).toBe(RAIL_MAX);
		act(() => first.result.current.setRailWidth(332.4));
		expect(first.result.current.railWidth).toBe(332);
		act(() => first.result.current.toggleRail());
		expect(first.result.current.railCollapsed).toBe(true);
		expect(JSON.parse(window.localStorage.getItem(RAIL_COLLAPSED_KEY) ?? "null")).toBe(true);
		first.unmount();

		const second = renderHook(() => useRailPreferences());
		expect(second.result.current.railWidth).toBe(332);
		expect(second.result.current.railCollapsed).toBe(true);
		act(() => second.result.current.toggleRail());
		expect(second.result.current.railCollapsed).toBe(false);
	});
});
