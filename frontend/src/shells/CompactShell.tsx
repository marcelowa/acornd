import { useEffect, useState, type ReactNode } from "react";
import type { ThemeChoice } from "../preferences";
import { useActiveWorkspace } from "../workspaceScope";
import { desktopBridge } from "../bridge";
import type { HostCapabilities, InputCapabilities, LayoutMode } from "../bridge";
import type { NavigationHost, RouteTarget } from "../routes";
import type { ConsoleController } from "../consoleController";
import { Button, Dot } from "../components/primitives";
import { SecretRequestDialog } from "../components/SecretRequestDialog";
import { RealComposer } from "../composer/RealComposer";
import { Composer } from "../composer/Composer";
import { RealInspector } from "../inspector/RealInspector";
import { retryGateway } from "../gateways";
import { Transcript } from "../transcript/Transcript";
import { BottomSheet } from "../compact/BottomSheet";
import { KebabIcon, ScanSearchIcon, SettingsIcon } from "../components/icons";
import { CompactGateways } from "../compact/CompactGateways";
import { CompactRuns } from "../compact/CompactRuns";
import {
	CompactSettingsList,
	CompactSettingsPane,
	type CompactSettingsPane as SettingsPaneName,
} from "../compact/CompactSettings";
import { CompactSessions } from "../compact/CompactSessions";
import { CompactWorkspaces } from "../compact/CompactWorkspaces";
import { SessionMenuSheet } from "../compact/SessionMenuSheet";

const PANE_TITLES: Record<SettingsPaneName, string> = {
	defaults: "Defaults",
	models: "Models & providers",
	agents: "Agents",
	secrets: "Secrets",
	people: "People",
	remote: "Remote access",
	updates: "Updates",
};

function useVisualViewportHeight(): number | null {
	const [height, setHeight] = useState<number | null>(null);
	useEffect(() => {
		const update = (): void => {
			const viewport = window.visualViewport;
			if (viewport === null || viewport === undefined) {
				setHeight(null);
				return;
			}
			setHeight(Math.round(viewport.height));
		};
		update();
		window.visualViewport?.addEventListener("resize", update);
		window.visualViewport?.addEventListener("scroll", update);
		window.addEventListener("resize", update);
		return () => {
			window.visualViewport?.removeEventListener("resize", update);
			window.visualViewport?.removeEventListener("scroll", update);
			window.removeEventListener("resize", update);
		};
	}, []);
	return height;
}

function ScreenHeader({
	title,
	subtitle,
	onBack,
	right,
}: {
	title: string;
	subtitle?: string | undefined;
	onBack: () => void;
	right?: ReactNode | undefined;
}) {
	return (
		<header className="mscreen-head">
			<button type="button" className="mback" aria-label="Back" onClick={onBack}>
				‹
			</button>
			<div className="mtitle-wrap">
				<div className="mtitle">{title}</div>
				{subtitle !== undefined && subtitle !== "" ? (
					<div className="msub">{subtitle}</div>
				) : null}
			</div>
			{right !== undefined ? <div className="mright">{right}</div> : null}
		</header>
	);
}

function PreviewInspector() {
	return (
		<aside className="inspector" data-testid="inspector">
			<div className="sec">
				<div className="sec-h">Run</div>
				<div className="kv">
					<span className="k">state</span>
					<span className="v strong">running</span>
				</div>
				<div className="kv">
					<span className="k">started</span>
					<span className="v">14:02:11</span>
				</div>
				<div className="kv">
					<span className="k">elapsed</span>
					<span className="v">2m 14s</span>
				</div>
				<div className="kv">
					<span className="k">model</span>
					<span className="v">anthropic / sonnet-4.5</span>
				</div>
				<div className="kv">
					<span className="k">thinking</span>
					<span className="v">medium</span>
				</div>
				<div className="kv">
					<span className="k">engine</span>
					<span className="v">bwrap</span>
				</div>
			</div>
			<div className="sec">
				<div className="sec-h">Usage</div>
				<div className="kv">
					<span className="k">input</span>
					<span className="v">18.2k tok</span>
				</div>
				<div className="kv">
					<span className="k">output</span>
					<span className="v">1.4k tok</span>
				</div>
				<div className="kv">
					<span className="k">cost</span>
					<span className="v strong">$0.42</span>
				</div>
				<div className="bar">
					<i style={{ width: "41%" }} />
				</div>
				<div className="kv">
					<span className="k">context</span>
					<span className="v">82k / 200k</span>
				</div>
			</div>
			<div className="sec">
				<div className="sec-h">This session</div>
				<div className="kv">
					<span className="k">runs</span>
					<span className="v">9 ok · 1 failed</span>
				</div>
				<div className="kv">
					<span className="k">subagents</span>
					<span className="v">2</span>
				</div>
			</div>
		</aside>
	);
}

