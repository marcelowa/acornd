import { useCallback, useEffect, useState } from "react";

export type ThemeChoice = "light" | "dark" | "system";

export const THEME_KEY = "acornd.ui.theme";
export const RAIL_WIDTH_KEY = "acornd.ui.railWidth";
export const RAIL_COLLAPSED_KEY = "acornd.ui.railCollapsed";
export const RAIL_MIN = 200;
export const RAIL_MAX = 480;

function readJson(key: string): unknown {
	try {
		const raw = window.localStorage.getItem(key);
		return raw === null ? undefined : JSON.parse(raw);
	} catch {
		return undefined;
	}
}

function writeJson(key: string, value: unknown): void {
	try {
		window.localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Storage can be blocked; the in-memory choice still drives this page.
	}
}

export function readThemeChoice(): ThemeChoice {
	const value = readJson(THEME_KEY);
	return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function systemTheme(): "light" | "dark" {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "dark";
	return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function queryThemeChoice(search: string): "light" | "dark" | undefined {
	const value = new URLSearchParams(search).get("theme");
	return value === "light" || value === "dark" ? value : undefined;
}

export function readRailWidth(): number | undefined {
	const value = readJson(RAIL_WIDTH_KEY);
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function readRailCollapsed(): boolean {
	return readJson(RAIL_COLLAPSED_KEY) === true;
}

export interface ThemePreference {
	theme: "light" | "dark";
	themeChoice: ThemeChoice;
	setThemeChoice: (choice: ThemeChoice) => void;
	toggleTheme: () => void;
}

export function useThemePreference(): ThemePreference {
	const query =
		typeof window === "undefined" ? undefined : queryThemeChoice(window.location.search);
	const [choice, setChoice] = useState<ThemeChoice>(() => query ?? readThemeChoice());
	const [system, setSystem] = useState<"light" | "dark">(systemTheme);
	const theme = choice === "system" ? system : choice;

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		const follow = (): void => setSystem(media.matches ? "dark" : "light");
		if (typeof media.addEventListener === "function") {
			media.addEventListener("change", follow);
			return () => media.removeEventListener("change", follow);
		}
		media.addListener(follow);
		return () => media.removeListener(follow);
	}, []);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	const setThemeChoice = useCallback((next: ThemeChoice) => {
		setChoice(next);
		writeJson(THEME_KEY, next);
	}, []);

	const toggleTheme = useCallback(() => {
		setChoice((current) => {
			const effective = current === "system" ? systemTheme() : current;
			const next: ThemeChoice = effective === "dark" ? "light" : "dark";
			writeJson(THEME_KEY, next);
			return next;
		});
	}, []);

	return { theme, themeChoice: choice, setThemeChoice, toggleTheme };
}

export interface RailPreferences {
	railWidth: number | undefined;
	railCollapsed: boolean;
	setRailWidth: (width: number) => void;
	toggleRail: () => void;
}

export function useRailPreferences(): RailPreferences {
	const [railWidth, setRailWidthState] = useState<number | undefined>(readRailWidth);
	const [railCollapsed, setRailCollapsed] = useState<boolean>(readRailCollapsed);

	const setRailWidth = useCallback((width: number) => {
		const clamped = Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(width)));
		setRailWidthState(clamped);
		writeJson(RAIL_WIDTH_KEY, clamped);
	}, []);

	const toggleRail = useCallback(() => {
		setRailCollapsed((current) => {
			const next = !current;
			writeJson(RAIL_COLLAPSED_KEY, next);
			return next;
		});
	}, []);

	return { railWidth, railCollapsed, setRailWidth, toggleRail };
}
