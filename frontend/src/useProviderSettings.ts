import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "./bridge";
import type { DefaultsState, ProviderAuthPayload, ProviderAuthType, ProviderInfo } from "./bridge";
import { parseDefaultsState } from "./slice8Data";
import {
	authFlowAnswerFailed,
	authFlowAnswered,
	authFlowStarted,
	foldAuthEvent,
	parseInstallSettingsState,
	parseProviderAllowlist,
	parseProviderCatalog,
	rememberAuthEvent,
	takeAuthEvents,
	type AuthFlow,
	type AuthWaiting,
	type InstallSettingsState,
} from "./providerData";

export interface ProviderSettings {
	workspace: string;
	loading: boolean;
	error: string | null;
	actionError: string | null;
	providers: ProviderInfo[];
	allowlist: Record<string, string[]>;
	state: InstallSettingsState | null;
	defaultsState: DefaultsState | null;
	authFlow: AuthFlow | undefined;
	authError: string | null;
	authStreamError: string | null;
	refreshAll: (initial?: boolean) => Promise<void>;
	refreshProviders: () => Promise<void>;
	logoutProvider: (providerId: string) => Promise<void>;
	setAllowlist: (providerId: string, models: string[]) => Promise<void>;
	setAllowlistMany: (updates: { provider: string; models: string[] }[]) => Promise<void>;
	startLogin: (provider: ProviderInfo, method: ProviderAuthType) => Promise<void>;
	answerPrompt: (value: string, cancelled?: boolean) => Promise<void>;
	cancelLogin: () => Promise<void>;
	closeLogin: () => void;
	setDefaultModel: (provider: string, modelId: string) => Promise<void>;
	setDefaultThinking: (level: string) => Promise<void>;
	setDefaultAgent: (definition: string) => Promise<void>;
	setWorkspaceDefaultModel: (provider: string, modelId: string) => Promise<void>;
	setWorkspaceDefaultThinking: (level: string) => Promise<void>;
	setWorkspaceDefaultAgent: (definition: string) => Promise<void>;
	openUrl: (url: string) => Promise<void>;
	clearActionError: () => void;
}