function CompactConsole({
	controller,
	navigation,
	input,
}: {
	controller: ConsoleController;
	navigation: NavigationHost;
	input: InputCapabilities;
}) {
	const {
		realMode,
		real,
		gateway,
		gatewayState,
		multiGateway,
		entries,
		selected,
		selectedId,
		title,
		inspectorOpen,
		agent,
		model,
		effort,
		text,
		setText,
		picker,
		focusSignal,
		composerInputRef,
		composerFileInputRef,
		composerSending,
		commands,
	} = controller;
	const [sessionMenuOpen, setSessionMenuOpen] = useState(false);

	if (gateway === undefined || gatewayState !== "connected") {
		return (
			<div className="mgw-state" data-testid="gateway-state">
				{gateway === undefined ? (
					<>
						<div className="mgw-strip">
							<Dot tone="idle" />
							<span>No gateway</span>
							<span className="spacer" />
							{multiGateway ? (
								<Button
									className="btn-sm"
									onClick={() => void commands.run("gateway.connect")}
								>
									Connect gateway…
								</Button>
							) : null}
						</div>
						<div className="mgw-center" />
					</>
				) : gatewayState === "connecting" ? (
					<>
						<div className="mgw-strip">
							<Dot tone="run" />
							<span>Connecting to {gateway.name}…</span>
							<span className="spacer" />
							<span className="addr">{gateway.address}</span>
						</div>
						<div className="mgw-center">GET /api/session</div>
					</>
				) : gatewayState === "offline" || gatewayState === "unauthorized" ? (
					<>
						<div className="mgw-strip err">
							<Dot tone="err" />
							<span>
								{gatewayState === "offline"
									? `No answer from ${gateway.address}`
									: "Token rejected"}
							</span>
							<span className="spacer" />
							<Button className="btn-sm" onClick={() => retryGateway()}>
								Retry
							</Button>
							{multiGateway ? (
								<Button
									className="btn-sm"
									onClick={() => void commands.run("view.gateways")}
								>
									Gateways…
								</Button>
							) : null}
						</div>
						<div className="mgw-center">
							{gatewayState === "offline" ? gateway.address : gateway.name}
						</div>
					</>
				) : (
					<>
						<div className="mgw-strip">
							<Dot tone="idle" />
							<span>No gateway</span>
						</div>
						<div className="mgw-center" />
					</>
				)}
			</div>
		);
	}

	const workspace = real.workspace;
	const workspaceName = realMode ? (workspace?.name ?? real.workspaceName) : "acornd";
	const selectedConversation = realMode
		? real.conversations.find((item) => item.id === real.selectedConversationId)
		: undefined;
	const headerTone = realMode
		? workspace?.status === "failed"
			? "err"
			: workspace?.status === "opening"
				? "run"
				: selectedConversation?.running === true || real.running
					? "run"
					: "ok"
		: (selected?.tone ?? "run");
	const subtitleText = realMode
		? workspace?.status !== undefined && workspace.status !== ""
			? `${workspaceName} · ${workspace.status}`
			: workspaceName
		: workspaceName;
	const conversationId = realMode ? real.selectedConversationId : selectedId;
	const blockedButton =
		realMode && real.composerBlocked !== null
			? real.composerBlocked === "no-provider"
				? "Connect a provider"
				: "Choose models"
			: "";

	const openSessions = (): void => {
		void navigation.open({ kind: "sessions" });
	};

	return (
		<div className="compact-console-screen">
			<header className="mhead">
				<button
					type="button"
					className="micon"
					aria-label="Sessions"
					onClick={openSessions}
					data-testid="compact-sessions"
				>
					<span className="hamb">
						<i />
						<i />
						<i />
					</span>
				</button>
				<div className="mtitle-wrap">
					<div className="mtitle">{title}</div>
					<div className="msub">
						<Dot tone={headerTone} /> {subtitleText}
					</div>
				</div>
				<button
					type="button"
					className="micon"
					aria-label="Settings"
					title="Settings"
					onClick={() => void commands.run("view.settings")}
					data-testid="settings-open"
				>
					<SettingsIcon />
				</button>
				<button
					type="button"
					className={`micon${inspectorOpen ? " on" : ""}`}
					aria-label="Inspector"
					title="Inspector"
					aria-pressed={inspectorOpen}
					onClick={() => void commands.run("view.inspector")}
					data-testid="inspector-toggle"
				>
					<ScanSearchIcon />
				</button>
				<button
					type="button"
					className="micon"
					aria-label="Session menu"
					title="Session menu"
					onClick={() => setSessionMenuOpen(true)}
					data-testid="compact-session-menu"
				>
					<KebabIcon />
				</button>
			</header>

			{realMode && real.workspaceError !== null ? (
				<div className="mstrip err" role="alert" data-testid="workspace-error">
					<Dot tone="err" />
					<div className="txt">
						<span dir="auto">{real.workspaceError}</span>
					</div>
					<button type="button" className="mbtn small" onClick={real.retryWorkspace}>
						Retry
					</button>
				</div>
			) : null}
			{realMode && real.transcriptError !== null ? (
				<div className="mstrip err" role="alert" data-testid="stream-state">
					<Dot tone="err" />
					<div className="txt">
						<span dir="auto">{real.transcriptError}</span>
						{real.streamState === "reconnecting" ? (
							<span className="sub">Reconnecting…</span>
						) : null}
					</div>
					<button type="button" className="mbtn small" onClick={real.reconnectStream}>
						Retry
					</button>
				</div>
			) : null}
			{realMode && real.conversationError !== null ? (
				<div className="mstrip err" role="alert" data-testid="conversation-error">
					<Dot tone="err" />
					<div className="txt">
						<span dir="auto">{real.conversationError}</span>
					</div>
					<button
						type="button"
						className="mbtn small"
						onClick={real.clearConversationError}
					>
						Dismiss
					</button>
				</div>
			) : null}
			{realMode && real.composerBlocked !== null ? (
				<div className="mstrip err" role="status" data-testid="composer-blocked">
					<Dot tone="err" />
					<div className="txt">
						<span>
							{real.composerBlocked === "no-provider"
								? "No provider connected"
								: "No model allowed"}
						</span>
					</div>
					<button
						type="button"
						className="mbtn small"
						onClick={() => void navigation.open({ kind: "settings", pane: "models" })}
					>
						{blockedButton}
					</button>
				</div>
			) : null}

			{realMode && real.loadingWorkspace ? (
				<div className="waking" data-testid="workspace-waking">
					<div className="waking-ind" aria-hidden="true" />
					<div className="waking-h">
						Opening {real.workspace?.title ?? real.workspaceName}
					</div>
					<div className="waking-s">
						{real.workspace?.stage !== undefined && real.workspace.stage !== ""
							? real.workspace.stage
							: "starting"}
					</div>
				</div>
			) : (
				<>
					<div className="compact-transcript">
						{realMode &&
						!real.loadingWorkspace &&
						real.workspaceError === null &&
						real.conversations.length === 0 ? (
							<div className="mempty" data-testid="empty-console">
								<div className="waking-h">No sessions yet</div>
								{commands.available("session.new") ? (
									<button
										type="button"
										className="mbtn primary"
										onClick={() => void commands.run("session.new")}
										data-testid="empty-new-session"
									>
										New session
									</button>
								) : null}
							</div>
						) : (
							<Transcript
								entries={realMode ? real.entries : entries}
								commands={commands}
								actionsVisible
								working={realMode ? real.working : false}
								{...(realMode
									? {
											paging: {
												hasEarlier: real.hasEarlier,
												loadingEarlier: real.loadingEarlier,
												onLoadEarlier: () => {
													void real.loadEarlier();
												},
												resetKey: `${real.workspaceName}:${real.selectedConversationId ?? ""}`,
											},
										}
									: {})}
							/>
						)}
					</div>
					{picker !== null ? (
						<div
							className="msheet-scrim compact-picker-scrim"
							onClick={() => void commands.run("composer.close.picker")}
						/>
					) : null}
					<div className="compact-composer-wrap">
						{realMode ? (
							<RealComposer
								commands={commands}
								picker={picker}
								keyboardSend={false}
								input={input}
								slashCommands={real.commands}
								ambient={real.ambient}
								workerError={real.workerError}
								harnessDown={real.harnessDown}
								contextUsed={real.contextUsed}
								contextWindow={real.contextWindow}
								text={real.composerText}
								onText={real.setComposerText}
								attachments={real.attachments}
								onRemoveAttachment={real.removeAttachment}
								queuedRows={real.queuedRows}
								onCancelQueued={(submissionId) => {
									void real.cancelQueued(submissionId);
								}}
								draftStamp={real.draftStamp}
								chips={real.composerChips}
								pins={real.pins}
								blocked={real.composerBlocked}
								running={real.running}
								working={real.working}
								sending={composerSending}
								inputRef={composerInputRef}
								fileInputRef={composerFileInputRef}
								focusSignal={focusSignal}
								compact
							/>
						) : (
							<Composer
								commands={commands}
								picker={picker}
								keyboardSend={false}
								agent={agent}
								model={model}
								effort={effort}
								text={text}
								onText={setText}
							/>
						)}
					</div>
				</>
			)}
			{sessionMenuOpen ? (
				<SessionMenuSheet
					controller={controller}
					conversationId={conversationId}
					onClose={() => setSessionMenuOpen(false)}
					onSecrets={() => {
						setSessionMenuOpen(false);
						void navigation.open({ kind: "settings", pane: "secrets" });
					}}
				/>
			) : null}
		</div>
	);
}

