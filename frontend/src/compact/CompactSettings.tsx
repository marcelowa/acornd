import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorSentence } from "../bridge";
import type { ProviderInfo } from "../bridge";
import { ProviderLoginDialog } from "../components/ProviderLoginDialog";
import type { ThemeChoice } from "../preferences";
import { CompactModels } from "./CompactModels";
import { RealAccountPane } from "../settings/RealAccountPane";
import { RealDevicesPane } from "../settings/RealDevicesPane";
import { RealPeoplePane } from "../settings/RealPeoplePane";
import { RealRemotePane } from "../settings/RealRemotePane";
import { RealSecretsPane } from "../settings/RealSecretsPane";
import { RealUpdatesPane } from "../settings/RealUpdatesPane";
import {
	loadCounts,
	paneKey,
	paneSnapshot,
	preloadPane,
	settingsKeys,
	type CountsResource,
	type ProviderBase,
	type SettingsPaneId,
} from "../settings/loaders";
import { useSettingsCache, useSettingsResource } from "../settings/settingsCache";
import { captureScrollState, restoreScrollState, type ScrollState } from "../lib/scrollMemory";
import { useProviderSettings } from "../useProviderSettings";
import { RealDefaultsPane } from "../views/Settings";

export type CompactSettingsPane = SettingsPaneId;

export const COMPACT_PANE_TITLES: Record<CompactSettingsPane, string> = {
	defaults: "Defaults",
	models: "Models & providers",
	secrets: "Secrets",
	people: "People",
	account: "Account",
	devices: "Devices",
	remote: "Remote access",
	updates: "Updates",
};

