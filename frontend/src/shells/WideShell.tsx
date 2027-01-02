import { useUiMocks } from "../uiMocks";
import { Fragment, useEffect, type CSSProperties } from "react";
import type { HostCapabilities, InputCapabilities, LayoutMode } from "../bridge";
import { Button, Dot } from "../components/primitives";
import { PendingSecretBadge, PendingSecrets } from "../components/PendingSecrets";
import { RealComposer } from "../composer/RealComposer";
import { transcriptSecrets } from "../transcript/transcriptSecrets";
import { Composer } from "../composer/Composer";
import { RealInspector } from "../inspector/RealInspector";
import { Palette } from "../palette/Palette";
import { Transcript } from "../transcript/Transcript";
import { formatConversationAge, formatConversationCost, groupConversations } from "../gatewayData";
import { gatewayStateLabel, retryGateway, switchGateway } from "../gateways";
import type { NavigationHost } from "../routes";
import { ReleaseMark } from "../components/ReleaseMark";
import { useRailPreferences } from "../preferences";
import { runState, useNow } from "../lib/clock";
import { useUpdates } from "../useUpdates";
import { touchTargetsFor, visibleActionsFor } from "../commands";
import type { ConsoleController } from "../consoleController";
import { workspaceDetail, workspaceTone } from "../workspaces/workspaceData";
import { CloseIcon, KebabIcon, MenuIcon, ScanSearchIcon, SettingsIcon } from "../components/icons";

function workspaceStatusLine(workspace: { status: string; stage: string | undefined }): string {
	return workspace.stage !== undefined && workspace.stage !== ""
		? `${workspace.status} · ${workspace.stage}`
		: workspace.status;
}

interface WideShellProps {
	theme: string;
	onToggleTheme: () => void;
	onToggleShortcuts: () => void;
	navigation: NavigationHost;
	capabilities: HostCapabilities;
	input: InputCapabilities;
	layout: LayoutMode;
	controller: ConsoleController;
}

