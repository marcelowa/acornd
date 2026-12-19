import { useEffect, useState } from "react";

const ACTIVE_WORKSPACE_KEY = "acornd.ui.workspace";
const SWITCH_WORKSPACE_KEY = "acornd.ui.workspaceSwitch";
const WORKSPACE_CHANGED_EVENT = "acornd:workspace-changed";
const WORKSPACE_SWITCH_EVENT = "acornd:workspace-switch";

export function readStoredWorkspace(): string {
	try {
		const raw = window.localStorage.getItem(ACTIVE_WORKSPACE_KEY);
		if (raw === null) return "";
		const value: unknown = JSON.parse(raw);
		return typeof value === "string" ? value.trim() : "";
	} catch {
		return "";
	}
}

export function readActiveWorkspace(): string {
	if (typeof window !== "undefined") {
		const query = new URLSearchParams(window.location.search).get("workspace");
		if (query !== null && query.trim() !== "") return query.trim();
	}
	const stored = readStoredWorkspace();
	return stored === "" ? "personal" : stored;
}

export function rememberActiveWorkspace(name: string): void {
	const value = name.trim();
	if (value === "" || typeof window === "undefined") return;
	if (readStoredWorkspace() === value) return;
	try {
		window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, JSON.stringify(value));
	} catch {
		// Storage can be blocked; the active window still knows its workspace.
	}
	window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
}

export function requestWorkspaceSwitch(name: string): void {
	const value = name.trim();
	if (value === "" || typeof window === "undefined") return;
	rememberActiveWorkspace(value);
	try {
		window.localStorage.setItem(
			SWITCH_WORKSPACE_KEY,
			JSON.stringify({ name: value, at: Date.now() }),
		);
	} catch {
		// The same-window event below still asks the console to switch.
	}
	window.dispatchEvent(new CustomEvent<string>(WORKSPACE_SWITCH_EVENT, { detail: value }));
}

export function latestWorkspaceSwitch(): string | undefined {
	try {
		const raw = window.localStorage.getItem(SWITCH_WORKSPACE_KEY);
		if (raw === null) return undefined;
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null) return undefined;
		const name = (value as { name?: unknown }).name;
		return typeof name === "string" && name !== "" ? name : undefined;
	} catch {
		return undefined;
	}
}

export function onWorkspaceSwitch(handler: (name: string) => void): () => void {
	if (typeof window === "undefined") return () => {};
	const sameWindow = (event: Event): void => {
		const name = (event as CustomEvent<unknown>).detail;
		if (typeof name === "string" && name !== "") handler(name);
	};
	const otherWindow = (event: StorageEvent): void => {
		if (event.key !== SWITCH_WORKSPACE_KEY || event.newValue === null) return;
		const name = latestWorkspaceSwitch();
		if (name !== undefined) handler(name);
	};
	window.addEventListener(WORKSPACE_SWITCH_EVENT, sameWindow);
	window.addEventListener("storage", otherWindow);
	return () => {
		window.removeEventListener(WORKSPACE_SWITCH_EVENT, sameWindow);
		window.removeEventListener("storage", otherWindow);
	};
}

export function useActiveWorkspace(initial?: string | undefined): string {
	const [workspace, setWorkspace] = useState(() =>
		initial !== undefined && initial !== "" ? initial : readActiveWorkspace(),
	);
	useEffect(() => {
		if (initial !== undefined && initial !== "") {
			setWorkspace(initial);
			return;
		}
		const refresh = (): void => setWorkspace(readActiveWorkspace());
		const onStorage = (event: StorageEvent): void => {
			if (event.key === ACTIVE_WORKSPACE_KEY) refresh();
		};
		window.addEventListener(WORKSPACE_CHANGED_EVENT, refresh);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(WORKSPACE_CHANGED_EVENT, refresh);
			window.removeEventListener("storage", onStorage);
		};
	}, [initial]);
	return workspace;
}

export function useSettingsWorkspace(initial?: string | undefined): string {
	return useActiveWorkspace(initial);
}