export function useProviderSettings(
	enabled: boolean,
	gatewayId: string | undefined,
	workspace: string,
): ProviderSettings {
	const [providers, setProviders] = useState<ProviderInfo[]>([]);
	const [allowlist, setAllowlistState] = useState<Record<string, string[]>>({});
	const [state, setState] = useState<InstallSettingsState | null>(null);
	const [defaultsState, setDefaultsState] = useState<DefaultsState | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [authFlow, setAuthFlow] = useState<AuthFlow | undefined>(undefined);
	const [authError, setAuthError] = useState<string | null>(null);
	const [authStreamError, setAuthStreamError] = useState<string | null>(null);
	const requestRef = useRef(0);
	const generationRef = useRef(0);
	const authIdRef = useRef<string | undefined>(undefined);
	const authWaitingRef = useRef<AuthWaiting>(new Map());
	const authReadyRef = useRef<Promise<void>>(Promise.resolve());
	const authSubscribeErrorRef = useRef<string | null>(null);
	const authFlowRef = useRef<AuthFlow | undefined>(undefined);
	authFlowRef.current = authFlow;
	const reloadRef = useRef<(initial?: boolean) => Promise<void>>(async () => {});

	const reloadAll = useCallback(
		async (initial = false): Promise<void> => {
			if (!enabled) return;
			const request = ++requestRef.current;
			if (initial) setLoading(true);
			setError(null);
			try {
				const [catalogRaw, allowlistRaw, stateRaw] = await Promise.all([
					desktopBridge().providerCatalog(workspace),
					desktopBridge().providerAllowlist(),
					desktopBridge().loadWorkspace(workspace),
				]);
				if (request !== requestRef.current) return;
				setProviders(parseProviderCatalog(catalogRaw));
				setAllowlistState(parseProviderAllowlist(allowlistRaw));
				setState(parseInstallSettingsState(stateRaw));
				setDefaultsState(parseDefaultsState(stateRaw));
			} catch (caught) {
				if (request !== requestRef.current) return;
				setError(errorSentence(caught));
			} finally {
				if (initial && request === requestRef.current) setLoading(false);
			}
		},
		[enabled, workspace],
	);
	reloadRef.current = reloadAll;

	useEffect(() => {
		if (!enabled) return;
		generationRef.current += 1;
		setProviders([]);
		setAllowlistState({});
		setState(null);
		setDefaultsState(null);
		setActionError(null);
		setAuthFlow(undefined);
		setAuthError(null);
		setAuthStreamError(null);
		authIdRef.current = undefined;
		void reloadAll(true);
		return () => {
			requestRef.current += 1;
			generationRef.current += 1;
		};
	}, [enabled, gatewayId, workspace, reloadAll]);

	const receivePayload = useCallback(
		(payload: ProviderAuthPayload) => {
			if (payload.workspace !== workspace) return;
			if (payload.kind === "error") {
				const activeId = authIdRef.current;
				if (activeId !== undefined) {
					setAuthFlow((current) =>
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
			setAuthFlow((current) =>
				current?.authId === authId ? foldAuthEvent(current, event) : current,
			);
			if (event.kind === "done") void reloadRef.current(false);
		},
		[workspace],
	);

	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		let dispose: (() => Promise<void> | void) | undefined;
		authSubscribeErrorRef.current = null;
		setAuthStreamError(null);
		const ready = desktopBridge()
			.subscribeProviderAuth(workspace, receivePayload)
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
			authSubscribeErrorRef.current = null;
			const active = dispose;
			dispose = undefined;
			if (active !== undefined) {
				void Promise.resolve(active()).catch(() => undefined);
			}
			authReadyRef.current = Promise.resolve();
		};
	}, [enabled, gatewayId, workspace, receivePayload]);

	const startLogin = useCallback(
		async (provider: ProviderInfo, method: ProviderAuthType): Promise<void> => {
			setAuthError(null);
			setActionError(null);
			await authReadyRef.current;
			if (authSubscribeErrorRef.current !== null) {
				throw new Error(authSubscribeErrorRef.current);
			}
			const authId = await desktopBridge().startProviderLogin(workspace, provider.id, method);
			authIdRef.current = authId;
			const waiting = takeAuthEvents(authWaitingRef.current, authId);
			setAuthFlow(authFlowStarted(authId, provider, method, waiting));
			if (waiting.some((event) => event.kind === "done")) {
				void reloadRef.current(false);
			}
		},
		[workspace],
	);

	const answerPrompt = useCallback(
		async (value: string, cancelled = false): Promise<void> => {
			const flow = authFlowRef.current;
			if (flow === undefined || flow.prompt === undefined) return;
			const { authId, prompt } = flow;
			setAuthError(null);
			setAuthFlow((current) =>
				current?.authId === authId && current.prompt?.promptId === prompt.promptId
					? { ...current, answering: true }
					: current,
			);
			try {
				await desktopBridge().answerProviderAuth(
					workspace,
					authId,
					prompt.promptId,
					value,
					cancelled,
				);
				setAuthFlow((current) =>
					current?.authId === authId
						? authFlowAnswered(current, prompt.promptId)
						: current,
				);
			} catch (caught) {
				const message = errorSentence(caught);
				setAuthError(message);
				setAuthFlow((current) =>
					current?.authId === authId
						? authFlowAnswerFailed(current, prompt.promptId)
						: current,
				);
			}
		},
		[workspace],
	);

	const cancelLogin = useCallback(async (): Promise<void> => {
		const id = authIdRef.current ?? authFlowRef.current?.authId;
		authIdRef.current = undefined;
		if (id !== undefined) authWaitingRef.current.delete(id);
		setAuthFlow(undefined);
		setAuthError(null);
		if (id === undefined) return;
		try {
			await desktopBridge().cancelProviderAuth(workspace, id);
		} catch (caught) {
			setActionError(errorSentence(caught));
		}
	}, [workspace]);

	const closeLogin = useCallback((): void => {
		authIdRef.current = undefined;
		setAuthFlow(undefined);
		setAuthError(null);
	}, []);

	const refreshProviders = useCallback(async (): Promise<void> => {
		setActionError(null);
		try {
			await desktopBridge().refreshProviders(workspace);
		} catch (caught) {
			setActionError(errorSentence(caught));
			return;
		}
		await reloadAll(false);
	}, [reloadAll, workspace]);

	const logoutProvider = useCallback(
		async (providerId: string): Promise<void> => {
			setActionError(null);
			try {
				await desktopBridge().logoutProvider(workspace, providerId);
			} catch (caught) {
				setActionError(errorSentence(caught));
				return;
			}
			await reloadAll(false);
		},
		[reloadAll, workspace],
	);

	const setAllowlist = useCallback(
		async (providerId: string, models: string[]): Promise<void> => {
			setActionError(null);
			try {
				const raw = await desktopBridge().setProviderAllowlist(providerId, models);
				setAllowlistState(parseProviderAllowlist(raw));
			} catch (caught) {
				setActionError(errorSentence(caught));
				return;
			}
			await reloadAll(false);
		},
		[reloadAll],
	);

	const setAllowlistMany = useCallback(
		async (updates: { provider: string; models: string[] }[]): Promise<void> => {
			setActionError(null);
			try {
				let latest: unknown = null;
				for (const update of updates) {
					latest = await desktopBridge().setProviderAllowlist(
						update.provider,
						update.models,
					);
				}
				if (latest !== null) setAllowlistState(parseProviderAllowlist(latest));
			} catch (caught) {
				setActionError(errorSentence(caught));
			}
			await reloadAll(false);
		},
		[reloadAll],
	);

	const runDefaultCommand = useCallback(
		async (command: () => Promise<unknown>): Promise<void> => {
			setActionError(null);
			try {
				await command();
			} catch (caught) {
				setActionError(errorSentence(caught));
				return;
			}
			await reloadAll(false);
		},
		[reloadAll],
	);

	const setDefaultModel = useCallback(
		(provider: string, modelId: string) =>
			runDefaultCommand(() => desktopBridge().setInstallDefaultModel(provider, modelId)),
		[runDefaultCommand],
	);

	const setDefaultThinking = useCallback(
		(level: string) =>
			runDefaultCommand(() => desktopBridge().setInstallDefaultThinking(level)),
		[runDefaultCommand],
	);

	const setDefaultAgent = useCallback(
		(definition: string) =>
			runDefaultCommand(() => desktopBridge().setInstallDefaultAgent(definition)),
		[runDefaultCommand],
	);

	const runWorkspaceDefaultCommand = useCallback(
		async (command: () => Promise<unknown>): Promise<void> => {
			setActionError(null);
			const generation = generationRef.current;
			try {
				const raw = await command();
				if (generation !== generationRef.current) return;
				const next = parseDefaultsState(raw);
				await reloadAll(false);
				if (generation !== generationRef.current) return;
				setDefaultsState(next);
			} catch (caught) {
				if (generation !== generationRef.current) return;
				setActionError(errorSentence(caught));
			}
		},
		[reloadAll],
	);

	const setWorkspaceDefaultModel = useCallback(
		(provider: string, modelId: string) =>
			runWorkspaceDefaultCommand(() =>
				desktopBridge().setWorkspaceDefaultModel(workspace, provider, modelId),
			),
		[runWorkspaceDefaultCommand, workspace],
	);

	const setWorkspaceDefaultThinking = useCallback(
		(level: string) =>
			runWorkspaceDefaultCommand(() =>
				desktopBridge().setWorkspaceDefaultThinking(workspace, level),
			),
		[runWorkspaceDefaultCommand, workspace],
	);

	const setWorkspaceDefaultAgent = useCallback(
		(definition: string) =>
			runWorkspaceDefaultCommand(() =>
				desktopBridge().setWorkspaceDefaultAgent(workspace, definition),
			),
		[runWorkspaceDefaultCommand, workspace],
	);

	const openUrl = useCallback(async (url: string): Promise<void> => {
		setActionError(null);
		try {
			await desktopBridge().openUrl(url);
		} catch (caught) {
			setActionError(errorSentence(caught));
		}
	}, []);

	const refreshAll = useCallback(
		async (initial = false): Promise<void> => {
			setActionError(null);
			await reloadAll(initial);
		},
		[reloadAll],
	);

	return {
		workspace,
		loading,
		error,
		actionError,
		providers,
		allowlist,
		state,
		defaultsState,
		authFlow,
		authError,
		authStreamError,
		refreshAll,
		refreshProviders,
		logoutProvider,
		setAllowlist,
		setAllowlistMany,
		startLogin,
		answerPrompt,
		cancelLogin,
		closeLogin,
		setDefaultModel,
		setDefaultThinking,
		setDefaultAgent,
		setWorkspaceDefaultModel,
		setWorkspaceDefaultThinking,
		setWorkspaceDefaultAgent,
		openUrl,
		clearActionError: useCallback(() => setActionError(null), []),
	};
}
