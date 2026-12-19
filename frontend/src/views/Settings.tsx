import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { ProviderInfo, ProviderModel as ProviderCatalogModel } from "../bridge";
import { ProviderLoginDialog } from "../components/ProviderLoginDialog";
import { WindowFrame } from "../components/WindowFrame";
import { Button, Dot, Tag } from "../components/primitives";
import { activeGateway, useGatewayStore } from "../gateways";
import {
	allowlistCounts,
	allowedModelChoices,
	allowedModelsFor,
	countAllowedModels,
	formatContextWindow,
	providerConnectLabel,
	providerStatusText,
} from "../providerData";
import { useProviderSettings, type ProviderSettings } from "../useProviderSettings";
import { RealAgentsPane } from "../settings/RealAgentsPane";
import { RealPeoplePane } from "../settings/RealPeoplePane";
import { RealRemotePane } from "../settings/RealRemotePane";
import { RealSecretsPane } from "../settings/RealSecretsPane";
import { RealUpdatesPane } from "../settings/RealUpdatesPane";
import { GeneralExtras } from "../settings/GeneralExtras";
import { PaneLoading } from "../settings/RealPaneShared";
import { paneKey, paneSnapshot, preloadPane, type SettingsPaneId } from "../settings/loaders";
import { useSettingsCache } from "../settings/settingsCache";
import { captureScrollState, restoreScrollState, type ScrollState } from "../lib/scrollMemory";
import { deriveScopeChain, formatTraceContributes } from "../settings/settingsData";
import type { ThemeChoice } from "../preferences";
import { useSettingsWorkspace } from "../workspaceScope";
import type { SetupPane } from "../settings/setupData";

type Pane = SettingsPaneId;

interface ProviderModel {
	name: string;
	context: string;
	thinking: string[];
	allowed: boolean;
}

interface Provider {
	id: string;
	name: string;
	connected: boolean;
	status: string;
	auth: string;
	models: ProviderModel[];
}