export function CompactSettingsList({
	onOpen,
	onSignOut,
	onOpenGateways,
	gatewayName,
	counts,
	admin,
}: {
	onOpen: (pane: CompactSettingsPane) => void;
	onSignOut?: (() => Promise<void>) | undefined;
	onOpenGateways?: (() => void) | undefined;
	gatewayName?: string | undefined;
	counts: Partial<Record<CompactSettingsPane, string | undefined>>;
	admin: boolean;
}) {
	const [signingOut, setSigningOut] = useState(false);
	const [signOutError, setSignOutError] = useState<string | null>(null);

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
		<div className="compact-settings-list" data-testid="settings">
			<div className="msec-h">Session</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("defaults", "Defaults", counts.defaults)}
				{link("models", "Models & providers", counts.models)}
			</div>
			<div className="msec-h">Access</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("secrets", "Secrets", counts.secrets)}
				{admin ? link("people", "People", counts.people) : null}
			</div>
			<div className="msec-h">Account</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("account", "Account")}
				{link("devices", "Devices")}
			</div>
			<div className="msec-h">Install</div>
			<div className="mcard" style={{ marginTop: 0 }}>
				{link("remote", "Remote access", counts.remote)}
				{link("updates", "Updates", counts.updates)}
				{onOpenGateways === undefined ? null : (
					<button
						type="button"
						className="mrow-link"
						onClick={onOpenGateways}
						data-testid="settings-gateways"
					>
						<span>Gateways</span>
						<span className="spacer" />
						{gatewayName !== undefined && gatewayName !== "" ? (
							<span className="val">{gatewayName}</span>
						) : null}
						<span className="chev">›</span>
					</button>
				)}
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
	providerId,
	onOpenProvider,
	headerSlot,
	gatewayId,
	workspace,
	themeChoice,
	onThemeChange,
	onOpenReleases,
	onCount,
}: {
	pane: CompactSettingsPane;
	providerId: string | undefined;
	onOpenProvider: (providerId: string) => void;
	headerSlot: HTMLElement | null;
	gatewayId: string | undefined;
	workspace: string;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
	onOpenReleases?: (() => void) | undefined;
	onCount?: ((pane: CompactSettingsPane, value: string | undefined) => void) | undefined;
}) {
	const [connectTarget, setConnectTarget] = useState<ProviderInfo | null>(null);
	const settings = useProviderSettings(true, gatewayId, workspace);
	const admin = settings.state?.admin === true || settings.defaultsState?.admin === true;
	const visiblePane = pane === "people" && !admin ? "defaults" : pane;
	const closeLogin = (): void => {
		setConnectTarget(null);
		settings.closeLogin();
	};
	const report = useCallback(
		(value: string | undefined) => onCount?.(pane, value),
		[onCount, pane],
	);
	return (
		<div className="compact-pane" data-testid={`settings-${pane}`}>
			<div className="compact-pane-inner">
				{visiblePane === "defaults" ? (
					<RealDefaultsPane
						settings={settings}
						themeChoice={themeChoice}
						onThemeChange={onThemeChange}
					/>
				) : null}
				{visiblePane === "models" ? (
					<CompactModels
						settings={settings}
						providerId={providerId}
						onOpenProvider={onOpenProvider}
						headerSlot={headerSlot}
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
				{visiblePane === "secrets" ? (
					<RealSecretsPane
						gatewayId={gatewayId}
						workspace={workspace}
						admin={admin}
						onCount={report}
					/>
				) : null}
				{visiblePane === "people" && admin ? (
					<RealPeoplePane gatewayId={gatewayId} workspace={workspace} onCount={report} />
				) : null}
				{visiblePane === "account" ? <RealAccountPane /> : null}
				{visiblePane === "devices" ? <RealDevicesPane gatewayId={gatewayId} /> : null}
				{visiblePane === "remote" ? <RealRemotePane gatewayId={gatewayId} /> : null}
				{visiblePane === "updates" ? (
					<RealUpdatesPane
						gatewayId={gatewayId}
						onCount={report}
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

type Shown =
	| { kind: "list" }
	| { kind: "pane"; pane: CompactSettingsPane; provider?: string | undefined };

function shownKey(shown: Shown): string {
	return shown.kind === "list" ? "list" : `pane:${shown.pane}:${shown.provider ?? ""}`;
}

export function CompactSettingsScreen({
	pane,
	providerId,
	onOpenProvider,
	gatewayId,
	gatewayName,
	workspace,
	themeChoice,
	onThemeChange,
	onOpenPane,
	onOpenReleases,
	onOpenGateways,
	onBack,
	onSignOut,
}: {
	pane: CompactSettingsPane | undefined;
	providerId: string | undefined;
	onOpenProvider: (providerId: string) => void;
	gatewayId: string | undefined;
	gatewayName: string;
	workspace: string;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
	onOpenPane: (pane: CompactSettingsPane) => void;
	onOpenReleases: () => void;
	onOpenGateways: () => void;
	onBack: () => void;
	onSignOut?: (() => Promise<void>) | undefined;
}) {
	const cache = useSettingsCache();
	const context = useMemo(() => ({ gatewayId, workspace }), [gatewayId, workspace]);
	const countsKey = useMemo(
		() => settingsKeys.counts(gatewayId, workspace),
		[gatewayId, workspace],
	);
	const countsResource = useSettingsResource<CountsResource>(countsKey, () =>
		loadCounts(workspace),
	);
	const [shown, setShown] = useState<Shown>(() => {
		if (pane === undefined || !(pane in COMPACT_PANE_TITLES)) return { kind: "list" };
		return { kind: "pane", pane, provider: providerId };
	});
	const [localCounts, setLocalCounts] = useState<
		Partial<Record<CompactSettingsPane, string | undefined>>
	>({});
	const [, setTick] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef(new Map<string, ScrollState>());
	const shownRef = useRef(shown);
	shownRef.current = shown;
	const targetPane =
		pane !== undefined && pane in COMPACT_PANE_TITLES
			? (pane as CompactSettingsPane)
			: undefined;
	const targetProvider = targetPane === "models" ? providerId : undefined;
	const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);

	const swap = useCallback((next: Shown): void => {
		if (shownKey(shownRef.current) === shownKey(next)) return;
		const state = captureScrollState(rootRef.current);
		if (state !== undefined) scrollRef.current.set(shownKey(shownRef.current), state);
		shownRef.current = next;
		setShown(next);
	}, []);

	const isReady = useCallback(
		(target: CompactSettingsPane): boolean => paneSnapshot(cache, target, context).ready,
		[cache, context],
	);

	useEffect(() => {
		if (targetPane !== undefined) void preloadPane(cache, targetPane, context);
	}, [cache, context, targetPane]);

	useEffect(() => {
		if (targetPane === undefined) return;
		return cache.subscribe(paneKey(targetPane, context), () => setTick((value) => value + 1));
	}, [cache, context, targetPane]);

	useEffect(() => {
		if (shown.kind === "pane" && targetPane === undefined) swap({ kind: "list" });
		if (targetPane === undefined || !isReady(targetPane)) return;
		swap({ kind: "pane", pane: targetPane, provider: targetProvider });
	});

	useLayoutEffect(() => {
		// One element scrolls every screen here, so a screen seen for the first time starts at the top.
		restoreScrollState(
			rootRef.current,
			scrollRef.current.get(shownKey(shown)) ?? { entries: [{ top: 0, left: 0 }] },
		);
	}, [shown]);

	const targetLoading =
		targetPane !== undefined &&
		(shown.kind !== "pane" ||
			shown.pane !== targetPane ||
			shown.provider !== targetProvider ||
			paneSnapshot(cache, targetPane, context).loading);
	const providerName =
		targetProvider === undefined
			? undefined
			: cache
					.snapshot<ProviderBase>(settingsKeys.providers(gatewayId, workspace))
					.data?.providers.find((provider) => provider.id === targetProvider)?.name;
	const title =
		providerName ?? (targetPane === undefined ? "Settings" : COMPACT_PANE_TITLES[targetPane]);
	const counts = { ...(countsResource.data?.counts ?? {}), ...localCounts };
	const admin = countsResource.data?.admin === true;
	const onCount = useCallback((which: CompactSettingsPane, value: string | undefined) => {
		setLocalCounts((current) => ({ ...current, [which]: value }));
	}, []);

	return (
		<div className="compact-screen compact-settings-screen">
			<header className="mscreen-head">
				<button type="button" className="mback" aria-label="Back" onClick={onBack}>
					‹
				</button>
				<div className="mtitle-wrap">
					<div className="mtitle">{title}</div>
					{gatewayName !== "" ? <div className="msub">{gatewayName}</div> : null}
				</div>
				{targetLoading ? (
					<div
						className="mscreen-progress"
						role="progressbar"
						aria-label="Loading settings"
						data-testid="settings-progress"
					/>
				) : null}
				{targetPane === "models" ? <div className="mright" ref={setHeaderSlot} /> : null}
			</header>
			<div ref={rootRef} className="mscroll plain compact-settings-scroll">
				{shown.kind === "list" ? (
					<CompactSettingsList
						counts={counts}
						admin={admin}
						gatewayName={gatewayName}
						onOpen={onOpenPane}
						onOpenGateways={onOpenGateways}
						onSignOut={onSignOut}
					/>
				) : (
					<CompactSettingsPane
						pane={shown.pane}
						providerId={shown.provider}
						onOpenProvider={onOpenProvider}
						headerSlot={headerSlot}
						gatewayId={gatewayId}
						workspace={workspace}
						themeChoice={themeChoice}
						onThemeChange={onThemeChange}
						onOpenReleases={onOpenReleases}
						onCount={onCount}
					/>
				)}
			</div>
		</div>
	);
}
