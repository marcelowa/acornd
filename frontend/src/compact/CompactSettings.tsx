import { useCallback, useEffect, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { ProviderInfo } from "../bridge";
import { ProviderLoginDialog } from "../components/ProviderLoginDialog";
import { parseRemoteStatus } from "../onboardingData";
import { parseProviderAllowlist, parseProviderCatalog } from "../providerData";
import type { ThemeChoice } from "../preferences";
import type { SetupPane } from "../settings/setupData";
import { RealAgentsPane } from "../settings/RealAgentsPane";
import { RealPeoplePane } from "../settings/RealPeoplePane";
import { RealRemotePane } from "../settings/RealRemotePane";
import { RealSecretsPane } from "../settings/RealSecretsPane";
import { RealUpdatesPane } from "../settings/RealUpdatesPane";
import { secretCount } from "../settings/settingsData";
import {
	parseAgentsData,
	parseDefaultsState,
	parsePeopleAnswer,
	parseSecretsAnswer,
	parseUpdateStatus,
} from "../slice8Data";
import { useProviderSettings } from "../useProviderSettings";
import { RealDefaultsPane, RealModelsPane } from "../views/Settings";

export type CompactSettingsPane =
	| "defaults"
	| "models"
	| "agents"
	| "secrets"
	| "people"
	| "remote"
	| "updates";

interface SettingsCounts {
	defaults?: string | undefined;
	models?: string | undefined;
	agents?: string | undefined;
	secrets?: string | undefined;
	people?: string | undefined;
	remote?: string | undefined;
	updates?: string | undefined;
}

export function CompactSettingsList({
	onOpen,
	onSignOut,
	workspace,
	gatewayId,
}: {
	onOpen: (pane: CompactSettingsPane) => void;
	onSignOut?: (() => Promise<void>) | undefined;
	workspace: string;
	gatewayId?: string | undefined;
}) {
	const [counts, setCounts] = useState<SettingsCounts>({});
	const [admin, setAdmin] = useState(false);
	const [signingOut, setSigningOut] = useState(false);
	const [signOutError, setSignOutError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		const text = (value: unknown): string | undefined =>
			typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
		void Promise.allSettled([
			desktopBridge().providerCatalog(workspace),
			desktopBridge().providerAllowlist(),
			desktopBridge().loadWorkspace(workspace),
			desktopBridge().workspaceAgents(workspace),
			desktopBridge().listSecrets(workspace),
			desktopBridge().listPeople(),
			desktopBridge().remoteStatus(),
			desktopBridge().updateStatus(),
		]).then((results) => {
			if (!alive) return;
			const next: SettingsCounts = {};
			const [
				catalogRaw,
				allowRaw,
				stateRaw,
				agentsRaw,
				secretsRaw,
				peopleRaw,
				remoteRaw,
				updateRaw,
			] = results;
			if (catalogRaw?.status === "fulfilled" && allowRaw?.status === "fulfilled") {
				const catalog = parseProviderCatalog(catalogRaw.value);
				const allow = parseProviderAllowlist(allowRaw.value);
				const allowed = catalog.reduce(
					(total, provider) => total + (allow[provider.id]?.length ?? 0),
					0,
				);
				if (allowed > 0) next.models = `${allowed} allowed`;
			}
			if (stateRaw?.status === "fulfilled") {
				const parsedDefaults = parseDefaultsState(stateRaw.value);
				const rawRecord =
					typeof stateRaw.value === "object" && stateRaw.value !== null
						? (stateRaw.value as Record<string, unknown>)
						: {};
				setAdmin(parsedDefaults.admin || rawRecord.admin === true);
				const record =
					typeof stateRaw.value === "object" && stateRaw.value !== null
						? (stateRaw.value as Record<string, unknown>)
						: {};
				const model =
					typeof record.defaultModel === "object" && record.defaultModel !== null
						? (record.defaultModel as Record<string, unknown>)
						: typeof record.installDefaults === "object" &&
							  record.installDefaults !== null
							? (() => {
									const install = record.installDefaults as Record<
										string,
										unknown
									>;
									return typeof install.model === "object" &&
										install.model !== null
										? (install.model as Record<string, unknown>)
										: undefined;
								})()
							: undefined;
				const provider = model !== undefined ? text(model.provider) : undefined;
				const modelId = model !== undefined ? text(model.modelId) : undefined;
				if (provider !== undefined && modelId !== undefined) {
					next.defaults = `${provider} / ${modelId}`;
				}
			}
			if (agentsRaw?.status === "fulfilled") {
				const agents = parseAgentsData(agentsRaw.value);
				next.agents = String(agents.agents.length);
			}
			if (secretsRaw?.status === "fulfilled") {
				next.secrets = String(secretCount(parseSecretsAnswer(secretsRaw.value)));
			}
			if (peopleRaw?.status === "fulfilled") {
				next.people = String(parsePeopleAnswer(peopleRaw.value).people.length);
			}
			if (remoteRaw?.status === "fulfilled") {
				const remote = parseRemoteStatus(remoteRaw.value);
				next.remote = remote.configured ? "configured" : "not configured";
			}
			if (updateRaw?.status === "fulfilled") {
				const update = parseUpdateStatus(updateRaw.value);
				if (update.available === true) next.updates = "1 available";
			}
			setCounts(next);
		});
		return () => {
			alive = false;
		};
	}, [workspace, gatewayId]);

	const signOut = async (): Promise<void> => {
		if (onSignOut === undefined || signingOut) return;
		setSigningOut(true);
		setSignOutError(null);
		try {
			await onSignOut();
		} catch (caught) {
			setSignOutError(errorSentence(caught));
			setSigningOut(false);
		}
	};

	const link = (pane: CompactSettingsPane, label: string, value?: string) => (
		<button
			type="button"
			className="mrow-link"
			onClick={() => onOpen(pane)}
			data-testid={`settings-pane-${pane}`}
		>
			<span>{label}</span>
			<span className="spacer" />
			{value !== undefined ? <span className="val">{value}</span> : null}
			<span className="chev">›</span>
		</button>
	);

	return (
		<div className="mscroll plain compact-settings-list" data-testid="settings">
			<div className="msec-h">Session</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("defaults", "Defaults", counts.defaults)}
				{link("models", "Models & providers", counts.models)}
				{link("agents", "Agents", counts.agents)}
			</div>
			<div className="msec-h">Access</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("secrets", "Secrets", counts.secrets)}
				{admin ? link("people", "People", counts.people) : null}
			</div>
			<div className="msec-h">Install</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("remote", "Remote access", counts.remote)}
				{link("updates", "Updates", counts.updates)}
			</div>
			{onSignOut !== undefined ? (
				<>
					<div className="msec-h">Browser</div>
					<div className="mcard" style={{ marginTop: 0 }}>
						<button
							type="button"
							className="mrow-link"
							disabled={signingOut}
							onClick={() => void signOut()}
							data-testid="web-sign-out"
						>
							<span>{signingOut ? "Signing out…" : "Sign out"}</span>
						</button>
					</div>
				</>
			) : null}
			{signOutError !== null ? (
				<div className="mstrip err" role="alert" data-testid="web-sign-out-error">
					<span className="txt">{signOutError}</span>
				</div>
			) : null}
			<div className="mclear" />
		</div>
	);
}