const initialProviders: Provider[] = [
	{
		id: "anthropic",
		name: "Anthropic",
		connected: true,
		status: "signed in · oauth",
		auth: "authenticated",
		models: [
			{
				name: "sonnet-4.5",
				context: "200k",
				thinking: ["off", "low", "medium", "high"],
				allowed: true,
			},
			{
				name: "haiku-4.5",
				context: "200k",
				thinking: ["off", "low", "medium"],
				allowed: true,
			},
			{
				name: "opus-4.5",
				context: "200k",
				thinking: ["off", "low", "medium", "high"],
				allowed: false,
			},
			{
				name: "sonnet-4.1",
				context: "200k",
				thinking: ["off", "low", "medium"],
				allowed: false,
			},
			{
				name: "opus-4.1",
				context: "200k",
				thinking: ["off", "low", "medium", "high"],
				allowed: false,
			},
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		connected: true,
		status: "key on file · api_key",
		auth: "authenticated",
		models: [
			{
				name: "gpt-5.2",
				context: "400k",
				thinking: ["off", "low", "medium", "high"],
				allowed: true,
			},
			{
				name: "gpt-5.2-mini",
				context: "400k",
				thinking: ["off", "low", "medium"],
				allowed: true,
			},
			{
				name: "o4-mini",
				context: "200k",
				thinking: ["off", "low", "medium"],
				allowed: false,
			},
		],
	},
	{
		id: "google",
		name: "Google",
		connected: false,
		status: "not connected",
		auth: "not connected",
		models: [],
	},
];

const agents = [
	{ name: "general", layer: "built-in", source: "built-in" },
	{ name: "reviewer", layer: "global", source: "agents/reviewer.md" },
	{ name: "tester", layer: "workspace", source: ".acornd/agents/tester.md" },
	{ name: "writer", layer: "global", source: "agents/writer.md" },
];

interface SecretRow {
	name: string;
	scope: "workspace" | "install";
	delivery: "env" | "substitute";
	hosts: string;
}

const initialSecrets: SecretRow[] = [
	{ name: "GITHUB_TOKEN", scope: "workspace", delivery: "env", hosts: "api.github.com" },
	{ name: "NPM_TOKEN", scope: "workspace", delivery: "substitute", hosts: "registry.npmjs.org" },
	{ name: "OPENAI_API_KEY", scope: "install", delivery: "env", hosts: "api.openai.com" },
];

const peopleSeed = [
	{
		email: "marcelo@example.com",
		name: "Marcelo",
		role: "admin",
		state: "active",
		models: "all models",
		canCreate: true,
	},
	{
		email: "sofia@example.com",
		name: "Sofia",
		role: "member",
		state: "active",
		models: "4 models",
		canCreate: true,
	},
	{
		email: "guest@example.com",
		name: "Guest",
		role: "member",
		state: "invited",
		models: "none",
		canCreate: false,
	},
];

type RealCountKey = "agents" | "secrets" | "people" | "updates";

export function Settings({
	initialPane,
	initialWorkspace,
	themeChoice,
	onThemeChange,
	onOpenUpdate,
	onOpenGateways,
	onClose,
}: {
	initialPane?: string | undefined;
	initialWorkspace?: string | undefined;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
	onOpenUpdate?: ((tag?: string) => void) | undefined;
	onOpenGateways?: (() => void) | undefined;
	onClose?: (() => void) | undefined;
} = {}) {
	const initial: Pane = (() => {
		const known: readonly string[] = [
			"defaults",
			"models",
			"agents",
			"secrets",
			"people",
			"remote",
			"updates",
		];
		return initialPane !== undefined && known.includes(initialPane)
			? (initialPane as Pane)
			: "defaults";
	})();
	const [pane, setPane] = useState<Pane>(initial);
	const [shownPane, setShownPane] = useState<Pane>(initial);
	const [tick, setTick] = useState(0);
	const [connectTarget, setConnectTarget] = useState<ProviderInfo | null>(null);
	const [realCounts, setRealCounts] = useState<Record<RealCountKey, string | undefined>>({
		agents: undefined,
		secrets: undefined,
		people: undefined,
		updates: undefined,
	});
	const realMode = desktopBridge().kind !== "preview";
	const webHost = desktopBridge().kind === "web";
	const gatewayStore = useGatewayStore();
	const gatewayId = activeGateway(gatewayStore)?.id;
	const workspace = useSettingsWorkspace(initialWorkspace);
	const context = useMemo(() => ({ gatewayId, workspace }), [gatewayId, workspace]);
	const cache = useSettingsCache();
	const settings = useProviderSettings(realMode, gatewayId, workspace);
	const admin = realMode
		? settings.state?.admin === true || settings.defaultsState?.admin === true
		: true;
	const paneRef = useRef<HTMLElement>(null);
	const scrollRef = useRef(new Map<Pane, ScrollState>());
	const shownRef = useRef(shownPane);
	shownRef.current = shownPane;

	const swapShown = useCallback((next: Pane): void => {
		if (shownRef.current === next) return;
		const state = captureScrollState(paneRef.current);
		if (state !== undefined) scrollRef.current.set(shownRef.current, state);
		shownRef.current = next;
		setShownPane(next);
	}, []);

	const isReady = useCallback(
		(target: Pane): boolean => {
			if (!realMode) return true;
			if (target === "people" && !admin && !settings.loading) return true;
			const snapshot = paneSnapshot(cache, target, context);
			return snapshot.ready;
		},
		[admin, cache, context, realMode, settings.loading],
	);

	const selectPane = (next: Pane): void => {
		setPane(next);
		if (!realMode) {
			swapShown(next);
			return;
		}
		void preloadPane(cache, next, context);
		if (isReady(next)) swapShown(next);
	};

	useEffect(() => {
		if (!realMode) return;
		const key = paneKey(pane, context);
		return cache.subscribe(key, () => setTick((value) => value + 1));
	}, [cache, context, pane, realMode]);

	useEffect(() => {
		if (!realMode) {
			swapShown(pane);
			return;
		}
		if (shownPane === pane) return;
		void preloadPane(cache, pane, context);
		if (!isReady(pane)) return;
		swapShown(pane);
	}, [cache, context, isReady, pane, realMode, settings.loading, shownPane, swapShown, tick]);

	useEffect(() => {
		if (!realMode) return;
		if (pane !== "people" || admin || settings.loading) return;
		setPane("defaults");
		swapShown("defaults");
	}, [admin, pane, realMode, settings.loading, swapShown]);

	useLayoutEffect(() => {
		restoreScrollState(paneRef.current, scrollRef.current.get(shownPane));
	}, [shownPane]);

	useEffect(() => {
		if (onClose === undefined) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (connectTarget !== null || settings.authFlow !== undefined) return;
			onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [connectTarget, onClose, settings.authFlow]);

	const visiblePane: Pane =
		realMode && shownPane === "people" && !admin && !settings.loading ? "defaults" : shownPane;
	const targetSnapshot = realMode ? paneSnapshot(cache, pane, context) : undefined;
	const progressVisible =
		realMode &&
		(shownPane !== pane ||
			targetSnapshot?.loading === true ||
			((pane === "defaults" || pane === "models") && settings.loading));
	const setRealCount = useCallback((key: RealCountKey, value: string | undefined) => {
		setRealCounts((current) =>
			current[key] === value ? current : { ...current, [key]: value },
		);
	}, []);
	const countAgents = useCallback(
		(value: string | undefined) => setRealCount("agents", value),
		[setRealCount],
	);
	const countSecrets = useCallback(
		(value: string | undefined) => setRealCount("secrets", value),
		[setRealCount],
	);
	const countPeople = useCallback(
		(value: string | undefined) => setRealCount("people", value),
		[setRealCount],
	);
	const countUpdates = useCallback(
		(value: string | undefined) => setRealCount("updates", value),
		[setRealCount],
	);
	useEffect(() => {
		setRealCounts({
			agents: undefined,
			secrets: undefined,
			people: undefined,
			updates: undefined,
		});
	}, [gatewayId]);
	const closeLoginDialog = () => {
		setConnectTarget(null);
		settings.closeLogin();
	};

	return (
		<WindowFrame title="Settings" onClose={onClose}>
			<>
				<div className="settings" data-testid="settings">
					{progressVisible ? (
						<div
							className="settings-progress"
							role="progressbar"
							aria-label="Loading settings"
							data-testid="settings-progress"
						/>
					) : null}
					<aside className="side">
						<div className="sgroup">Session</div>
						<SideItem
							label="Defaults"
							active={pane === "defaults"}
							onClick={() => selectPane("defaults")}
						/>
						<SideItem
							label="Models & providers"
							active={pane === "models"}
							onClick={() => selectPane("models")}
						/>
						<SideItem
							label="Agents"
							count={realMode ? realCounts.agents : "4"}
							active={pane === "agents"}
							onClick={() => selectPane("agents")}
						/>
						<div className="sgroup">Access</div>
						<SideItem
							label="Secrets"
							count={realMode ? realCounts.secrets : "3"}
							active={pane === "secrets"}
							onClick={() => selectPane("secrets")}
						/>
						{admin ? (
							<SideItem
								label="People"
								count={realMode ? realCounts.people : "3"}
								active={pane === "people"}
								onClick={() => selectPane("people")}
							/>
						) : null}
						<div className="sgroup">Install</div>
						<SideItem
							label="Remote access"
							active={pane === "remote"}
							onClick={() => selectPane("remote")}
						/>
						<SideItem
							label="Updates"
							count={realMode ? realCounts.updates : "1"}
							active={pane === "updates"}
							onClick={() => selectPane("updates")}
						/>
						{onOpenGateways === undefined ? null : (
							<SideItem label="Gateways" active={false} onClick={onOpenGateways} />
						)}
						{webHost ? (
							<>
								<div className="sgroup">Browser</div>
								<WebSignOut />
							</>
						) : null}
					</aside>
					<section className="pane" ref={paneRef} aria-busy={progressVisible}>
						{visiblePane === "defaults" ? (
							realMode ? (
								<RealDefaultsPane
									settings={settings}
									admin={admin}
									gatewayId={gatewayId}
									workspace={workspace}
									themeChoice={themeChoice}
									onThemeChange={onThemeChange}
									onOpenPane={(target) => {
										if (target === "models") selectPane("models");
										else if (target === "remote") selectPane("remote");
										else if (admin) selectPane("people");
									}}
								/>
							) : (
								<DefaultsPane />
							)
						) : null}
						{visiblePane === "models" ? (
							realMode ? (
								<RealModelsPane
									settings={settings}
									onConnect={(provider) => {
										if (provider.authTypes.length === 1) {
											const method = provider.authTypes[0];
											if (method !== undefined) {
												void settings
													.startLogin(provider, method)
													.catch(() => setConnectTarget(provider));
												return;
											}
										}
										setConnectTarget(provider);
									}}
								/>
							) : (
								<ModelsPane />
							)
						) : null}
						{visiblePane === "agents" ? (
							realMode ? (
								<RealAgentsPane
									gatewayId={gatewayId}
									workspace={workspace}
									onCount={countAgents}
								/>
							) : (
								<AgentsPane />
							)
						) : null}
						{visiblePane === "secrets" ? (
							realMode ? (
								<RealSecretsPane
									gatewayId={gatewayId}
									workspace={workspace}
									onCount={countSecrets}
								/>
							) : (
								<SecretsPane />
							)
						) : null}
						{visiblePane === "people" && admin ? (
							realMode ? (
								<RealPeoplePane
									gatewayId={gatewayId}
									workspace={workspace}
									onCount={countPeople}
								/>
							) : (
								<PeoplePane />
							)
						) : null}
						{visiblePane === "remote" ? (
							realMode ? (
								<RealRemotePane gatewayId={gatewayId} />
							) : (
								<RemotePane />
							)
						) : null}
						{visiblePane === "updates" ? (
							realMode ? (
								<RealUpdatesPane
									gatewayId={gatewayId}
									onCount={countUpdates}
									onOpenReleases={() => onOpenUpdate?.()}
								/>
							) : (
								<UpdatesPane />
							)
						) : null}
					</section>
				</div>
				{realMode && (connectTarget !== null || settings.authFlow !== undefined) ? (
					<ProviderLoginDialog
						pending={connectTarget}
						settings={settings}
						onClose={closeLoginDialog}
						onRetry={() => {
							const provider = settings.authFlow?.provider ?? connectTarget;
							settings.closeLogin();
							setConnectTarget(provider);
						}}
					/>
				) : null}
			</>
		</WindowFrame>
	);
}

function WebSignOut() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const signOutNow = async (): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await desktopBridge().signOut();
			window.dispatchEvent(new Event("acornd:session-changed"));
		} catch (caught) {
			setError(errorSentence(caught));
			setBusy(false);
		}
	};

	return (
		<>
			<button
				type="button"
				className="sitem"
				disabled={busy}
				onClick={() => void signOutNow()}
				data-testid="web-sign-out"
			>
				{busy ? "Signing out…" : "Sign out"}
			</button>
			{error !== null ? (
				<div className="gw-error" role="alert" data-testid="web-sign-out-error">
					{error}
				</div>
			) : null}
		</>
	);
}

