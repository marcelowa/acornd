import { errorCode, errorStatus, type AppBridge, type SessionInfo } from "./bridgeContract";

export interface StepUpPromptState {
	open: boolean;
	busy: boolean;
	error: string | undefined;
	passkey: boolean;
}

interface StepUpWaiter {
	resolve: () => void;
	reject: (error: unknown) => void;
}

interface StepUpVerifiers {
	password: (password: string) => Promise<SessionInfo>;
	passkey?: (() => Promise<SessionInfo>) | undefined;
}

let promptState: StepUpPromptState = {
	open: false,
	busy: false,
	error: undefined,
	passkey: false,
};
let waiters: StepUpWaiter[] = [];
let verifiers: StepUpVerifiers | null = null;
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of [...listeners]) listener();
}

function messageOf(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	if (typeof error === "object" && error !== null) {
		const record = error as Record<string, unknown>;
		if (typeof record.message === "string") return record.message;
		if (typeof record.error === "string") return record.error;
	}
	return String(error);
}

export function subscribeStepUp(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function stepUpSnapshot(): StepUpPromptState {
	return promptState;
}

export function isStepUpRequired(error: unknown): boolean {
	return errorCode(error) === "step_up_required" && errorStatus(error) === 403;
}

export function requestStepUp(
	verifyPassword: (password: string) => Promise<SessionInfo>,
	verifyPasskey?: (() => Promise<SessionInfo>) | undefined,
): Promise<void> {
	if (verifiers === null) {
		verifiers = {
			password: verifyPassword,
			...(verifyPasskey === undefined ? {} : { passkey: verifyPasskey }),
		};
	}
	if (!promptState.open) {
		promptState = {
			open: true,
			busy: false,
			error: undefined,
			passkey: verifyPasskey !== undefined,
		};
		emit();
	}
	return new Promise((resolve, reject) => {
		waiters.push({ resolve, reject });
	});
}

async function finishStepUp(verify: () => Promise<SessionInfo>): Promise<void> {
	if (!promptState.open || promptState.busy) return;
	promptState = { ...promptState, busy: true, error: undefined };
	emit();
	try {
		await verify();
		const settled = waiters;
		waiters = [];
		verifiers = null;
		promptState = { open: false, busy: false, error: undefined, passkey: false };
		emit();
		for (const waiter of settled) waiter.resolve();
	} catch (caught) {
		promptState = { ...promptState, busy: false, error: messageOf(caught) };
		emit();
	}
}

export async function submitStepUp(password: string): Promise<void> {
	if (!promptState.open || promptState.busy || verifiers === null) return;
	const verify = verifiers.password;
	await finishStepUp(() => verify(password));
}

export async function submitStepUpPasskey(): Promise<void> {
	if (!promptState.open || promptState.busy || verifiers?.passkey === undefined) return;
	const verify = verifiers.passkey;
	await finishStepUp(verify);
}

export function cancelStepUp(): void {
	if (!promptState.open || promptState.busy) return;
	const settled = waiters;
	waiters = [];
	verifiers = null;
	promptState = { open: false, busy: false, error: undefined, passkey: false };
	emit();
	const cancelled = new Error("that action was cancelled");
	cancelled.name = "StepUpCancelledError";
	for (const waiter of settled) waiter.reject(cancelled);
}

const SYNC_OR_SUBSCRIPTION_METHODS = new Set([
	"verifySession",
	"verifySessionPasskey",
	"passkeysAvailable",
	"layoutMode",
	"onInputCapabilitiesChange",
	"onLayoutChange",
]);

/**
 * Wrap every bridge action so a sensitive route's 403 step_up_required opens the shared prompt
 * and retries the same call once after a successful verify. A normal action never sees this
 * path; verification itself bypasses the wrapper so a wrong password cannot reopen the prompt.
 */
export function withStepUp(bridge: AppBridge): AppBridge {
	return new Proxy(bridge, {
		get(target, property, receiver) {
			const value: unknown = Reflect.get(target, property, receiver);
			if (typeof value !== "function") return value;
			if (
				typeof property !== "string" ||
				SYNC_OR_SUBSCRIPTION_METHODS.has(property) ||
				property.startsWith("on")
			) {
				return value.bind(target);
			}
			const call = value as (...args: unknown[]) => unknown;
			return async (...args: unknown[]): Promise<unknown> => {
				try {
					return await call.apply(target, args);
				} catch (caught) {
					if (!isStepUpRequired(caught)) throw caught;
					const verifyPasskey =
						typeof target.verifySessionPasskey === "function"
							? () => target.verifySessionPasskey()
							: undefined;
					await requestStepUp(
						(password) => target.verifySession(password),
						verifyPasskey,
					);
					return await call.apply(target, args);
				}
			};
		},
	});
}
