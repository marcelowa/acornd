import { BridgeError, GATEWAY_DOWN_CODE, GATEWAY_DOWN_MESSAGE } from "./bridgeContract";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/**
 * Core shell methods encode the gateway's step-up refusal as JSON {"error","status","message"}
 * inside their error string. Rebuild it as a BridgeError so views call errorCode/errorStatus
 * just as they do on the web bridge. Every other Tauri error keeps its original value.
 */
function structuredInvokeError(error: unknown): unknown {
	const text =
		typeof error === "string"
			? error.trim()
			: error instanceof Error
				? error.message.trim()
				: undefined;
	if (text !== undefined && text.startsWith("{")) {
		try {
			const parsed: unknown = JSON.parse(text);
			if (
				isRecord(parsed) &&
				typeof parsed.error === "string" &&
				typeof parsed.message === "string" &&
				typeof parsed.status === "number"
			) {
				return new BridgeError(parsed.message, {
					code: parsed.error,
					status: parsed.status,
				});
			}
		} catch {
			// A plain sentence is not an encoded refusal.
		}
	}
	if (text === GATEWAY_DOWN_MESSAGE || text?.startsWith("gateway request failed:") === true) {
		return new BridgeError(GATEWAY_DOWN_MESSAGE, { code: GATEWAY_DOWN_CODE });
	}
	if (
		isRecord(error) &&
		typeof error.error === "string" &&
		typeof error.message === "string" &&
		typeof error.status === "number"
	) {
		return new BridgeError(error.message, {
			code: error.error,
			status: error.status,
		});
	}
	return error;
}

export async function tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
	const { invoke } = await import("@tauri-apps/api/core");
	try {
		return await invoke<T>(command, args);
	} catch (error) {
		throw structuredInvokeError(error);
	}
}

export async function tauriListen<T>(
	event: string,
	handler: (payload: T) => void,
): Promise<() => void> {
	const { listen } = await import("@tauri-apps/api/event");
	const unlisten = await listen<T>(event, (item) => handler(item.payload));
	return () => {
		unlisten();
	};
}