function SideItem({
	label,
	count,
	active,
	onClick,
}: {
	label: string;
	count?: string | undefined;
	active: boolean;
	onClick: () => void;
}) {
	return (
		<button type="button" className={`sitem${active ? " on" : ""}`} onClick={onClick}>
			{label}
			{count !== undefined ? <span className="cnt">{count}</span> : null}
		</button>
	);
}

function PaneHead({ title, children }: { title: string; children?: React.ReactNode }) {
	return (
		<div className="pane-h">
			<div className="h">{title}</div>
			{children}
		</div>
	);
}

function DefaultsPane() {
	return (
		<>
			<PaneHead title="Defaults" />
			<div className="pane-b">
				<div className="grid2">
					<div className="card">
						<h3 className="card-h">Install defaults</h3>
						<div className="frow">
							<span className="field-label">Default model</span>
							<div className="select">
								<span className="mono">anthropic / sonnet-4.5</span>
								<span className="tri" />
							</div>
						</div>
						<div className="frow">
							<span className="field-label">Default thinking</span>
							<div className="seg" style={{ width: 220 }}>
								{["off", "low", "medium", "high"].map((level) => (
									<button
										type="button"
										key={level}
										className={level === "medium" ? "on" : ""}
									>
										{level}
									</button>
								))}
							</div>
						</div>
						<div className="frow">
							<span className="field-label">Default agent</span>
							<div className="select">
								<span className="mono">general</span>
								<span className="tri" />
							</div>
						</div>
					</div>
					<div className="card">
						<h3 className="card-h">Where settings come from</h3>
						<div className="kv">
							<span className="k">install</span>
							<span className="v mono">sonnet-4.5 · medium · general</span>
						</div>
						<div className="kv">
							<span className="k">workspace</span>
							<span className="v">inherit</span>
						</div>
						<div className="kv">
							<span className="k">session</span>
							<span className="v">pinned per session</span>
						</div>
						<div className="kv">
							<span className="k">allowlist</span>
							<span className="v">4 models · 2 providers</span>
						</div>
					</div>
				</div>

				<h2 className="gal-sub">Sandbox engine</h2>
				<div className="card">
					{(
						[
							["bwrap", "default", "available"],
							["youki", "", "available"],
							["microsandbox", "", "unavailable · no kvm"],
							["host", "", "available · no isolation"],
						] as [string, string, string][]
					).map(([name, note, state]) => (
						<div className="engine-row" key={name}>
							<Dot tone={state.startsWith("available") ? "ok" : "idle"} />
							<span className="mono" style={{ fontSize: 13 }}>
								{name}
							</span>
							{note !== "" ? <Tag>{note}</Tag> : null}
							<span className="spacer" />
							<span className="dim">{state}</span>
						</div>
					))}
				</div>
			</div>
		</>
	);
}

function ModelsPane() {
	const [providers, setProviders] = useState<Provider[]>(initialProviders);
	const [selected, setSelected] = useState<string>("anthropic");
	const [filter, setFilter] = useState("");

	const current = providers.find((provider) => provider.id === selected);
	const allModels = providers.flatMap((provider) => provider.models);
	const allowedCount = allModels.filter((model) => model.allowed).length;
	const visible =
		current?.models.filter((model) =>
			model.name.toLowerCase().includes(filter.toLowerCase()),
		) ?? [];

	const toggle = (providerId: string, modelName: string) => {
		setProviders((list) =>
			list.map((provider) =>
				provider.id !== providerId
					? provider
					: {
							...provider,
							models: provider.models.map((model) =>
								model.name === modelName
									? { ...model, allowed: !model.allowed }
									: model,
							),
						},
			),
		);
	};

	const allowAll = () => {
		setProviders((list) =>
			list.map((provider) =>
				provider.id !== selected
					? provider
					: {
							...provider,
							models: provider.models.map((model) => ({ ...model, allowed: true })),
						},
			),
		);
	};

	return (
		<>
			<PaneHead title="Models & providers" />
			<div
				className="pane-b"
				style={{ display: "flex", gap: 0, padding: 0, overflow: "hidden" }}
			>
				<div className="mproviders">
					<div className="grp" style={{ padding: "10px 10px 6px" }}>
						Providers
					</div>
					<button
						type="button"
						className={`pitem${selected === "all" ? " on" : ""}`}
						onClick={() => setSelected("all")}
					>
						<div className="nm">All providers</div>
						<div className="ct">{allModels.length}</div>
					</button>
					{providers.map((provider) => (
						<button
							type="button"
							key={provider.id}
							className={`pitem${selected === provider.id ? " on" : ""}`}
							onClick={() => setSelected(provider.id)}
							style={!provider.connected ? { opacity: 0.6 } : undefined}
						>
							<div className="nm">{provider.name}</div>
							<div className="ct">
								{provider.models.filter((model) => model.allowed).length}/
								{provider.models.length}
							</div>
							<div className="st">{provider.status}</div>
						</button>
					))}
				</div>

				<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
					{selected === "all" ? (
						<>
							<div className="mhead2">
								<div className="nm">All providers</div>
								<span className="tag ok">allowlist</span>
								<span
									className="mono"
									style={{ fontSize: 11.5, color: "var(--fg-faint)" }}
								>
									{allowedCount} allowed
								</span>
							</div>
							<div className="mfilter">
								<div className="search">
									<span>Filter models</span>
								</div>
								<div className="chip">Allowed {allowedCount}</div>
							</div>
							<div className="mwrap">
								<table className="mtbl">
									<tbody>
										{providers.flatMap((provider) =>
											provider.models.map((model) => (
												<tr key={`${provider.id}-${model.name}`}>
													<td className="mono">{provider.name}</td>
													<td className="mono">{model.name}</td>
													<td className="mono">{model.context}</td>
													<td>
														<button
															type="button"
															className={`tgl${model.allowed ? " on" : ""}`}
															onClick={() =>
																toggle(provider.id, model.name)
															}
															aria-label={`Allow ${model.name}`}
														>
															<i />
														</button>
													</td>
												</tr>
											)),
										)}
									</tbody>
								</table>
							</div>
						</>
					) : current !== undefined ? (
						<>
							<div className="mhead2">
								<div className="nm">{current.name}</div>
								<Tag tone={current.connected ? "ok" : "mute"}>{current.auth}</Tag>
								<span
									className="mono"
									style={{ fontSize: 11.5, color: "var(--fg-faint)" }}
								>
									{current.models.length} models ·{" "}
									{current.models.filter((model) => model.allowed).length} allowed
								</span>
								<span style={{ flex: 1 }} />
								<Button className="btn-sm">Refresh</Button>
								{current.connected ? (
									<Button className="btn-sm">Sign out</Button>
								) : (
									<Button className="btn-sm primary">Connect</Button>
								)}
							</div>
							<div className="mfilter">
								<div className="search">
									<input
										value={filter}
										onChange={(event) => setFilter(event.target.value)}
										placeholder="Filter models"
										aria-label="Filter models"
									/>
								</div>
								<div className="chip">
									Allowed {current.models.filter((model) => model.allowed).length}
								</div>
								<Button className="btn-sm" onClick={allowAll}>
									Allow all
								</Button>
							</div>
							<div className="mwrap">
								{current.connected ? (
									<table className="mtbl">
										<thead>
											<tr>
												<th>Model</th>
												<th>Context</th>
												<th>Thinking levels</th>
												<th style={{ width: 120 }}>Allowed</th>
											</tr>
										</thead>
										<tbody>
											{visible.map((model) => (
												<tr key={model.name}>
													<td
														className="mono"
														style={{ color: "var(--fg)" }}
													>
														{model.name}
													</td>
													<td className="mono">{model.context}</td>
													<td>
														<div className="row" style={{ gap: 4 }}>
															{model.thinking.map((level) => (
																<Tag key={level}>{level}</Tag>
															))}
														</div>
													</td>
													<td>
														<div className="row" style={{ gap: 8 }}>
															<button
																type="button"
																className={`tgl${model.allowed ? " on" : ""}`}
																onClick={() =>
																	toggle(current.id, model.name)
																}
																aria-label={`Allow ${model.name}`}
															>
																<i />
															</button>
															<span
																style={{
																	fontSize: 12.5,
																	color: "var(--fg-dim)",
																}}
															>
																{model.allowed ? "yes" : "no"}
															</span>
														</div>
													</td>
												</tr>
											))}
										</tbody>
									</table>
								) : (
									<div className="empty-pane">Not connected</div>
								)}
							</div>
						</>
					) : null}
				</div>
			</div>
		</>
	);
}