export function WideShell({
	theme,
	onToggleTheme,
	onToggleShortcuts,
	navigation,
	capabilities,
	input,
	layout,
	controller,
}: WideShellProps) {
	const mocks = useUiMocks();
	void onToggleTheme;
	void onToggleShortcuts;
	void layout;
	const {
		realMode,
		real,
		gateway,
		gatewayStore,
		gatewayState,
		multiGateway,
		shortcutsOn,
		entries,
		selectedId,
		allSessions,
		title,
		paletteSessions,
		hiddenCount,
		menuConversation,
		inspectorOpen,
		paletteOpen,
		setPaletteOpen,
		agent,
		model,
		effort,
		text,
		setText,
		picker,
		setPicker,
		focusSignal,
		composerInputRef,
		composerFileInputRef,
		composerSending,
		switcherOpen,
		setSwitcherOpen,
		workspaceMenuOpen,
		setWorkspaceMenuOpen,
		showHidden,
		setShowHidden,
		sessionMenu,
		setSessionMenu,
		renaming,
		setRenaming,
		compactDialog,
		cancelRename,
		openSessionMenu,
		commands,
	} = controller;
	const activeConversationId = realMode ? real.selectedConversationId : selectedId;
	const railPrefs = useRailPreferences();
	const now = useNow();
	const updates = useUpdates(realMode, gateway?.id, real.updateSummary);
	const touchActions = visibleActionsFor(input);
	const touchTargets = touchTargetsFor(input);
	const appClass = [
		"app",
		touchActions ? "touch-actions" : "",
		touchTargets ? "touch-targets" : "",
	]
		.filter(Boolean)
		.join(" ");
	void capabilities;

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setPaletteOpen(false);
				setSwitcherOpen(false);
				setWorkspaceMenuOpen(false);
				setSessionMenu(null);
				setPicker(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [setPaletteOpen, setSwitcherOpen, setWorkspaceMenuOpen, setSessionMenu, setPicker]);

	const switcherName = real.workspace?.title ?? real.workspaceName;
	// The icon's colour carries the status, so the words live in the tooltip and for screen readers.
	const switcherDetail = workspaceDetail(real.workspace);

	return (
		<div
			className={appClass}
			style={
				railPrefs.railWidth === undefined
					? undefined
					: ({ "--rail-width": `${railPrefs.railWidth}px` } as CSSProperties)
			}
		>
			<div className="titlebar" data-tauri-drag-region>
				<div className="lights" aria-hidden="true">
					<i className="r" /> <i className="y" /> <i className="g" />
				</div>
				<div className="title" data-tauri-drag-region>
					acornd — {title}
				</div>
				{realMode ? (
					<ReleaseMark
						status={updates.status}
						onOpen={() => void navigation.open({ kind: "update" })}
					/>
				) : null}
			</div>

			{gateway === undefined ? (
				<div className="gw-state" data-testid="gateway-state">
					<div className="gw-strip">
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
					<div className="gw-center" />
				</div>
			) : gatewayState !== "connected" ? (
				<div className="gw-state" data-testid="gateway-state">
					{gatewayState === "connecting" ? (
						<>
							<div className="gw-strip">
								<Dot tone="run" />
								<span>Connecting to {gateway.name}…</span>
								<span className="spacer" />
								<span className="gw-address">{gateway.address}</span>
							</div>
							<div className="gw-center">GET /api/session</div>
						</>
					) : gatewayState === "offline" || gatewayState === "unauthorized" ? (
						<>
							<div className="gw-strip err">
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
							<div className="gw-center">{gateway.address}</div>
						</>
					) : (
						<>
							<div className="gw-strip">
								<Dot tone="idle" />
								<span>No gateway</span>
							</div>
							<div className="gw-center" />
						</>
					)}
				</div>
			) : (
				<div className="app-body">
					<aside className={`rail${railPrefs.railCollapsed ? " collapsed" : ""}`}>
						{railPrefs.railCollapsed ? (
							<button
								type="button"
								className="micon"
								aria-label="Show the rail"
								title="Show the rail"
								onClick={railPrefs.toggleRail}
								data-testid="rail-expand"
							>
								<MenuIcon />
							</button>
						) : null}
						<div className="rail-head">
							<div className="rail-head-row">
								<button
									type="button"
									className="micon"
									aria-label="Hide the rail"
									title="Hide the rail"
									onClick={railPrefs.toggleRail}
									data-testid="rail-collapse"
								>
									<CloseIcon />
								</button>
								{realMode ? (
									<button
										type="button"
										className="wsbar wsbar-button"
										title={switcherDetail === "" ? undefined : switcherDetail}
										onClick={() => {
											setSwitcherOpen(false);
											setWorkspaceMenuOpen((value) => !value);
										}}
										aria-expanded={workspaceMenuOpen}
										data-testid="workspace-switcher"
									>
										<div
											className={`av${real.workspace === undefined ? "" : ` ${workspaceTone(real.workspace.status, real.workspace.running)}`}`}
											aria-hidden="true"
										>
											{switcherName.slice(0, 1).toUpperCase()}
										</div>
										<span className="n" dir="auto">
											{switcherName}
										</span>
										{switcherDetail !== "" ? (
											<span className="sr-only">{switcherDetail}</span>
										) : null}
										<span className="tri" />
									</button>
								) : (
									<div className="wsbar">
										<div className="av">A</div>
										<div className="n">acornd</div>
										<span className="tri" />
									</div>
								)}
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
							</div>
							<div className="rail-tools">
								<div className="search">
									<span>Search sessions</span>
									{shortcutsOn ? <span className="kbd">⌘F</span> : null}
								</div>
								{realMode ? (
									<button
										type="button"
										className={`hchip${showHidden ? " on" : ""}`}
										aria-pressed={showHidden}
										onClick={() => setShowHidden((value) => !value)}
										data-testid="hidden-filter"
									>
										{mocks.archive ? "Archived" : "Hidden"} <b>{hiddenCount}</b>
									</button>
								) : (
									<div className="hchip">
										{mocks.archive ? "Archived" : "Hidden"} <b>{hiddenCount}</b>
									</div>
								)}
							</div>
							{realMode ? (
								<PendingSecrets
									pending={real.pendingSecrets}
									conversations={real.conversations}
									onSelect={(conversationId, requestId) => {
										void commands.run("session.select", { conversationId });
										real.jumpToSecret(requestId);
									}}
								/>
							) : null}
						</div>

						<div className="rail-list">
							{realMode && real.workspaceError !== null ? (
								<div
									className="rail-sessions-state err"
									role="alert"
									data-testid="rail-sessions-error"
								>
									<span dir="auto">{real.workspaceError}</span>
									<button
										type="button"
										className="rail-state-action"
										onClick={real.retryWorkspace}
										data-testid="rail-sessions-retry"
									>
										Retry
									</button>
								</div>
							) : realMode && real.loadingWorkspace ? (
								<div
									className="rail-sessions-state"
									data-testid="rail-sessions-loading"
								>
									Loading sessions…
								</div>
							) : realMode ? (
								showHidden ? (
									<>
										<div className="grp">
											{mocks.archive ? "Archived" : "Hidden"}
										</div>
										{real.conversations.filter((item) => item.hidden).length ===
										0 ? (
											<div className="empty-pane" data-testid="empty-hidden">
												{mocks.archive
													? "No archived sessions"
													: "No hidden sessions"}
											</div>
										) : (
											real.conversations
												.filter((item) => item.hidden)
												.map((conversation) => (
													<div
														className="hrow"
														key={conversation.id}
														data-testid={`hidden-${conversation.id}`}
													>
														<span
															className={`dot ${conversation.running ? "run" : "idle"}`}
														/>
														<span className="t">
															{conversation.title}
														</span>
														<span className="m">
															{formatConversationAge(
																conversation.updatedAt,
															)}
														</span>
														<button
															type="button"
															className="restore"
															onClick={() =>
																void commands.run("session.hide", {
																	conversationId: conversation.id,
																	hidden: false,
																})
															}
															disabled={
																!commands.available(
																	"session.hide",
																	{
																		conversationId:
																			conversation.id,
																		hidden: false,
																	},
																)
															}
															data-testid={`restore-${conversation.id}`}
														>
															{mocks.archive
																? "unarchive"
																: "restore"}
														</button>
													</div>
												))
										)}
									</>
								) : (
									<>
										{groupConversations(real.conversations).map(
											(group, groupIndex) => (
												<Fragment key={`${group.label}-${groupIndex}`}>
													{group.label !== "" ? (
														<div className="grp">{group.label}</div>
													) : null}
													{group.items.map((conversation) => (
														<div
															className="srow-wrap"
															key={conversation.id}
														>
															{renaming !== null &&
															renaming.id === conversation.id ? (
																<div
																	className={`srow srow-edit${conversation.id === real.selectedConversationId ? " sel" : ""}`}
																	data-testid={`conversation-${conversation.id}`}
																>
																	<input
																		className="srow-input"
																		autoFocus
																		aria-label="Session title"
																		data-testid="rename-input"
																		value={renaming.value}
																		onChange={(event) =>
																			setRenaming({
																				id: conversation.id,
																				value: event.target
																					.value,
																			})
																		}
																		onFocus={(event) =>
																			event.currentTarget.select()
																		}
																		onKeyDown={(event) => {
																			if (
																				event.key ===
																				"Enter"
																			) {
																				event.preventDefault();
																				void commands.run(
																					"session.rename.commit",
																					{
																						conversationId:
																							conversation.id,
																						title: renaming.value,
																					},
																				);
																			} else if (
																				event.key ===
																				"Escape"
																			) {
																				event.preventDefault();
																				event.stopPropagation();
																				cancelRename();
																			}
																		}}
																		onBlur={(event) => {
																			void commands.run(
																				"session.rename.commit",
																				{
																					conversationId:
																						conversation.id,
																					title: event
																						.target
																						.value,
																				},
																			);
																		}}
																	/>
																	<span className="m">
																		<span className="l">
																			<span
																				className={`dot ${
																					conversation.running
																						? runState(
																								true,
																								conversation.updatedAt,
																								now,
																							) ===
																							"stale"
																							? "stale"
																							: "run"
																						: conversation.unread
																							? "unread"
																							: "idle"
																				}`}
																				data-testid={
																					conversation.unread
																						? `unread-${conversation.id}`
																						: undefined
																				}
																			/>
																			{formatConversationAge(
																				conversation.updatedAt,
																				now,
																			)}
																		</span>
																		<span>editing</span>
																	</span>
																</div>
															) : (
																<>
																	<button
																		type="button"
																		className={`srow${conversation.id === real.selectedConversationId ? " sel" : ""}`}
																		onClick={() =>
																			void commands.run(
																				"session.select",
																				{
																					conversationId:
																						conversation.id,
																				},
																			)
																		}
																		data-testid={`conversation-${conversation.id}`}
																	>
																		<span className="t">
																			{conversation.title}
																		</span>
																		<span className="m">
																			<span className="l">
																				<span
																					className={`dot ${
																						conversation.running
																							? runState(
																									true,
																									conversation.updatedAt,
																									now,
																								) ===
																								"stale"
																								? "stale"
																								: "run"
																							: conversation.unread
																								? "unread"
																								: "idle"
																					}`}
																					data-testid={
																						conversation.unread
																							? `unread-${conversation.id}`
																							: undefined
																					}
																				/>
																				{formatConversationAge(
																					conversation.updatedAt,
																					now,
																				)}
																				<PendingSecretBadge
																					pending={
																						real.pendingSecrets
																					}
																					conversationId={
																						conversation.id
																					}
																				/>
																			</span>
																			{mocks.hideCost ? null : (
																				<span>
																					{formatConversationCost(
																						conversation.cost,
																					)}
																				</span>
																			)}
																		</span>
																	</button>
																	<button
																		type="button"
																		className={`srow-kebab${sessionMenu?.id === conversation.id ? " open" : ""}`}
																		aria-label="Session actions"
																		title="Session actions"
																		data-testid={`session-menu-${conversation.id}`}
																		onClick={(event) => {
																			event.stopPropagation();
																			if (
																				sessionMenu?.id ===
																				conversation.id
																			) {
																				setSessionMenu(
																					null,
																				);
																			} else {
																				openSessionMenu(
																					conversation.id,
																					event.currentTarget,
																				);
																			}
																		}}
																	>
																		<KebabIcon />
																	</button>
																</>
															)}
														</div>
													))}
												</Fragment>
											),
										)}
										{real.conversations.filter((item) => !item.hidden)
											.length === 0 ? (
											<div
												className="empty-pane"
												data-testid="empty-sessions"
											>
												No sessions yet
											</div>
										) : null}
									</>
								)
							) : (
								<>
									<div className="grp">Today</div>
									{allSessions.slice(0, 6).map((session) => (
										<button
											type="button"
											key={session.id}
											className={`srow${session.id === selectedId ? " sel" : ""}`}
											onClick={() =>
												void commands.run("session.select", {
													conversationId: session.id,
												})
											}
											data-testid={`session-${session.id}`}
										>
											<span className="t">{session.title}</span>
											<span className="m">
												<span className="l">
													<span className={`dot ${session.tone}`} />
													{session.age}
												</span>
												<span>{session.cost}</span>
											</span>
										</button>
									))}
									<div className="grp">Yesterday</div>
									{allSessions.slice(6).map((session) => (
										<button
											type="button"
											key={session.id}
											className={`srow${session.id === selectedId ? " sel" : ""}`}
											onClick={() =>
												void commands.run("session.select", {
													conversationId: session.id,
												})
											}
											data-testid={`session-${session.id}`}
										>
											<span className="t">{session.title}</span>
											<span className="m">
												<span className="l">
													<span className={`dot ${session.tone}`} />
													{session.age}
												</span>
												<span>{session.cost}</span>
											</span>
										</button>
									))}
								</>
							)}
						</div>

						{!realMode || commands.available("session.new") ? (
							<div className="rail-foot">
								<Button
									variant="primary"
									className="rail-new"
									onClick={() => void commands.run("session.new")}
									disabled={!commands.available("session.new")}
									data-testid="new-session"
								>
									+ New session
								</Button>
							</div>
						) : null}
						{realMode && !railPrefs.railCollapsed ? (
							<div
								role="separator"
								aria-orientation="vertical"
								aria-label="Resize the rail"
								aria-valuenow={railPrefs.railWidth ?? 272}
								aria-valuemin={200}
								aria-valuemax={480}
								tabIndex={0}
								className="rail-resizer"
								data-testid="rail-resizer"
								onPointerDown={(event) => {
									const startX = event.clientX;
									const startWidth = railPrefs.railWidth ?? 272;
									const target = event.currentTarget;
									target.setPointerCapture(event.pointerId);
									const move = (moveEvent: PointerEvent): void =>
										railPrefs.setRailWidth(
											startWidth + (moveEvent.clientX - startX),
										);
									const stop = (): void => {
										target.removeEventListener("pointermove", move);
										target.removeEventListener("pointerup", stop);
										target.removeEventListener("pointercancel", stop);
									};
									target.addEventListener("pointermove", move);
									target.addEventListener("pointerup", stop);
									target.addEventListener("pointercancel", stop);
								}}
								onKeyDown={(event) => {
									if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
										return;
									event.preventDefault();
									railPrefs.setRailWidth(
										(railPrefs.railWidth ?? 272) +
											(event.key === "ArrowLeft" ? -16 : 16),
									);
								}}
							/>
						) : null}
					</aside>

					<main className="conv">
						<header className="conv-head">
							<div className="ct">{title}</div>
							{realMode ? (
								<div className="cm">
									<span>{real.workspace?.name ?? real.workspaceName}</span>
									{real.workspace !== undefined ? (
										<>
											<span>·</span>
											<span>{real.workspace.kind}</span>
											<span>·</span>
											<span>{workspaceStatusLine(real.workspace)}</span>
										</>
									) : null}
									{!real.loadingWorkspace ? (
										<>
											<span>·</span>
											<span>{real.conversations.length} sessions</span>
										</>
									) : null}
								</div>
							) : (
								<div className="cm">
									<span>main</span>
									<span>·</span>
									<span>14 turns</span>
									<span>·</span>
									<span>sb-77a1</span>
								</div>
							)}
							<div className="spacer" />
							{realMode ? null : <span className="chip mono">go 1.25</span>}
							<div className="conv-tools">
								<button
									type="button"
									className={`icon-btn${inspectorOpen ? " on" : ""}`}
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
									className={`icon-btn${sessionMenu?.id === activeConversationId ? " open" : ""}`}
									aria-label="Session menu"
									title="Session menu"
									aria-haspopup="menu"
									aria-expanded={sessionMenu?.id === activeConversationId}
									disabled={
										activeConversationId === undefined ||
										activeConversationId === ""
									}
									onClick={(event) => {
										if (
											activeConversationId === undefined ||
											activeConversationId === ""
										) {
											return;
										}
										if (sessionMenu?.id === activeConversationId) {
											setSessionMenu(null);
										} else {
											openSessionMenu(
												activeConversationId,
												event.currentTarget,
											);
										}
									}}
									data-testid="desktop-session-menu"
								>
									<KebabIcon />
								</button>
							</div>
						</header>

						{realMode && real.workspaceError !== null ? (
							<div className="gw-strip err" data-testid="workspace-error">
								<Dot tone="err" />
								<span dir="auto">{real.workspaceError}</span>
								<span className="spacer" />
								<Button className="btn-sm" onClick={real.retryWorkspace}>
									Retry
								</Button>
							</div>
						) : null}
						{realMode && real.transcriptError !== null ? (
							<div className="gw-strip err" data-testid="stream-state">
								<Dot tone="err" />
								<span dir="auto">{real.transcriptError}</span>
								{real.streamState === "reconnecting" ? (
									<span className="dim">Reconnecting…</span>
								) : null}
								<span className="spacer" />
								<Button className="btn-sm" onClick={real.reconnectStream}>
									Retry
								</Button>
							</div>
						) : null}
						{realMode && real.conversationError !== null ? (
							<div
								className="gw-strip err"
								data-testid="conversation-error"
								role="alert"
							>
								<Dot tone="err" />
								<span dir="auto">{real.conversationError}</span>
								<span className="spacer" />
								<Button className="btn-sm" onClick={real.clearConversationError}>
									Dismiss
								</Button>
							</div>
						) : null}

						{realMode && real.loadingWorkspace ? (
							<div className="workspace-waking" data-testid="workspace-waking">
								<div className="waking-indicator" aria-hidden="true" />
								<div className="waking-heading">
									Opening {real.workspace?.title ?? real.workspaceName}
								</div>
								<div className="waking-stage">
									{real.workspace?.stage !== undefined &&
									real.workspace.stage !== ""
										? real.workspace.stage
										: "starting"}
								</div>
							</div>
						) : (
							<>
								{realMode &&
								!real.loadingWorkspace &&
								real.workspaceError === null &&
								real.conversations.length === 0 ? (
									<div className="empty-main" data-testid="empty-console">
										<div className="em-t">No sessions yet</div>
										{commands.available("session.new") ? (
											<Button
												variant="primary"
												onClick={() => void commands.run("session.new")}
												data-testid="empty-new-session"
											>
												New session
											</Button>
										) : null}
									</div>
								) : (
									<Transcript
										entries={realMode ? real.entries : entries}
										{...(realMode
											? { secrets: transcriptSecrets(real, input) }
											: {})}
										commands={commands}
										actionsVisible={touchActions}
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

								{realMode ? (
									<>
										{real.composerBlocked !== null ? (
											<div
												className="gw-strip err"
												data-testid="composer-blocked"
												role="status"
											>
												<Dot tone="err" />
												<span>
													{real.composerBlocked === "no-provider"
														? "No provider connected"
														: "No model allowed"}
												</span>
												<span className="spacer" />
												<Button
													className="btn-sm"
													onClick={() =>
														void commands.run("view.settings")
													}
												>
													{real.composerBlocked === "no-provider"
														? "Connect a provider"
														: "Choose models"}
												</Button>
											</div>
										) : null}
										<RealComposer
											commands={commands}
											picker={picker}
											keyboardSend={shortcutsOn}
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
										/>
									</>
								) : (
									<Composer
										commands={commands}
										picker={picker}
										keyboardSend={shortcutsOn}
										agent={agent}
										model={model}
										effort={effort}
										text={text}
										onText={setText}
									/>
								)}
							</>
						)}
					</main>

					{realMode && inspectorOpen ? <RealInspector data={real.inspector} /> : null}
					{!realMode && inspectorOpen ? (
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
									<span className="k">engine</span>
									<span className="v">bwrap</span>
								</div>
								<div className="kv">
									<span className="k">worker</span>
									<span className="v">pid 4412</span>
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
								<div className="kv">
									<span className="k">files touched</span>
									<span className="v">4</span>
								</div>
							</div>
						</aside>
					) : null}
				</div>
			)}

			<div className="statusbar">
				<button
					type="button"
					className="gw-btn"
					disabled={!multiGateway}
					onClick={() => {
						if (!multiGateway) return;
						setWorkspaceMenuOpen(false);
						setSwitcherOpen((value) => !value);
					}}
					aria-expanded={multiGateway && switcherOpen}
					data-testid="gateway-switcher"
				>
					<Dot
						tone={
							gatewayState === "connected"
								? "ok"
								: gatewayState === "connecting"
									? "run"
									: gatewayState === "offline" || gatewayState === "unauthorized"
										? "err"
										: "idle"
						}
					/>
					<span className="gw-name">{gateway?.name ?? "No gateway"}</span>
					{gateway !== undefined && gatewayStateLabel(gatewayState) !== "" ? (
						<span>{gatewayStateLabel(gatewayState)}</span>
					) : null}
					{multiGateway ? <span className="tri" /> : null}
				</button>
				<span>ws {realMode ? (real.workspace?.name ?? real.workspaceName) : "acornd"}</span>
				{realMode ? (
					<>
						<span className="spacer" />
						<span>{real.conversations.length} sessions</span>
					</>
				) : (
					<>
						<span className="spacer" />
						<span>2 runs</span>
						<span>today $6.14</span>
						<span>14:04:25</span>
					</>
				)}
				<button
					type="button"
					className="theme-btn"
					onClick={() => void commands.run("app.theme.toggle")}
					data-testid="theme-toggle"
				>
					{theme}
				</button>
			</div>

			{workspaceMenuOpen && realMode ? (
				<>
					<div className="gw-scrim" onClick={() => setWorkspaceMenuOpen(false)} />
					<div
						className="gw-pop ws-pop"
						role="dialog"
						aria-label="Workspaces"
						data-testid="workspace-popover"
					>
						<div className="gw-pop-h">Workspaces</div>
						{real.workspaces.map((workspace) => (
							<button
								type="button"
								key={workspace.name}
								className={`gwitem${workspace.name === real.workspaceName ? " on" : ""}`}
								onClick={() => {
									setWorkspaceMenuOpen(false);
									real.selectWorkspace(workspace.name);
								}}
								data-testid={`workspace-option-${workspace.name}`}
							>
								<Dot tone={workspaceTone(workspace.status, workspace.running)} />
								<span className="gw-main">
									<span className="nm">{workspace.title}</span>
									<span className="addr">
										{workspace.name} · {workspace.kind} ·{" "}
										{workspaceStatusLine(workspace)}
									</span>
								</span>
								<span className="gw-end">
									{workspace.name === real.workspaceName ? (
										<span className="ck">✓</span>
									) : null}
								</span>
							</button>
						))}
						<div className="gw-foot">
							<button
								type="button"
								className="gw-act"
								onClick={() => {
									setWorkspaceMenuOpen(false);
									void commands.run("view.workspaces");
								}}
								data-testid="workspace-new-action"
							>
								<span className="cross" aria-hidden="true" />
								<span>New workspace…</span>
							</button>
							<button
								type="button"
								className="gw-act"
								onClick={() => {
									setWorkspaceMenuOpen(false);
									void commands.run("view.workspaces");
								}}
								data-testid="workspace-manage-action"
							>
								<span>Manage workspaces…</span>
							</button>
						</div>
					</div>
				</>
			) : null}

			{switcherOpen && multiGateway ? (
				<>
					<div className="gw-scrim" onClick={() => setSwitcherOpen(false)} />
					<div
						className="gw-pop"
						role="dialog"
						aria-label="Gateways"
						data-testid="gateway-popover"
					>
						<div className="gw-pop-h">Gateways</div>
						{gatewayStore.gateways.map((row) => {
							const isActive = row.id === gatewayStore.activeId;
							const broken = row.state === "offline" || row.state === "unauthorized";
							const statusText =
								row.state === "connecting"
									? "connecting…"
									: broken
										? gatewayStateLabel(row.state)
										: "";
							const tone =
								row.state === "connected"
									? "ok"
									: row.state === "connecting"
										? "run"
										: broken
											? "err"
											: "idle";
							return (
								<button
									type="button"
									key={row.id}
									className={`gwitem${isActive ? " on" : ""}`}
									onClick={() => {
										setSwitcherOpen(false);
										switchGateway(row.id);
									}}
									data-testid={`gateway-option-${row.id}`}
								>
									<Dot tone={tone} />
									<span className="gw-main">
										<span className="nm">{row.name}</span>
										<span className="addr">{row.address}</span>
									</span>
									<span className="gw-end">
										{statusText !== "" ? (
											<span className={`st${broken ? " err" : ""}`}>
												{statusText}
											</span>
										) : null}
										{isActive ? <span className="ck">✓</span> : null}
									</span>
								</button>
							);
						})}
						<div className="gw-foot">
							<button
								type="button"
								className="gw-act"
								onClick={() => {
									setSwitcherOpen(false);
									void commands.run("gateway.connect");
								}}
								data-testid="gateway-connect-action"
							>
								<span className="cross" aria-hidden="true" />
								<span>Connect gateway…</span>
							</button>
							<button
								type="button"
								className="gw-act"
								onClick={() => {
									setSwitcherOpen(false);
									void commands.run("view.gateways");
								}}
								data-testid="gateway-manage-action"
							>
								<span>Manage gateways…</span>
							</button>
						</div>
						<div className="gw-arrow" aria-hidden="true" />
					</div>
				</>
			) : null}

			{sessionMenu !== null && menuConversation !== undefined ? (
				<>
					<div className="smenu-scrim" onClick={() => setSessionMenu(null)} />
					<div
						className="smenu"
						role="menu"
						aria-label="Session actions"
						data-testid="session-menu"
						style={{ left: sessionMenu.x, top: sessionMenu.y }}
					>
						<div className="smenu-head">{menuConversation.title}</div>
						<button
							type="button"
							className="smenu-item"
							role="menuitem"
							disabled={
								!commands.available("session.rename", {
									conversationId: menuConversation.id,
								})
							}
							onClick={() =>
								void commands.run("session.rename", {
									conversationId: menuConversation.id,
								})
							}
						>
							<span>Rename</span>
						</button>
						<button
							type="button"
							className="smenu-item"
							role="menuitem"
							disabled={
								!commands.available("session.compact", {
									conversationId: menuConversation.id,
								})
							}
							onClick={() =>
								void commands.run("session.compact", {
									conversationId: menuConversation.id,
								})
							}
						>
							<span>Compact…</span>
						</button>
						<button
							type="button"
							className="smenu-item"
							role="menuitem"
							onClick={() => {
								setSessionMenu(null);
								void navigation.open({ kind: "settings", pane: "secrets" });
							}}
							data-testid="session-menu-secrets"
						>
							<span>Secrets</span>
						</button>
						<button
							type="button"
							className="smenu-item"
							role="menuitem"
							disabled={
								!commands.available("session.hide", {
									conversationId: menuConversation.id,
									hidden: true,
								})
							}
							onClick={() =>
								void commands.run("session.hide", {
									conversationId: menuConversation.id,
									hidden: true,
								})
							}
						>
							<span>{mocks.archive ? "Archive" : "Hide"}</span>
						</button>
						{menuConversation.running ? (
							<>
								<div className="smenu-sep" />
								<button
									type="button"
									className="smenu-item"
									role="menuitem"
									disabled={
										!commands.available("session.stop", {
											conversationId: menuConversation.id,
										})
									}
									onClick={() =>
										void commands.run("session.stop", {
											conversationId: menuConversation.id,
										})
									}
								>
									<span className="dot run" />
									<span>Stop run</span>
								</button>
							</>
						) : null}
					</div>
				</>
			) : null}

			{compactDialog !== null ? (
				<>
					<div
						className="scrim"
						onClick={() => {
							if (!compactDialog.applying) {
								void commands.run("session.compact.cancel");
							}
						}}
					/>
					<div
						className="compact-dlg"
						role="dialog"
						aria-modal="true"
						aria-label="Compact session"
						data-testid="compact-dialog"
					>
						<h2 className="compact-head">Compact session</h2>
						<div className="compact-body">
							<div className="compact-p">
								Older entries fold into one summary note.
							</div>
							{compactDialog.loading ? (
								<div className="compact-state" data-testid="compact-loading">
									Loading…
								</div>
							) : compactDialog.preview !== undefined ? (
								<>
									<div className="facts">
										<div>
											<div className="n">{compactDialog.preview.entries}</div>
											<div className="l">entries</div>
										</div>
										<div>
											<div className="n">{compactDialog.preview.turns}</div>
											<div className="l">turns</div>
										</div>
									</div>
									{real.contextText === undefined ? null : (
										<div className="compact-note" data-testid="compact-context">
											{real.contextText}
										</div>
									)}
									<div className="compact-note">
										Nothing is deleted. The model reads the summary instead.
									</div>
								</>
							) : null}
							{compactDialog.error !== undefined ? (
								<div
									className="compact-error"
									role="alert"
									data-testid="compact-error"
									dir="auto"
								>
									{compactDialog.error}
								</div>
							) : null}
						</div>
						<div className="compact-foot">
							<Button
								data-testid="compact-cancel"
								disabled={!commands.available("session.compact.cancel")}
								onClick={() => void commands.run("session.compact.cancel")}
							>
								Cancel
							</Button>
							<Button
								variant="primary"
								data-testid="compact-confirm"
								disabled={!commands.available("session.compact.confirm")}
								onClick={() => void commands.run("session.compact.confirm")}
							>
								{compactDialog.applying ? "Compacting…" : "Compact"}
							</Button>
						</div>
					</div>
				</>
			) : null}

			{paletteOpen ? (
				<Palette
					commands={commands}
					sessions={paletteSessions}
					workspaceTitle={
						realMode ? (real.workspace?.title ?? real.workspaceName) : "acornd"
					}
					workspaces={
						realMode
							? real.workspaces.map((workspace) => ({
									name: workspace.name,
									title: workspace.title,
									meta: `${workspace.name} · ${workspace.kind} · ${workspaceStatusLine(workspace)}`,
									current: workspace.name === real.workspaceName,
								}))
							: []
					}
					onSelectWorkspace={real.selectWorkspace}
					showShortcutHints={shortcutsOn}
					onClose={() => setPaletteOpen(false)}
				/>
			) : null}
		</div>
	);
}
