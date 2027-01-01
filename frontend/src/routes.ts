import type { AppBridge, WindowName } from "./bridgeContract";

export type RouteTarget =
	| { kind: "console"; workspace?: string | undefined; conversation?: string | undefined }
	| { kind: "sessions" }
	| { kind: "inspector" }
	| {
			kind: "settings";
			pane?: string | undefined;
			/** One provider's screen under the models pane; compact only. */
			provider?: string | undefined;
			workspace?: string | undefined;
	  }
	| { kind: "workspaces" }
	| { kind: "workspace"; workspace: string }
	| { kind: "runs" }
	| { kind: "gateways" }
	| { kind: "update"; tag?: string | undefined }
	| { kind: "onboarding"; step?: string | undefined };

function decodeSegment(value: string): string | null {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
}

export function routeTargetToPath(target: RouteTarget): string {
	switch (target.kind) {
		case "console": {
			const workspace = target.workspace ?? "";
			const conversation = target.conversation ?? "";
			if (workspace !== "" && conversation !== "") {
				return `/c/${encodeURIComponent(workspace)}/${encodeURIComponent(conversation)}`;
			}
			if (workspace !== "") return `/c/${encodeURIComponent(workspace)}`;
			if (conversation !== "") {
				return `/c?conversation=${encodeURIComponent(conversation)}`;
			}
			return "/c";
		}
		case "sessions":
			return "/sessions";
		case "inspector":
			return "/inspector";
		case "settings": {
			let pane =
				target.pane !== undefined && target.pane !== ""
					? `/settings/${encodeURIComponent(target.pane)}`
					: "/settings";
			if (target.pane === "models" && target.provider !== undefined) {
				pane += `/${encodeURIComponent(target.provider)}`;
			}
			return target.workspace !== undefined && target.workspace !== ""
				? `${pane}?workspace=${encodeURIComponent(target.workspace)}`
				: pane;
		}
		case "workspaces":
			return "/workspaces";
		case "workspace":
			return `/w/${encodeURIComponent(target.workspace)}`;
		case "runs":
			return "/runs";
		case "gateways":
			return "/gateways";
		case "update":
			return target.tag !== undefined && target.tag !== ""
				? `/update/${encodeURIComponent(target.tag)}`
				: "/update";
		case "onboarding":
			return target.step !== undefined && target.step !== ""
				? `/setup/${encodeURIComponent(target.step)}`
				: "/setup";
		default: {
			const unreachable: never = target;
			return unreachable;
		}
	}
}

export function withBasePath(base: string, path: string): string {
	const prefix = base === "" || base === "/" ? "/" : `${base.replace(/\/+$/, "")}/`;
	if (path === "" || path === "/") return prefix;
	return `${prefix}${path.replace(/^\/+/, "")}`;
}

export function withoutBasePath(pathname: string, base: string): string {
	const prefix = base === "" || base === "/" ? "" : base.replace(/\/+$/, "");
	if (prefix === "") return pathname === "" ? "/" : pathname;
	if (pathname === prefix) return "/";
	if (pathname.startsWith(`${prefix}/`)) {
		const rest = pathname.slice(prefix.length);
		return rest === "" ? "/" : rest;
	}
	return pathname === "" ? "/" : pathname;
}

export function routeTargetToWindow(target: RouteTarget): WindowName | null {
	switch (target.kind) {
		case "console":
		case "sessions":
		case "inspector":
			return null;
		case "settings":
			return "settings";
		case "workspaces":
		case "workspace":
			return "workspaces";
		case "runs":
			return "runs";
		case "gateways":
			return "gateways";
		case "update":
			return null;
		case "onboarding":
			return "onboarding";
		default: {
			const unreachable: never = target;
			return unreachable;
		}
	}
}

function consoleTarget(workspace: string, conversation: string): RouteTarget {
	const target: Extract<RouteTarget, { kind: "console" }> = { kind: "console" };
	if (workspace !== "") target.workspace = workspace;
	if (conversation !== "") target.conversation = conversation;
	return target;
}