function RealStatusStrips({ settings }: { settings: ProviderSettings }) {
	return (
		<>
			{settings.error !== null ? (
				<div className="gw-strip err" role="alert" data-testid="settings-error">
					<Dot tone="err" />
					<span>{settings.error}</span>
					<span className="spacer" />
					<Button
						className="btn-sm"
						onClick={() => void settings.refreshAll(true)}
						data-testid="settings-retry"
					>
						Retry
					</Button>
				</div>
			) : null}
			{settings.actionError !== null ? (
				<div className="gw-strip err" role="alert" data-testid="settings-action-error">
					<Dot tone="err" />
					<span>{settings.actionError}</span>
					<span className="spacer" />
					<Button className="btn-sm" onClick={settings.clearActionError}>
						Dismiss
					</Button>
				</div>
			) : null}
			{settings.authStreamError !== null ? (
				<div className="gw-strip err" role="alert" data-testid="settings-auth-stream-error">
					<Dot tone="err" />
					<span>{settings.authStreamError}</span>
				</div>
			) : null}
		</>
	);
}

export function RealDefaultsPane({
	settings,
	admin = true,
	gatewayId,
	themeChoice,
	onThemeChange,
	onOpenPane,
}: {
	settings: ProviderSettings;
	admin?: boolean | undefined;
	gatewayId?: string | undefined;
	workspace?: string | undefined;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
	onOpenPane?: ((pane: SetupPane) => void) | undefined;
}) {
	const state = settings.state;
	const defaults = settings.defaultsState;
	const scope = defaults !== null ? deriveScopeChain(defaults) : null;
	const choices = allowedModelChoices(settings.providers, settings.allowlist);
	const counts = allowlistCounts(settings.providers, settings.allowlist);
	const installModel = state?.installDefaults.model;
	const resolvedModel = state?.defaultModel;
	const installKey = installModel
		? `${installModel.provider}/${installModel.modelId}`
		: undefined;
	const resolvedKey = resolvedModel
		? `${resolvedModel.provider}/${resolvedModel.modelId}`
		: undefined;
	const choiceKeys = new Set(choices.map((choice) => `${choice.provider.id}/${choice.model.id}`));
	const modelValue =
		installKey !== undefined && choiceKeys.has(installKey)
			? installKey
			: resolvedKey !== undefined && choiceKeys.has(resolvedKey)
				? resolvedKey
				: "";
	const selectedChoice = choices.find(
		(choice) => `${choice.provider.id}/${choice.model.id}` === modelValue,
	);
	const levelModel = (() => {
		const target = installModel ?? resolvedModel;
		if (target === undefined) return undefined;
		const provider = settings.providers.find((item) => item.id === target.provider);
		return provider?.models.find((model) => model.id === target.modelId);
	})();
	const modelForLevels = selectedChoice?.model ?? levelModel;
	const levels =
		modelForLevels?.thinkingLevels !== undefined && modelForLevels.thinkingLevels.length > 0
			? modelForLevels.thinkingLevels
			: ["off", "low", "medium", "high"];
	const thinkingValue = state?.installDefaults.thinking || state?.defaultThinking || "";
	const agentValue = state?.installDefaults.agent || state?.defaultAgent || "general";
	const agentNames = state?.agents.map((agent) => agent.name) ?? [];
	const agentOptions = [...new Set([...agentNames, ...(agentValue === "" ? [] : [agentValue])])];
	const installSummary = [
		resolvedModel?.modelId ?? "none",
		state?.defaultThinking || "none",
		state?.defaultAgent || "none",
	].join(" · ");
	const workspaceDefaults = defaults?.workspaceDefaults ?? state?.workspaceDefaults;
	const workspaceModel = workspaceDefaults?.model;
	const workspaceThinking = workspaceDefaults?.thinking ?? "";
	const workspaceAgent = workspaceDefaults?.agent ?? "";
	const workspaceHasOverride =
		workspaceModel !== undefined || workspaceThinking !== "" || workspaceAgent !== "";
	const workspaceSummary = workspaceHasOverride
		? [
				workspaceModel !== undefined
					? `${workspaceModel.provider} / ${workspaceModel.modelId}`
					: "inherit",
				workspaceThinking !== "" ? workspaceThinking : "inherit",
				workspaceAgent !== "" ? workspaceAgent : "inherit",
			].join(" · ")
		: "inherit";
	const workspaceModelKey = workspaceModel
		? `${workspaceModel.provider}/${workspaceModel.modelId}`
		: "";
	const workspaceModelOptions = choices.map((choice) => ({
		value: `${choice.provider.id}/${choice.model.id}`,
		label: `${choice.provider.id} / ${choice.model.id}`,
	}));
	if (
		workspaceModel !== undefined &&
		!workspaceModelOptions.some((option) => option.value === workspaceModelKey)
	) {
		workspaceModelOptions.unshift({
			value: workspaceModelKey,
			label: `${workspaceModel.provider} / ${workspaceModel.modelId}`,
		});
	}
	const workspaceModelTarget =
		defaults?.workspaceDefaults.model ??
		defaults?.defaultModel ??
		installModel ??
		resolvedModel;
	const workspaceModelInfo =
		workspaceModelTarget === undefined
			? undefined
			: settings.providers
					.find((item) => item.id === workspaceModelTarget.provider)
					?.models.find((model) => model.id === workspaceModelTarget.modelId);
	const workspaceLevels =
		workspaceModelInfo?.thinkingLevels !== undefined &&
		workspaceModelInfo.thinkingLevels.length > 0
			? workspaceModelInfo.thinkingLevels
			: ["off", "low", "medium", "high"];
	const workspaceAgentNames =
		defaults?.agents.map((agent) => agent.name) ??
		state?.agents.map((agent) => agent.name) ??
		[];
	const workspaceAgentOptions = [
		...new Set([...workspaceAgentNames, ...(workspaceAgent === "" ? [] : [workspaceAgent])]),
	];
	const originTone = (origin: string): "ok" | "warn" | "mute" =>
		origin === "install" ? "ok" : origin === "workspace" ? "warn" : "mute";
	const hasModel = choices.length > 0 && modelValue !== "";

	return (
		<>
			<PaneHead title="Defaults" />
			<div className="pane-b">
				<RealStatusStrips settings={settings} />
				<GeneralExtras
					settings={settings}
					admin={admin}
					gatewayId={gatewayId}
					themeChoice={themeChoice}
					onThemeChange={onThemeChange}
					onOpenPane={(target) => onOpenPane?.(target)}
				/>
				{settings.loading && state === null ? (
					<PaneLoading testId="settings-loading" />
				) : state === null ? null : (
					<>
						<div className="grid2">
							<div className="card">
								<h3 className="card-h">Install defaults</h3>
								<div className="frow">
									<span className="field-label">Default model</span>
									<select
										className="gw-input mono"
										value={modelValue}
										disabled={choices.length === 0}
										onChange={(event) => {
											const raw = event.target.value;
											const slash = raw.indexOf("/");
											if (slash <= 0) return;
											void settings.setDefaultModel(
												raw.slice(0, slash),
												raw.slice(slash + 1),
											);
										}}
										aria-label="Default model"
										data-testid="default-model-select"
									>
										{choices.length === 0 ? (
											<option value="">No allowed models</option>
										) : (
											<>
												{modelValue === "" ? (
													<option value="">none</option>
												) : null}
												{choices.map((choice) => {
													const value = `${choice.provider.id}/${choice.model.id}`;
													return (
														<option key={value} value={value}>
															{choice.provider.id} / {choice.model.id}
														</option>
													);
												})}
											</>
										)}
									</select>
								</div>
								<div className="frow">
									<span className="field-label">Default thinking</span>
									<div className="seg" style={{ width: 220 }}>
										{levels.map((level) => (
											<button
												type="button"
												key={level}
												className={level === thinkingValue ? "on" : ""}
												disabled={!hasModel}
												onClick={() =>
													void settings.setDefaultThinking(level)
												}
												data-testid={`default-thinking-${level}`}
											>
												{level}
											</button>
										))}
									</div>
								</div>
								<div className="frow">
									<span className="field-label">Default agent</span>
									<select
										className="gw-input mono"
										value={agentValue}
										disabled={agentNames.length === 0}
										onChange={(event) => {
											if (event.target.value !== "")
												void settings.setDefaultAgent(event.target.value);
										}}
										aria-label="Default agent"
										data-testid="default-agent-select"
									>
										{agentOptions.map((name) => (
											<option key={name} value={name}>
												{name}
											</option>
										))}
									</select>
								</div>
							</div>
							<div className="card">
								<h3 className="card-h">Where settings come from</h3>
								<div className="kv">
									<span className="k">install</span>
									<span className="v mono">{installSummary}</span>
								</div>
								<div className="kv">
									<span className="k">session</span>
									<span className="v">pinned per session</span>
								</div>
								<div className="kv">
									<span className="k">allowlist</span>
									<span className="v">
										{counts.models} models · {counts.providers} providers
									</span>
								</div>
							</div>
						</div>
						{scope !== null && defaults !== null ? (
							<>
								<h2 className="gal-sub">Scope chain</h2>
								<div className="card" data-testid="defaults-scope-chain">
									<div className="grid2">
										<div data-testid="defaults-effective">
											<h3 className="card-h">Effective</h3>
											<div
												className="kv"
												data-testid="defaults-effective-model"
											>
												<span className="k">model</span>
												<span className="v mono">
													{scope.effective.model}
												</span>
												<Tag
													tone={originTone(scope.effective.origins.model)}
												>
													<span data-testid="defaults-origin-model">
														{scope.effective.origins.model}
													</span>
												</Tag>
											</div>
											<div
												className="kv"
												data-testid="defaults-effective-thinking"
											>
												<span className="k">thinking</span>
												<span className="v">
													{scope.effective.thinking}
												</span>
												<Tag
													tone={originTone(
														scope.effective.origins.thinking,
													)}
												>
													<span data-testid="defaults-origin-thinking">
														{scope.effective.origins.thinking}
													</span>
												</Tag>
											</div>
											<div
												className="kv"
												data-testid="defaults-effective-agent"
											>
												<span className="k">agent</span>
												<span className="v">{scope.effective.agent}</span>
												<Tag
													tone={originTone(scope.effective.origins.agent)}
												>
													<span data-testid="defaults-origin-agent">
														{scope.effective.origins.agent}
													</span>
												</Tag>
											</div>
										</div>
										<div>
											<div data-testid="defaults-install-layer">
												<h3 className="card-h">Install layer</h3>
												<div
													className="kv"
													data-testid="defaults-install-model"
												>
													<span className="k">model</span>
													<span className="v mono">
														{scope.install.model}
													</span>
												</div>
												<div
													className="kv"
													data-testid="defaults-install-thinking"
												>
													<span className="k">thinking</span>
													<span className="v">
														{scope.install.thinking}
													</span>
												</div>
												<div
													className="kv"
													data-testid="defaults-install-agent"
												>
													<span className="k">agent</span>
													<span className="v">{scope.install.agent}</span>
												</div>
											</div>
											<div
												data-testid="defaults-workspace-layer"
												style={{ marginTop: 18 }}
											>
												<h3 className="card-h">Workspace layer</h3>
												<div
													className="kv"
													data-testid="defaults-workspace-summary"
												>
													<span className="k">workspace</span>
													<span className="v">{workspaceSummary}</span>
												</div>
												<div className="frow">
													<span className="field-label">
														Workspace model
													</span>
													<select
														className="gw-input mono"
														value={workspaceModelKey}
														disabled={
															workspaceModelOptions.length === 0
														}
														onChange={(event) => {
															const raw = event.target.value;
															const slash = raw.indexOf("/");
															if (slash > 0) {
																void settings.setWorkspaceDefaultModel(
																	raw.slice(0, slash),
																	raw.slice(slash + 1),
																);
															} else if (raw === "") {
																void settings.setWorkspaceDefaultModel(
																	"",
																	"",
																);
															}
														}}
														aria-label="Workspace default model"
														data-testid="workspace-default-model"
													>
														<option value="">—</option>
														{workspaceModelOptions.map((option) => (
															<option
																key={option.value}
																value={option.value}
															>
																{option.label}
															</option>
														))}
													</select>
												</div>
												<div className="frow">
													<span className="field-label">
														Workspace thinking
													</span>
													<div className="seg" style={{ width: 220 }}>
														{workspaceLevels.map((level) => (
															<button
																type="button"
																key={level}
																className={
																	level === workspaceThinking
																		? "on"
																		: ""
																}
																onClick={() =>
																	void settings.setWorkspaceDefaultThinking(
																		level,
																	)
																}
																data-testid={`workspace-default-thinking-${level}`}
															>
																{level}
															</button>
														))}
													</div>
												</div>
												<div className="frow">
													<span className="field-label">
														Workspace agent
													</span>
													<select
														className="gw-input mono"
														value={workspaceAgent}
														disabled={
															workspaceAgentOptions.length === 0
														}
														onChange={(event) =>
															void settings.setWorkspaceDefaultAgent(
																event.target.value,
															)
														}
														aria-label="Workspace default agent"
														data-testid="workspace-default-agent"
													>
														<option value="">—</option>
														{workspaceAgentOptions.map((name) => (
															<option key={name} value={name}>
																{name}
															</option>
														))}
													</select>
												</div>
											</div>
										</div>
									</div>
								</div>
								<h2 className="gal-sub">Layer trace</h2>
								<div className="card" data-testid="defaults-layer-trace">
									{defaults.defaults.length === 0 ? (
										<div className="dim">none</div>
									) : (
										defaults.defaults.map((trace, index) => {
											const contributes =
												trace.contributes === undefined
													? ""
													: formatTraceContributes(trace.contributes);
											return (
												<div
													className="trace-row"
													key={`${trace.layer}-${trace.path}-${index}`}
													data-testid={`defaults-trace-${index}`}
												>
													<Tag tone="mute">
														{trace.layer !== "" ? trace.layer : "—"}
													</Tag>
													<span className="mono">
														{trace.path !== "" ? trace.path : "—"}
													</span>
													{contributes !== "" ? (
														<span>{contributes}</span>
													) : null}
												</div>
											);
										})
									)}
								</div>
							</>
						) : null}
					</>
				)}
			</div>
		</>
	);
}