function GlobalSheets({ controller }: { controller: ConsoleController }) {
	const {
		realMode,
		real,
		renaming,
		setRenaming,
		commitRename,
		compactDialog,
		closeCompact,
		inspectorOpen,
		setInspectorOpen,
		commands,
	} = controller;
	const compactSheet =
		compactDialog !== null ? (
			<BottomSheet
				title="Compact this session?"
				testId="compact-sheet"
				onClose={() => {
					if (!compactDialog.applying) closeCompact();
				}}
				footer={
					<>
						<span className="spacer" />
						<button
							type="button"
							className="mbtn small"
							disabled={!commands.available("session.compact.cancel")}
							onClick={() => void commands.run("session.compact.cancel")}
							data-testid="compact-cancel"
						>
							Cancel
						</button>
						<button
							type="button"
							className="mbtn small primary"
							disabled={!commands.available("session.compact.confirm")}
							onClick={() => void commands.run("session.compact.confirm")}
							data-testid="compact-confirm"
						>
							{compactDialog.applying
								? "Compacting…"
								: compactDialog.preview !== undefined
									? `Compact ${compactDialog.preview.entries} entries`
									: "Compact"}
						</button>
					</>
				}
			>
				<div className="msheet-form">
					{compactDialog.loading ? (
						<div className="mempty" data-testid="compact-loading">
							Loading…
						</div>
					) : compactDialog.preview !== undefined ? (
						<>
							<div className="mgrid2">
								<div className="mstat-card">
									<div className="k">entries</div>
									<div className="v">{compactDialog.preview.entries}</div>
								</div>
								<div className="mstat-card">
									<div className="k">turns</div>
									<div className="v">{compactDialog.preview.turns}</div>
								</div>
							</div>
							{real.contextText !== undefined ? (
								<div className="msheet-note" data-testid="compact-context">
									{real.contextText}
								</div>
							) : null}
						</>
					) : null}
					{compactDialog.error !== undefined ? (
						<div className="merr" role="alert" data-testid="compact-error">
							{compactDialog.error}
						</div>
					) : null}
				</div>
			</BottomSheet>
		) : null;

	const renameSheet =
		renaming !== null ? (
			<BottomSheet
				title="Rename session"
				testId="rename-sheet"
				onClose={() => controller.cancelRename()}
				footer={
					<>
						<span className="spacer" />
						<button
							type="button"
							className="mbtn small"
							onClick={() => controller.cancelRename()}
						>
							Cancel
						</button>
						<button
							type="button"
							className="mbtn small primary"
							onClick={() => {
								const id = renaming.id;
								const title = renaming.value;
								if (
									commands.available("session.rename.commit", {
										conversationId: id,
									})
								) {
									void commands.run("session.rename.commit", {
										conversationId: id,
										title,
									});
								} else {
									commitRename(id, title);
								}
							}}
							data-testid="rename-save"
						>
							Save
						</button>
					</>
				}
			>
				<div className="msheet-form">
					<div className="msheet-field">
						<label htmlFor="compact-rename-input">Title</label>
						<input
							id="compact-rename-input"
							className="msheet-input"
							value={renaming.value}
							onChange={(event) =>
								setRenaming({ id: renaming.id, value: event.target.value })
							}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								const id = renaming.id;
								const title = renaming.value;
								if (
									commands.available("session.rename.commit", {
										conversationId: id,
									})
								) {
									void commands.run("session.rename.commit", {
										conversationId: id,
										title,
									});
								} else {
									commitRename(id, title);
								}
							}}
							data-testid="rename-input"
						/>
					</div>
				</div>
			</BottomSheet>
		) : null;

	const inspectorSheet = inspectorOpen ? (
		<BottomSheet
			title="Inspector"
			testId="inspector-sheet"
			tall
			onClose={() => setInspectorOpen(false)}
		>
			{realMode ? <RealInspector data={real.inspector} /> : <PreviewInspector />}
		</BottomSheet>
	) : null;

	return (
		<>
			{compactSheet}
			{renameSheet}
			{inspectorSheet}
			{realMode ? (
				<SecretRequestDialog
					request={real.secretRequest}
					substitutes={real.substitutes}
					onAnswer={real.answerSecret}
					onCancel={real.cancelSecret}
				/>
			) : null}
		</>
	);
}

