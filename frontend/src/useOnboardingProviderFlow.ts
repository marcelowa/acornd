import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type { ProviderAuthPayload, ProviderAuthType, ProviderInfo } from "./bridge";
import {
	authFlowAnswerFailed,
	authFlowAnswered,
	authFlowStarted,
	foldAuthEvent,
	parseProviderCatalog,
	rememberAuthEvent,
	takeAuthEvents,
	type AuthFlow,
	type AuthWaiting,
} from "./providerData";

const WORKSPACE = "personal";

export interface OnboardingProviderFlow {
	providers: ProviderInfo[];
	loading: boolean;
	error: string | null;
	actionError: string | null;
	authFlow: AuthFlow | undefined;
	authError: string | null;
	authStreamError: string | null;
	reload: (initial?: boolean) => Promise<void>;
	startLogin: (provider: ProviderInfo, method: ProviderAuthType) => Promise<void>;
	answerPrompt: (value: string, cancelled?: boolean) => Promise<void>;
	cancelLogin: () => Promise<void>;
	closeLogin: () => void;
	openUrl: (url: string) => Promise<void>;
}

export function useOnboardingProviderFlow(): OnboardingProviderFlow {
	const [providers, setProviders] = useState<ProviderInfo[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [authFlow, setAuthFlow] = useState<AuthFlow | undefined>(undefined);
	const [authError, setAuthError] = useState<string | null>(null);
	const [authStreamError, setAuthStreamError] = useState<string | null>(null);
	const requestRef = useRef(0);
	const authIdRef = useRef<string | undefined>(undefined);
	const authFlowRef = useRef<AuthFlow | undefined>(undefined);
	const authWaitingRef = useRef<AuthWaiting>(new Map());
	const authReadyRef = useRef<Promise<void>>(Promise.resolve());
	const authSubscribeErrorRef = useRef<string | null>(null);

	const applyFlow = useCallback(
		(updater: (current: AuthFlow | undefined) => AuthFlow | undefined): void => {
			setAuthFlow((current) => {
				const next = updater(current);
				authFlowRef.current = next;
				return next;
			});
		},
		[],
	);

	const reload = useCallback(async (initial = false): Promise<void> => {
		const request = ++requestRef.current;
		if (initial) setLoading(true);
		setError(null);
		try {
			const raw = await desktopBridge().providerCatalog(WORKSPACE);
			if (request !== requestRef.current) return;
			setProviders(parseProviderCatalog(raw));
		} catch (caught) {
			if (request !== requestRef.current) return;
			setError(errorSentence(caught));
		} finally {
			if (initial && request === requestRef.current) setLoading(false);
		}
	}, []);

	useEffect(() => {
		setProviders([]);
		setError(null);
		setActionError(null);
		setAuthFlow(undefined);
		authFlowRef.current = undefined;
		setAuthError(null);
		setAuthStreamError(null);
		void reload(true);
		return () => {
			requestRef.current += 1;
		};
	}, [reload]);

	const receivePayload = useCallback(
		(payload: ProviderAuthPayload) => {
			if (payload.workspace !== WORKSPACE) return;
			if (payload.kind === "error") {
				const activeId = authIdRef.current;
				if (activeId !== undefined) {
					applyFlow((current) =>
						current?.authId === activeId
							? foldAuthEvent(current, { kind: "error", message: payload.message })
							: current,
					);
				} else {
					setAuthStreamError(payload.message);
				}
				return;
			}
			const { authId, event } = payload;
			if (authIdRef.current !== authId) {
				rememberAuthEvent(authWaitingRef.current, authId, event);
				return;
			}
			setAuthError(null);
			const active = authFlowRef.current;
			applyFlow((current) =>
				current?.authId === authId ? foldAuthEvent(current, event) : current,
			);
			if (event.kind === "done") {
				const providerId = event.providerId || active?.provider.id;
				const method = active?.method;
				if (providerId !== undefined && providerId !== "") {
					setProviders((list) =>
						list.map((provider) =>
							provider.id === providerId
								? {
										...provider,
										authenticated: true,
										...(method === undefined ? {} : { authType: method }),
									}
								: provider,
						),
					);
				}
				void reload(false);
			}
		},
		[applyFlow, reload],
	);

	useEffect(() => {
		let cancelled = false;
		let dispose: (() => Promise<void> | void) | undefined;
		authSubscribeErrorRef.current = null;
		setAuthStreamError(null);
		const ready = desktopBridge()
			.subscribeProviderAuth(WORKSPACE, receivePayload)
			.then(
				(unsubscribe) => {
					if (cancelled) {
						void Promise.resolve(unsubscribe()).catch(() => undefined);
						return;
					}
					dispose = unsubscribe;
				},
				(caught: unknown) => {
					if (cancelled) return;
					const message = errorSentence(caught);
					authSubscribeErrorRef.current = message;
					setAuthStreamError(message);
				},
			);
		authReadyRef.current = ready.then(() => undefined);
		return () => {
			cancelled = true;
			authIdRef.current = undefined;
			authFlowRef.current = undefined;
			authSubscribeErrorRef.current = null;
			const active = dispose;
			dispose = undefined;
			if (active !== undefined) {
				void Promise.resolve(active()).catch(() => undefined);
			}
			authReadyRef.current = Promise.resolve();
		};
	}, [receivePayload]);

	const startLogin = useCallback(
		async (provider: ProviderInfo, method: ProviderAuthType): Promise<void> => {
			setAuthError(null);
			setActionError(null);
			await authReadyRef.current;
			if (authSubscribeErrorRef.current !== null) {
				throw new Error(authSubscribeErrorRef.current);
			}
			const authId = await desktopBridge().startProviderLogin(WORKSPACE, provider.id, method);
			authIdRef.current = authId;
			const waiting = takeAuthEvents(authWaitingRef.current, authId);
			const started = authFlowStarted(authId, provider, method, waiting);
			authFlowRef.current = started;
			setAuthFlow(started);
			if (waiting.some((event) => event.kind === "done")) {
				void reload(false);
			}
		},
		[reload],
	);

	const answerPrompt = useCallback(
		async (value: string, cancelled = false): Promise<void> => {
			const flow = authFlowRef.current;
			if (flow === undefined || flow.prompt === undefined) return;
			const { authId, prompt } = flow;
			setAuthError(null);
			applyFlow((current) =>
				current?.authId === authId && current.prompt?.promptId === prompt.promptId
					? { ...current, answering: true }
					: current,
			);
			try {
				await desktopBridge().answerProviderAuth(
					WORKSPACE,
					authId,
					prompt.promptId,
					value,
					cancelled,
				);
				applyFlow((current) =>
					current?.authId === authId
						? authFlowAnswered(current, prompt.promptId)
						: current,
				);
			} catch (caught) {
				const message = errorSentence(caught);
				setAuthError(message);
				applyFlow((current) =>
					current?.authId === authId
						? authFlowAnswerFailed(current, prompt.promptId)
						: current,
				);
			}
		},
		[applyFlow],
	);

	const cancelLogin = useCallback(async (): Promise<void> => {
		const id = authIdRef.current ?? authFlowRef.current?.authId;
		authIdRef.current = undefined;
		if (id !== undefined) authWaitingRef.current.delete(id);
		authFlowRef.current = undefined;
		setAuthFlow(undefined);
		setAuthError(null);
		if (id === undefined) return;
		try {
			await desktopBridge().cancelProviderAuth(WORKSPACE, id);
		} catch (caught) {
			setActionError(errorSentence(caught));
		}
	}, []);

	const closeLogin = useCallback((): void => {
		authIdRef.current = undefined;
		authFlowRef.current = undefined;
		setAuthFlow(undefined);
		setAuthError(null);
	}, []);

	const openUrl = useCallback(async (url: string): Promise<void> => {
		setActionError(null);
		try {
			await desktopBridge().openUrl(url);
		} catch (caught) {
			setActionError(errorSentence(caught));
		}
	}, []);

	return {
		providers,
		loading,
		error,
		actionError,
		authFlow,
		authError,
		authStreamError,
		reload,
		startLogin,
		answerPrompt,
		cancelLogin,
		closeLogin,
		openUrl,
	};
}