export function RealModelsPane({
	settings,
	onConnect,
}: {
	settings: ProviderSettings;
	onConnect: (provider: ProviderInfo) => void;
}) {
	const [selected, setSelected] = useState<string | null>(null);
	const [filter, setFilter] = useState("");
	const [providerQuery, setProviderQuery] = useState("");
	const [confirmLogout, setConfirmLogout] = useState<string | null>(null);
	const providers = settings.providers;
	const providerWords = providerQuery.trim().toLowerCase();
	const visibleProviders =
		providerWords === ""
			? providers
			: providers.filter(
					(provider) =>
						provider.name.toLowerCase().includes(providerWords) ||
						provider.id.toLowerCase().includes(providerWords),
				);
	const effective =
		selected !== null && (selected === "all" || providers.some((item) => item.id === selected))
			? selected
			: (providers[0]?.id ?? "all");
	const current = providers.find((item) => item.id === effective);
	const allModels = providers.flatMap((provider) =>
		provider.models.map((model) => ({ provider, model })),
	);
	const counts = allowlistCounts(providers, settings.allowlist);
	const allowedTotal = counts.models;
	const selectedAllowed = current
		? countAllowedModels(current, settings.allowlist)
		: allowedTotal;
	const filterText = filter.trim().toLowerCase();
	const matches = (provider: ProviderInfo, model: ProviderCatalogModel): boolean =>
		filterText === "" ||
		`${provider.name} ${provider.id} ${model.name} ${model.id}`
			.toLowerCase()
			.includes(filterText);
	const visibleProviderModels =
		current?.models.filter((model) => current !== undefined && matches(current, model)) ?? [];
	const visibleAllModels = allModels.filter(({ provider, model }) => matches(provider, model));

	const toggle = async (provider: ProviderInfo, model: ProviderCatalogModel): Promise<void> => {
		const allowed = new Set(allowedModelsFor(settings.allowlist, provider.id));
		if (allowed.has(model.id)) allowed.delete(model.id);
		else allowed.add(model.id);
		const nextModels = provider.models
			.filter((item) => allowed.has(item.id))
			.map((item) => item.id);
		await settings.setAllowlist(provider.id, nextModels);
	};

	const allowAll = async (): Promise<void> => {
		if (effective === "all") {
			await settings.setAllowlistMany(
				providers
					.filter((provider) => provider.models.length > 0)
					.map((provider) => ({
						provider: provider.id,
						models: provider.models.map((model) => model.id),
					})),
			);
		} else if (current !== undefined) {
			await settings.setAllowlist(
				current.id,
				current.models.map((model) => model.id),
			);
		}
	};

	return (
		<>
			<PaneHead title="Models & providers" />
			<RealStatusStrips settings={settings} />
			{settings.loading && providers.length === 0 && settings.state === null ? (
				<div className="pane-b">
					<PaneLoading testId="settings-loading" />
				</div>
			) : (
				<div
					className="pane-b settings-models-split"
					style={{ display: "flex", gap: 0, padding: 0, overflow: "hidden" }}
				>
					<div className="mproviders">
						<div className="grp" style={{ padding: "10px 10px 6px" }}>
							Providers
						</div>
						<div style={{ padding: "0 8px 8px" }}>
							<div className="search">
								<input
									value={providerQuery}
									onChange={(event) => setProviderQuery(event.target.value)}
									placeholder="Search providers"
									aria-label="Search providers"
									data-testid="provider-search"
								/>
							</div>
						</div>
						<button
							type="button"
							className={`pitem${effective === "all" ? " on" : ""}`}
							onClick={() => setSelected("all")}
							data-testid="provider-select-all"
						>
							<div className="nm">All providers</div>
							<div className="ct">
								{allowedTotal}/{allModels.length}
							</div>
						</button>
						{visibleProviders.length === 0 ? (
							<div className="dim" style={{ padding: "8px 10px", fontSize: 12 }}>
								No provider matches.
							</div>
						) : null}
						{visibleProviders.map((provider) => (
							<button
								type="button"
								key={provider.id}
								className={`pitem${effective === provider.id ? " on" : ""}`}
								onClick={() => setSelected(provider.id)}
								style={!provider.authenticated ? { opacity: 0.6 } : undefined}
								data-testid={`provider-select-${provider.id}`}
							>
								<div className="nm">{provider.name}</div>
								<div className="ct">
									{countAllowedModels(provider, settings.allowlist)}/
									{provider.models.length}
								</div>
								<div className="st">{providerStatusText(provider)}</div>
							</button>
						))}
					</div>

					<div
						style={{
							flex: 1,
							minWidth: 0,
							display: "flex",
							flexDirection: "column",
						}}
					>
						{effective === "all" ? (
							<>
								<div className="mhead2">
									<div className="nm">All providers</div>
									<span className="tag ok">allowlist</span>
									<span className="mono dim">{allowedTotal} allowed</span>
									<span className="spacer" />
									<Button
										className="btn-sm"
										onClick={() => void settings.refreshProviders()}
										data-testid="providers-refresh"
									>
										Refresh
									</Button>
								</div>
								<div className="mfilter">
									<div className="search">
										<input
											value={filter}
											onChange={(event) => setFilter(event.target.value)}
											placeholder="Filter models"
											aria-label="Filter models"
										/>
									</div>
									<div className="chip">Allowed {allowedTotal}</div>
									<Button
										className="btn-sm"
										disabled={allModels.length === 0}
										onClick={() => void allowAll()}
										data-testid="allow-all-models"
									>
										Allow all
									</Button>
								</div>
								<div className="mwrap">
									{visibleAllModels.length === 0 ? (
										<div className="empty-pane">No models</div>
									) : (
										<table className="mtbl">
											<thead>
												<tr>
													<th>Provider</th>
													<th>Model</th>
													<th>Context</th>
													<th>Thinking levels</th>
													<th style={{ width: 120 }}>Allowed</th>
												</tr>
											</thead>
											<tbody>
												{visibleAllModels.map(({ provider, model }) => {
													const allowed = allowedModelsFor(
														settings.allowlist,
														provider.id,
													).includes(model.id);
													return (
														<tr key={`${provider.id}-${model.id}`}>
															<td className="mono">
																{provider.name}
															</td>
															<td className="mono">{model.name}</td>
															<td className="mono">
																{formatContextWindow(
																	model.contextWindow,
																)}
															</td>
															<td>
																<div
																	className="row"
																	style={{ gap: 4 }}
																>
																	{(
																		model.thinkingLevels ?? []
																	).map((level) => (
																		<Tag key={level}>
																			{level}
																		</Tag>
																	))}
																</div>
															</td>
															<td>
																<div
																	className="row"
																	style={{ gap: 8 }}
																>
																	<button
																		type="button"
																		className={`tgl${allowed ? " on" : ""}`}
																		onClick={() =>
																			void toggle(
																				provider,
																				model,
																			)
																		}
																		aria-label={`Allow ${model.name}`}
																		data-testid={`allow-${provider.id}-${model.id}`}
																	>
																		<i />
																	</button>
																	<span className="dim">
																		{allowed ? "yes" : "no"}
																	</span>
																</div>
															</td>
														</tr>
													);
												})}
											</tbody>
										</table>
									)}
								</div>
							</>
						) : current !== undefined ? (
							<>
								<div className="mhead2">
									<div className="nm">{current.name}</div>
									<Tag tone={current.authenticated ? "ok" : "mute"}>
										{current.authenticated ? "authenticated" : "not connected"}
									</Tag>
									<span className="mono dim">
										{current.models.length} models · {selectedAllowed} allowed
									</span>
									<span className="spacer" />
									<Button
										className="btn-sm"
										onClick={() => void settings.refreshProviders()}
										data-testid="providers-refresh"
									>
										Refresh
									</Button>
									{current.authenticated ? (
										confirmLogout === current.id ? (
											<>
												<Button
													className="btn-sm"
													disabled={false}
													onClick={() => {
														setConfirmLogout(null);
														void settings.logoutProvider(current.id);
													}}
													data-testid="provider-sign-out-confirm"
												>
													Forget key
												</Button>
												<Button
													className="btn-sm"
													onClick={() => setConfirmLogout(null)}
													data-testid="provider-sign-out-cancel"
												>
													Keep
												</Button>
											</>
										) : (
											<Button
												className="btn-sm"
												onClick={() => setConfirmLogout(current.id)}
												data-testid="provider-sign-out"
											>
												Sign out
											</Button>
										)
									) : (
										<Button
											className="btn-sm primary"
											disabled={current.authTypes.length === 0}
											onClick={() => {
												if (current.authTypes.length > 0)
													onConnect(current);
											}}
											data-testid="provider-connect"
										>
											{providerConnectLabel(current)}
										</Button>
									)}
								</div>
								<div className="mfilter">
									<div className="search">
										<input
											value={filter}
											onChange={(event) => setFilter(event.target.value)}
											placeholder="Filter models"
											aria-label="Filter models"
										/>
									</div>
									<div className="chip">Allowed {selectedAllowed}</div>
									<Button
										className="btn-sm"
										disabled={current.models.length === 0}
										onClick={() => void allowAll()}
										data-testid="allow-all-models"
									>
										Allow all
									</Button>
								</div>
								<div className="mwrap">
									{visibleProviderModels.length === 0 ? (
										<div className="empty-pane">No models</div>
									) : (
										<table className="mtbl">
											<thead>
												<tr>
													<th>Model</th>
													<th>Context</th>
													<th>Thinking levels</th>
													<th style={{ width: 120 }}>Allowed</th>
												</tr>
											</thead>
											<tbody>
												{visibleProviderModels.map((model) => {
													const allowed = allowedModelsFor(
														settings.allowlist,
														current.id,
													).includes(model.id);
													return (
														<tr key={model.id}>
															<td className="mono">{model.name}</td>
															<td className="mono">
																{formatContextWindow(
																	model.contextWindow,
																)}
															</td>
															<td>
																<div
																	className="row"
																	style={{ gap: 4 }}
																>
																	{(
																		model.thinkingLevels ?? []
																	).map((level) => (
																		<Tag key={level}>
																			{level}
																		</Tag>
																	))}
																</div>
															</td>
															<td>
																<div
																	className="row"
																	style={{ gap: 8 }}
																>
																	<button
																		type="button"
																		className={`tgl${allowed ? " on" : ""}`}
																		onClick={() =>
																			void toggle(
																				current,
																				model,
																			)
																		}
																		aria-label={`Allow ${model.name}`}
																		data-testid={`allow-${current.id}-${model.id}`}
																	>
																		<i />
																	</button>
																	<span className="dim">
																		{allowed ? "yes" : "no"}
																	</span>
																</div>
															</td>
														</tr>
													);
												})}
											</tbody>
										</table>
									)}
								</div>
							</>
						) : null}
					</div>
				</div>
			)}
		</>
	);
}