export function CompactShell({
	controller,
	capabilities,
	input,
	layout,
	navigation,
	route,
	themeChoice,
	onThemeChange,
}: {
	controller: ConsoleController;
	capabilities: HostCapabilities;
	input: InputCapabilities;
	layout: LayoutMode;
	navigation: NavigationHost;
	route: RouteTarget;
	themeChoice?: ThemeChoice | undefined;
	onThemeChange?: ((choice: ThemeChoice) => void) | undefined;
}) {
	void layout;
	const viewportHeight = useVisualViewportHeight();
	useEffect(() => {
		if (controller.picker === null) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			void controller.commands.run("composer.close.picker");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [controller.picker, controller.commands]);
	useEffect(() => {
		const onFocus = (event: FocusEvent): void => {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			if (target.tagName !== "TEXTAREA" && target.tagName !== "INPUT") return;
			if (target.closest(".compact-composer-wrap, .msheet, .pdlg") === null) return;
			window.setTimeout(() => {
				target.scrollIntoView({ block: "nearest" });
			}, 40);
		};
		document.addEventListener("focusin", onFocus);
		return () => document.removeEventListener("focusin", onFocus);
	}, []);
	const activeWorkspace = useActiveWorkspace();
	const gatewayStore = controller.gatewayStore;
	const gatewayName =
		gatewayStore.gateways.find((item) => item.id === gatewayStore.activeId)?.name ??
		gatewayStore.gateways[0]?.name ??
		"";
	const gatewayId =
		gatewayStore.gateways.find((item) => item.id === gatewayStore.activeId)?.id ?? "";
	const back = (): void => {
		void navigation.back();
	};
	const fallback = (): void => {
		void navigation.open({ kind: "console" });
	};

	let content: ReactNode;
	switch (route.kind) {
		case "console":
		case "inspector":
			content = (
				<CompactConsole controller={controller} navigation={navigation} input={input} />
			);
			break;
		case "sessions":
			content = (
				<CompactSessions
					controller={controller}
					capabilities={capabilities}
					navigation={navigation}
				/>
			);
			break;
		case "settings": {
			const settingsWorkspace =
				route.workspace !== undefined && route.workspace !== ""
					? route.workspace
					: activeWorkspace;
			if (route.pane !== undefined && route.pane in PANE_TITLES) {
				const pane = route.pane as SettingsPaneName;
				content = (
					<div className="compact-screen">
						<ScreenHeader
							title={PANE_TITLES[pane]}
							subtitle={gatewayName}
							onBack={back}
						/>
						<CompactSettingsPane
							pane={pane}
							gatewayId={gatewayId}
							workspace={settingsWorkspace}
							themeChoice={themeChoice}
							onThemeChange={onThemeChange}
							onOpenPane={(target) =>
								void navigation.open({ kind: "settings", pane: target })
							}
							onOpenReleases={() => void navigation.open({ kind: "update" })}
						/>
					</div>
				);
			} else {
				content = (
					<div className="compact-screen">
						<ScreenHeader title="Settings" subtitle={gatewayName} onBack={back} />
						<CompactSettingsList
							workspace={settingsWorkspace}
							gatewayId={gatewayId}
							onOpen={(pane) => void navigation.open({ kind: "settings", pane })}
							onSignOut={
								desktopBridge().kind === "web"
									? async () => {
											await desktopBridge().signOut();
											window.dispatchEvent(
												new Event("acornd:session-changed"),
											);
										}
									: undefined
							}
						/>
					</div>
				);
			}
			break;
		}
		case "workspaces":
		case "workspace": {
			const workspaceName = route.kind === "workspace" ? route.workspace : undefined;
			content = (
				<div className="compact-screen">
					<CompactWorkspaces
						gatewayId={gatewayId}
						gatewayName={gatewayName}
						workspaceName={workspaceName}
						shareSheet={capabilities.shareSheet}
						onOpen={(name) =>
							void navigation.open({ kind: "workspace", workspace: name })
						}
						onSwitchWorkspace={(name) => {
							if (controller.realMode) controller.real.selectWorkspace(name);
						}}
						onBack={back}
					/>
				</div>
			);
			break;
		}
		case "runs":
			content = (
				<div className="compact-screen">
					<ScreenHeader title="Runs" subtitle="all workspaces" onBack={back} />
					<CompactRuns gatewayId={gatewayId} />
				</div>
			);
			break;
		case "gateways":
			content = (
				<div className="compact-screen">
					<ScreenHeader title="Gateways" onBack={back} />
					<CompactGateways
						multiGateway={capabilities.multiGateway}
						addressOnly={
							desktopBridge().kind === "web" && capabilities.host === "mobile"
						}
					/>
				</div>
			);
			break;
		case "onboarding":
			content = (
				<div className="compact-screen">
					<ScreenHeader title="Connect" onBack={fallback} />
				</div>
			);
			break;
		case "update":
			content = null;
			break;
		default: {
			const unreachable: never = route;
			content = unreachable;
		}
	}

	return (
		<div
			className="compact"
			data-testid="compact-shell"
			style={viewportHeight === null ? undefined : { height: `${viewportHeight}px` }}
		>
			{content}
			<GlobalSheets controller={controller} />
		</div>
	);
}