export function CompactSettingsPane({
	pane,
	gatewayId,
	workspace,
	themeChoice,
	onThemeChange,
	onOpenPane,
	onOpenReleases,
}: {
	pane: CompactSettingsPane;
	gatewayId: string | undefined;
	workspace: string;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
	onOpenPane?: ((pane: SetupPane) => void) | undefined;
	onOpenReleases?: (() => void) | undefined;
}) {
	const relay = useCallback((value: string | undefined) => {
		void value;
	}, []);
	const [connectTarget, setConnectTarget] = useState<ProviderInfo | null>(null);
	const settings = useProviderSettings(true, gatewayId, workspace);
	const admin = settings.state?.admin === true || settings.defaultsState?.admin === true;
	const visiblePane = pane === "people" && !admin ? "defaults" : pane;
	const closeLogin = (): void => {
		setConnectTarget(null);
		settings.closeLogin();
	};
	return (
		<div className="mscroll plain compact-pane" data-testid={`settings-${pane}`}>
			<div className="compact-pane-inner">
				{visiblePane === "defaults" ? (
					<RealDefaultsPane
						settings={settings}
						admin={admin}
						gatewayId={gatewayId}
						workspace={workspace}
						themeChoice={themeChoice}
						onThemeChange={onThemeChange}
						onOpenPane={onOpenPane}
					/>
				) : null}
				{visiblePane === "models" ? (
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
				) : null}
				{visiblePane === "agents" ? (
					<RealAgentsPane gatewayId={gatewayId} workspace={workspace} onCount={relay} />
				) : null}
				{visiblePane === "secrets" ? (
					<RealSecretsPane gatewayId={gatewayId} workspace={workspace} onCount={relay} />
				) : null}
				{visiblePane === "people" && admin ? (
					<RealPeoplePane gatewayId={gatewayId} workspace={workspace} onCount={relay} />
				) : null}
				{visiblePane === "remote" ? <RealRemotePane gatewayId={gatewayId} /> : null}
				{visiblePane === "updates" ? (
					<RealUpdatesPane
						gatewayId={gatewayId}
						onCount={relay}
						onOpenReleases={onOpenReleases}
					/>
				) : null}
			</div>
			{(connectTarget !== null || settings.authFlow !== undefined) && (
				<ProviderLoginDialog
					pending={connectTarget}
					settings={settings}
					onClose={closeLogin}
					onRetry={() => {
						const provider = settings.authFlow?.provider ?? connectTarget;
						settings.closeLogin();
						setConnectTarget(provider);
					}}
				/>
			)}
		</div>
	);
}
