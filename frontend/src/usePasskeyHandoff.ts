import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type { PasskeyHandoffRequest } from "./bridge";

/** Poll while the person signs in and approves in the system browser. */
const POLL_INTERVAL_MS = 1200;

export interface PasskeyHandoff {
	busy: boolean;
	waiting: boolean;
	error: string | null;
	start(input: PasskeyHandoffRequest): Promise<void>;
	cancel(): Promise<void>;
	clearError(): void;
}

export function usePasskeyHandoff(
	onConnected: (id: string) => void,
	pollIntervalMs = POLL_INTERVAL_MS,
): PasskeyHandoff {
	const [waiting, setWaiting] = useState(false);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const activeRef = useRef<string | null>(null);
	const startingRef = useRef(false);
	const timerRef = useRef<number | undefined>(undefined);
	const aliveRef = useRef(true);
	const onConnectedRef = useRef(onConnected);
	onConnectedRef.current = onConnected;

	const clearTimer = useCallback((): void => {
		if (timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
	}, []);

	const start = useCallback(
		async (input: PasskeyHandoffRequest): Promise<void> => {
			if (startingRef.current || activeRef.current !== null) return;
			startingRef.current = true;
			setStarting(true);
			setError(null);
			let handoffId: string;
			try {
				const begun = await desktopBridge().gateways.passkeyBegin(input);
				handoffId = begun.id;
			} catch (caught) {
				startingRef.current = false;
				if (aliveRef.current) {
					setStarting(false);
					setError(errorSentence(caught));
				}
				return;
			}
			startingRef.current = false;
			if (!aliveRef.current) {
				void desktopBridge()
					.gateways.passkeyCancel(handoffId)
					.catch(() => undefined);
				return;
			}
			activeRef.current = handoffId;
			setStarting(false);
			setWaiting(true);

			const poll = async (id: string): Promise<void> => {
				if (!aliveRef.current || activeRef.current !== id) return;
				try {
					const result = await desktopBridge().gateways.passkeyPoll(id);
					if (!aliveRef.current || activeRef.current !== id) return;
					if (result.status === "pending") {
						timerRef.current = window.setTimeout(() => {
							void poll(id);
						}, pollIntervalMs);
						return;
					}
					activeRef.current = null;
					clearTimer();
					setWaiting(false);
					if (result.status === "cancelled") {
						setError("the browser sign-in was cancelled: try again");
						return;
					}
					onConnectedRef.current(result.gateway.id);
				} catch (caught) {
					if (!aliveRef.current || activeRef.current !== id) return;
					activeRef.current = null;
					clearTimer();
					setWaiting(false);
					setError(errorSentence(caught));
				}
			};
			void poll(handoffId);
		},
		[clearTimer, pollIntervalMs],
	);

	const cancel = useCallback(async (): Promise<void> => {
		const id = activeRef.current;
		activeRef.current = null;
		startingRef.current = false;
		clearTimer();
		setWaiting(false);
		setStarting(false);
		setError(null);
		if (id === null) return;
		try {
			await desktopBridge().gateways.passkeyCancel(id);
		} catch (caught) {
			if (aliveRef.current) setError(errorSentence(caught));
		}
	}, [clearTimer]);

	const clearError = useCallback((): void => {
		setError(null);
	}, []);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			clearTimer();
			const id = activeRef.current;
			activeRef.current = null;
			if (id !== null) {
				void desktopBridge()
					.gateways.passkeyCancel(id)
					.catch(() => undefined);
			}
		};
	}, [clearTimer]);

	return {
		busy: starting || waiting,
		waiting,
		error,
		start,
		cancel,
		clearError,
	};
}