function AgentsPane() {
	const [selected, setSelected] = useState("general");
	const current = agents.find((agent) => agent.name === selected) ?? agents[0]!;
	return (
		<>
			<PaneHead title="Agents">
				<Button className="btn-sm">Reload from disk</Button>
			</PaneHead>
			<div
				className="pane-b"
				style={{ display: "flex", gap: 0, padding: 0, overflow: "hidden" }}
			>
				<div className="mproviders" style={{ width: 240 }}>
					<div className="grp" style={{ padding: "10px 10px 6px" }}>
						Definitions
					</div>
					{agents.map((agent) => (
						<button
							type="button"
							key={agent.name}
							className={`pitem${selected === agent.name ? " on" : ""}`}
							onClick={() => setSelected(agent.name)}
						>
							<div className="nm">{agent.name}</div>
							<div className="st">{agent.layer}</div>
						</button>
					))}
				</div>
				<div className="pane-b">
					<div className="row" style={{ marginBottom: 14 }}>
						<div style={{ fontSize: 16, fontWeight: 600 }}>{current.name}</div>
						<Tag>{current.layer}</Tag>
						<span className="mono dim" style={{ fontSize: 11.5 }}>
							{current.source}
						</span>
					</div>
					<div className="grid2">
						<div className="card">
							<h3 className="card-h">Resolved</h3>
							<div className="kv">
								<span className="k">model</span>
								<span className="v">inherit install</span>
							</div>
							<div className="kv">
								<span className="k">thinking</span>
								<span className="v">medium</span>
							</div>
							<div className="kv">
								<span className="k">guard</span>
								<span className="v">no secrets in messages</span>
							</div>
							<div className="kv">
								<span className="k">guard</span>
								<span className="v">read-only outside workspace</span>
							</div>
						</div>
						<div className="card">
							<h3 className="card-h">Delegation</h3>
							<div className="kv">
								<span className="k">may send</span>
								<span className="v">child · peer</span>
							</div>
							<div className="kv">
								<span className="k">max agents</span>
								<span className="v">4</span>
							</div>
							<div className="kv">
								<span className="k">max depth</span>
								<span className="v">2</span>
							</div>
						</div>
					</div>
					<h2 className="gal-sub">Layer trace</h2>
					<div className="card">
						<div className="trace-row">
							<Tag tone="mute">built-in</Tag>
							<span>general</span>
						</div>
						<div className="trace-row">
							<Tag tone="mute">global</Tag>
							<span className="mono">agents/{current.name}.md</span>
						</div>
						<div className="trace-row">
							<Tag tone="mute">workspace</Tag>
							<span className="mono">.acornd/agents/{current.name}.md</span>
						</div>
					</div>
				</div>
			</div>
		</>
	);
}

