import type { SupportBundleReceipt } from "./bridgeContract";
import { parseRouteTarget, routeTargetToPath, type RouteTarget } from "./routes";

const ROUTE_KEY = "acornd.ui.route";
const SESSION_KEY = "acornd.ui.sessions";
const WORKSPACE_KEY = "acornd.ui.workspaces";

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
		// Storage can be blocked; in-memory state still drives this page.
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export function readStoredRoute(gatewayId?: string): RouteTarget | null {
	const value = readJson(ROUTE_KEY);
	if (!isRecord(value)) return null;
	if (gatewayId !== undefined && gatewayId !== "") {
		if (typeof value.gatewayId !== "string" || value.gatewayId !== gatewayId) return null;
	}
	if (typeof value.path !== "string") return null;
	return parseRouteTarget(value.path);
}

export function rememberRoute(target: RouteTarget, gatewayId?: string): void {
	writeJson(ROUTE_KEY, {
		...(gatewayId !== undefined && gatewayId !== "" ? { gatewayId } : {}),
		path: routeTargetToPath(target),
	});
}

function sessionKey(gatewayId: string, workspace: string): string {
	return `${gatewayId}\u0000${workspace}`;
}

export function readStoredSession(gatewayId: string, workspace: string): string | undefined {
	const value = readJson(SESSION_KEY);
	if (!isRecord(value)) return undefined;
	const found = value[sessionKey(gatewayId, workspace)];
	return typeof found === "string" && found !== "" ? found : undefined;
}

export function rememberSession(gatewayId: string, workspace: string, conversation: string): void {
	if (gatewayId === "" || workspace === "" || conversation === "") return;
	const value = readJson(SESSION_KEY);
	const record = isRecord(value) ? { ...value } : {};
	const key = sessionKey(gatewayId, workspace);
	if (record[key] === conversation) return;
	record[key] = conversation;
	writeJson(SESSION_KEY, record);
}

export function readStoredWorkspaceForGateway(gatewayId: string): string {
	const value = readJson(WORKSPACE_KEY);
	if (!isRecord(value)) return "";
	const found = value[gatewayId];
	return typeof found === "string" && found.trim() !== "" ? found.trim() : "";
}

export function rememberWorkspaceForGateway(gatewayId: string, workspace: string): void {
	const name = workspace.trim();
	if (gatewayId === "" || name === "") return;
	const value = readJson(WORKSPACE_KEY);
	const record = isRecord(value) ? { ...value } : {};
	if (record[gatewayId] === name) return;
	record[gatewayId] = name;
	writeJson(WORKSPACE_KEY, record);
}

export function supportReceiptLabel(
	receipt: SupportBundleReceipt,
	options: { webHost: boolean },
): string {
	if (receipt.kind === "shared") return "Shared bundle";
	if (options.webHost) return `Downloaded ${receipt.path ?? ""}`;
	return `Saved to ${receipt.path ?? ""}`;
}