export function routeFromDeepLink(input: string): RouteTarget | null {
	const text = input.trim();
	if (text === "") return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return parseRouteTarget(text);
	}
	if (url.protocol === "http:" || url.protocol === "https:") {
		return parseRouteTarget(`${url.pathname}${url.search}`);
	}
	if (url.protocol !== "acornd:") {
		return parseRouteTarget(`${url.pathname}${url.search}`);
	}
	const embedded =
		url.searchParams.get("route") ?? url.searchParams.get("url") ?? url.searchParams.get("to");
	if (embedded !== null && embedded.trim() !== "") return routeFromDeepLink(embedded);
	const path = url.pathname.replace(/\/+$/, "") || "/";
	const host = url.hostname;
	const knownPath =
		/^\/(c|w|sessions|inspector|settings|workspaces|runs|gateways|update|setup)(\/|$)/.test(
			path,
		);
	const combined =
		path === "/"
			? host !== ""
				? `/${host}`
				: "/"
			: host !== "" && host !== "open" && !knownPath
				? `/${host}${path}`
				: path;
	return parseRouteTarget(`${combined}${url.search}`);
}

export function parseRouteTarget(input: string | URL): RouteTarget | null {
	let url: URL;
	if (input instanceof URL) {
		url = input;
	} else {
		const text = input.trim();
		if (text === "") return null;
		try {
			url = new URL(text, "http://acornd.local");
		} catch {
			return null;
		}
	}
	const path = url.pathname.replace(/\/+$/, "") || "/";
	if (path === "/" || path === "/c") {
		if (path === "/c") {
			const workspace = url.searchParams.get("workspace") ?? "";
			const conversation = url.searchParams.get("conversation") ?? "";
			if (workspace !== "" || conversation !== "") {
				return consoleTarget(workspace, conversation);
			}
		}
		return { kind: "console" };
	}
	const decoded: string[] = [];
	for (const part of path.slice(1).split("/")) {
		const segment = decodeSegment(part);
		if (segment === null) return null;
		decoded.push(segment);
	}
	const first = decoded[0];
	if (first === undefined) return null;
	const second = decoded[1];
	const third = decoded[2];
	switch (first) {
		case "c":
			return decoded.length > 3 ? null : consoleTarget(second ?? "", third ?? "");
		case "w":
			return second !== undefined && second !== "" && third === undefined
				? { kind: "workspace", workspace: second }
				: null;
		case "sessions":
			return second === undefined ? { kind: "sessions" } : null;
		case "inspector":
			return second === undefined ? { kind: "inspector" } : null;
		case "settings": {
			if (decoded.length > 3 || (third !== undefined && second !== "models")) return null;
			const workspace = url.searchParams.get("workspace") ?? "";
			const target: Extract<RouteTarget, { kind: "settings" }> = { kind: "settings" };
			if (second !== undefined && second !== "") target.pane = second;
			if (third !== undefined && third !== "") target.provider = third;
			if (workspace !== "") target.workspace = workspace;
			return target;
		}
		case "workspaces":
			return second === undefined ? { kind: "workspaces" } : null;
		case "runs":
			return second === undefined ? { kind: "runs" } : null;
		case "gateways":
			return second === undefined ? { kind: "gateways" } : null;
		case "update":
			return second === undefined
				? third === undefined
					? { kind: "update" }
					: null
				: third === undefined
					? { kind: "update", tag: second }
					: null;
		case "setup":
			if (second !== undefined && third !== undefined) return null;
			return second !== undefined && second !== ""
				? { kind: "onboarding", step: second }
				: { kind: "onboarding" };
		default:
			return null;
	}
}

export interface NavigationHost {
	open(target: RouteTarget): Promise<void>;
	back(): Promise<void>;
	current(): RouteTarget | null;
}

export function createDesktopNavigationHost(bridge: Pick<AppBridge, "openWindow">): NavigationHost {
	let current: RouteTarget | null = null;
	return {
		async open(target: RouteTarget): Promise<void> {
			current = target;
			const windowName = routeTargetToWindow(target);
			if (windowName !== null) await bridge.openWindow(windowName);
		},
		async back(): Promise<void> {
			// Native desktop windows keep their own history; there is no shared stack to pop.
		},
		current(): RouteTarget | null {
			return current;
		},
	};
}