function SecretsPane() {
	const [secrets, setSecrets] = useState<SecretRow[]>(initialSecrets);
	return (
		<>
			<PaneHead title="Secrets">
				<Button variant="primary" className="btn-sm">
					Add secret
				</Button>
			</PaneHead>
			<div className="pane-b">
				<div className="card table-card" style={{ padding: 0 }}>
					<table className="mtbl">
						<thead>
							<tr>
								<th>Name</th>
								<th>Scope</th>
								<th>Delivery</th>
								<th>Hosts</th>
								<th style={{ width: 130 }} />
							</tr>
						</thead>
						<tbody>
							{secrets.map((secret) => (
								<tr key={secret.name}>
									<td className="mono" style={{ color: "var(--fg)" }}>
										{secret.name}
									</td>
									<td>
										<Tag>{secret.scope}</Tag>
									</td>
									<td>
										<Tag
											tone={
												secret.delivery === "substitute" ? "warn" : "mute"
											}
										>
											{secret.delivery}
										</Tag>
									</td>
									<td className="mono">{secret.hosts}</td>
									<td>
										<div
											className="row"
											style={{ gap: 5, justifyContent: "flex-end" }}
										>
											<Button className="btn-sm">Rotate</Button>
											<Button
												className="btn-sm"
												onClick={() =>
													setSecrets((list) =>
														list.filter(
															(row) => row.name !== secret.name,
														),
													)
												}
											>
												Delete
											</Button>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</>
	);
}

function PeoplePane() {
	const [people, setPeople] = useState(peopleSeed);
	return (
		<>
			<PaneHead title="People">
				<Button variant="primary" className="btn-sm">
					Add person
				</Button>
			</PaneHead>
			<div className="pane-b">
				<div className="card table-card" style={{ padding: 0 }}>
					<table className="mtbl">
						<thead>
							<tr>
								<th>Email</th>
								<th>Role</th>
								<th>State</th>
								<th>Models</th>
								<th style={{ width: 100 }} />
							</tr>
						</thead>
						<tbody>
							{people.map((person) => (
								<tr key={person.email}>
									<td>
										<div style={{ color: "var(--fg)" }}>{person.name}</div>
										<div className="mono dim" style={{ fontSize: 11 }}>
											{person.email}
										</div>
									</td>
									<td>
										<Tag tone={person.role === "admin" ? "ok" : "mute"}>
											{person.role}
										</Tag>
									</td>
									<td>
										<Tag tone={person.state === "active" ? "ok" : "warn"}>
											{person.state}
										</Tag>
									</td>
									<td className="mono">{person.models}</td>
									<td>
										<div
											className="row"
											style={{ gap: 5, justifyContent: "flex-end" }}
										>
											<Button
												className="btn-sm"
												onClick={() =>
													setPeople((list) =>
														list.map((row) =>
															row.email === person.email
																? {
																		...row,
																		state:
																			row.state === "revoked"
																				? "active"
																				: "revoked",
																	}
																: row,
														),
													)
												}
											>
												{person.state === "revoked" ? "Restore" : "Revoke"}
											</Button>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</>
	);
}

function RemotePane() {
	return (
		<>
			<PaneHead title="Remote access" />
			<div className="pane-b">
				<div className="card">
					<div className="row" style={{ marginBottom: 12 }}>
						<span style={{ fontSize: 14, fontWeight: 600 }}>Remote access</span>
						<Tag tone="warn">not running</Tag>
					</div>
					<div className="frow">
						<span className="field-label">Door</span>
						<span className="mono dim" style={{ fontSize: 12 }}>
							127.0.0.1:7777 ← cloudflared
						</span>
					</div>
					<div className="frow">
						<span className="field-label">Hostname</span>
						<div className="input" style={{ maxWidth: 260 }}>
							acornd.waisman.dev
						</div>
					</div>
					<div className="frow">
						<span className="field-label">API token</span>
						<div className="row">
							<Tag tone="ok">on file</Tag>
							<span className="mono dim" style={{ fontSize: 11.5 }}>
								saved 2 days ago
							</span>
							<Button className="btn-sm">Forget</Button>
						</div>
					</div>
					<div className="row" style={{ marginTop: 12 }}>
						<Button className="btn-sm">Preview changes</Button>
						<Button variant="primary" className="btn-sm">
							Apply
						</Button>
						<Button className="btn-sm">Check</Button>
					</div>
				</div>
			</div>
		</>
	);
}

function UpdatesPane() {
	return (
		<>
			<PaneHead title="Updates" />
			<div className="pane-b">
				<div className="card">
					<div className="row" style={{ marginBottom: 12 }}>
						<span style={{ fontSize: 14, fontWeight: 600 }}>Updates</span>
						<Tag tone="warn">1 available</Tag>
					</div>
					<div className="grid2">
						<div className="card" style={{ background: "var(--rail)" }}>
							<div className="mono dim" style={{ fontSize: 11.5 }}>
								running
							</div>
							<div className="mono" style={{ fontSize: 15, marginTop: 3 }}>
								v0.14.2
							</div>
						</div>
						<div
							className="card"
							style={{
								background: "var(--accent-soft)",
								borderColor: "var(--accent-line)",
							}}
						>
							<div className="mono dim" style={{ fontSize: 11.5 }}>
								latest
							</div>
							<div
								className="mono"
								style={{ fontSize: 15, marginTop: 3, color: "var(--accent)" }}
							>
								v0.14.4
							</div>
						</div>
					</div>
					<div className="row" style={{ marginTop: 14 }}>
						<Button variant="primary" className="btn-sm">
							Install
						</Button>
						<Button className="btn-sm">Check now</Button>
						<Button className="btn-sm">Notes</Button>
						<Button className="btn-sm">Rollback</Button>
					</div>
				</div>
			</div>
		</>
	);
}
