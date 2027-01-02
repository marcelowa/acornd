import { useUiMocks } from "../uiMocks";
import { useMemo, useState } from "react";
import type { HostCapabilities } from "../bridge";
import type { NavigationHost } from "../routes";
import type { ConsoleController } from "../consoleController";
import { PendingSecretBadge, PendingSecrets } from "../components/PendingSecrets";
import { Dot } from "../components/primitives";
import { CloseIcon, KebabIcon, SettingsIcon } from "../components/icons";
import { formatConversationAge, formatConversationCost, groupConversations } from "../gatewayData";
import { runState } from "../lib/clock";
import { workspaceDetail, workspaceTone } from "../workspaces/workspaceData";
import type { AnchorRect } from "../lib/anchor";
import { BottomSheet } from "./BottomSheet";
import { SessionMenuSheet } from "./SessionMenuSheet";

export function CompactSessions({
	controller,
	capabilities,
	navigation,
}: {
	controller: ConsoleController;
	capabilities: HostCapabilities;
	navigation: NavigationHost;
}) {
	const mocks = useUiMocks();
	const { realMode, real, allSessions, selectedId, hiddenCount, commands, gateway } = controller;
	const gatewayRow =
		controller.gatewayStore.gateways.find(
			(item) => item.id === controller.gatewayStore.activeId,
		) ?? gateway;
	const [query, setQuery] = useState("");
	const [showHidden, setShowHidden] = useState(false);
	const [workspaceSheet, setWorkspaceSheet] = useState(false);
	const [sessionMenu, setSessionMenu] = useState<{ id: string; anchor: AnchorRect } | null>(null);
	const needle = query.trim().toLowerCase();

	const workspaceTitle = realMode
		? (real.workspace?.title ?? real.workspaceName ?? "Workspace")
		: "acornd";
	const workspaceInitial = workspaceTitle.slice(0, 1).toUpperCase() || "A";
	const detail = realMode ? workspaceDetail(real.workspace) : "";
	const tone =
		realMode && real.workspace !== undefined
			? ` ${workspaceTone(real.workspace.status, real.workspace.running)}`
			: "";
	const workspaceOptions = useMemo(() => {
		if (realMode && real.workspaces.length > 0) {
			return real.workspaces.map((workspace) => ({
				name: workspace.name,
				title: workspace.title,
				meta: `${workspace.kind} · ${workspace.status}`,
			}));
		}
		return [{ name: "acornd", title: "acornd", meta: "room · ready" }];
	}, [realMode, real.workspaces]);

	const realVisible = real.conversations.filter(
		(conversation) =>
			!conversation.hidden &&
			(needle === "" || conversation.title.toLowerCase().includes(needle)),
	);
	const previewVisible = allSessions.filter(
		(session) => needle === "" || session.title.toLowerCase().includes(needle),
	);
	const hiddenConversations = real.conversations.filter((conversation) => conversation.hidden);
	const groups: Array<{
		label: string;
		items: Array<(typeof real.conversations)[number] | (typeof allSessions)[number]>;
	}> = realMode
		? groupConversations(realVisible)
		: [
				{ label: "Today", items: previewVisible.slice(0, 6) },
				{ label: "Yesterday", items: previewVisible.slice(6) },
			].filter((group) => group.items.length > 0);

	const close = (): void => {
		void navigation.back();
	};
	const openGateways = (): void => {
		void navigation.open({ kind: "gateways" });
	};
	const gatewayTone =
		gatewayRow?.state === "connected"
			? "ok"
			: gatewayRow?.state === "offline" || gatewayRow?.state === "unauthorized"
				? "err"
				: gatewayRow?.state === "connecting"
					? "run"
					: "idle";
	const workspaceError = realMode ? real.workspaceError : null;

	return (
		<div className="compact-sessions-screen" data-testid="compact-sessions">
			<header className="mhead compact-sessions-head">
				<button
					type="button"
					className="micon"
					aria-label="Close sessions"
					title="Close sessions"
					onClick={close}
					data-testid="compact-sessions-close"
				>
					<CloseIcon />
				</button>
				<button
					type="button"
					className="mws compact-workspace-switcher"
					title={detail === "" ? undefined : detail}
					aria-expanded={workspaceSheet}
					onClick={() => setWorkspaceSheet(true)}
					data-testid="compact-workspace-switcher"
				>
					<span className={`mav${tone}`} aria-hidden="true">
						{workspaceInitial}
					</span>
					<span dir="auto">{workspaceTitle}</span>
					{detail !== "" ? <span className="sr-only">{detail}</span> : null}
					<span className="tri" />
				</button>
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
			</header>
			<div className="mpad">
				<div className="rowline" style={{ gap: 8 }}>
					<input
						className="msearch"
						style={{ flex: 1, minWidth: 0, width: "auto" }}
						placeholder="Search sessions"
						aria-label="Search sessions"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<button
						type="button"
						className={`mfilter${showHidden ? " on" : ""}`}
						aria-pressed={showHidden}
						onClick={() => setShowHidden((value) => !value)}
						data-testid="hidden-filter"
					>
						{mocks.archive ? "Archived" : "Hidden"} {realMode ? hiddenCount : 0}
					</button>
				</div>
				{realMode ? (
					<PendingSecrets
						compact
						pending={real.pendingSecrets}
						conversations={real.conversations}
						onSelect={(conversationId, requestId) => {
							void commands.run("session.select", { conversationId });
							real.jumpToSecret(requestId);
							void navigation.back();
						}}
					/>
				) : null}
			</div>
			<div className="mscroll plain compact-sessions-scroll">
				{workspaceError !== null ? (
					<div className="mstrip err" role="alert" data-testid="sessions-error">
						<Dot tone="err" />
						<div className="txt">
							<span dir="auto">{workspaceError}</span>
						</div>
						<button
							type="button"
							className="mbtn small"
							onClick={real.retryWorkspace}
							data-testid="sessions-retry"
						>
							Retry
						</button>
					</div>
				) : realMode && real.loadingWorkspace ? (
					<div className="compact-sessions-loading" data-testid="sessions-loading">
						<div className="mempty">Loading sessions…</div>
						{[0, 1, 2, 3].map((item) => (
							<div className="msrow msrow-skeleton" key={item} aria-hidden="true">
								<span className="skeleton-line" />
							</div>
						))}
					</div>
				) : showHidden ? (
					<>
						<div className="msec-h">{mocks.archive ? "Archived" : "Hidden"}</div>
						{hiddenConversations.length === 0 ? (
							<div className="mempty" data-testid="empty-hidden">
								{mocks.archive ? "No archived sessions" : "No hidden sessions"}
							</div>
						) : (
							<div style={{ padding: "0 6px" }}>
								{hiddenConversations.map((conversation) => (
									<div
										className="msrow"
										key={conversation.id}
										data-testid={`hidden-${conversation.id}`}
									>
										<div className="st">
											<div className="nm">{conversation.title}</div>
											<div className="sub">
												<Dot tone={conversation.running ? "run" : "idle"} />
												{formatConversationAge(conversation.updatedAt)}
											</div>
										</div>
										<button
											type="button"
											className="mbtn small"
											disabled={
												!commands.available("session.hide", {
													conversationId: conversation.id,
													hidden: false,
												})
											}
											onClick={() =>
												void commands.run("session.hide", {
													conversationId: conversation.id,
													hidden: false,
												})
											}
											data-testid={`restore-${conversation.id}`}
										>
											{mocks.archive ? "Unarchive" : "Restore"}
										</button>
									</div>
								))}
							</div>
						)}
					</>
				) : groups.length === 0 ? (
					<div className="mempty" data-testid="empty-sessions">
						No sessions yet
					</div>
				) : (
					groups.map((group) => (
						<div key={group.label}>
							<div className="msec-h">{group.label}</div>
							<div style={{ padding: "0 6px" }}>
								{group.items.map((item) => {
									const realItem = realMode
										? (item as (typeof real.conversations)[number])
										: undefined;
									const previewItem = !realMode
										? (item as (typeof allSessions)[number])
										: undefined;
									const id = realItem?.id ?? previewItem?.id ?? "";
									const title = realItem?.title ?? previewItem?.title ?? "";
									const selected = realMode
										? real.selectedConversationId === id
										: selectedId === id;
									const tone = realMode
										? realItem?.running === true
											? runState(true, realItem.updatedAt, new Date()) ===
												"stale"
												? "stale"
												: "run"
											: realItem?.unread === true
												? "unread"
												: "idle"
										: (previewItem?.tone ?? "idle");
									const age = realMode
										? formatConversationAge(realItem?.updatedAt)
										: (previewItem?.age ?? "");
									const cost = realMode
										? formatConversationCost(realItem?.cost ?? 0)
										: (previewItem?.cost ?? "");
									return (
										<div
											className={`msrow-wrap${selected ? " sel" : ""}`}
											key={id}
										>
											<button
												type="button"
												className={`msrow${selected ? " sel" : ""}`}
												onClick={() => {
													void commands.run("session.select", {
														conversationId: id,
													});
													void navigation.back();
												}}
												data-testid={`conversation-${id}`}
											>
												<span className="st">
													<span className="nm">{title}</span>
													<span className="sub">
														<Dot tone={tone} />
														{age}
														{realMode ? (
															<PendingSecretBadge
																pending={real.pendingSecrets}
																conversationId={id}
															/>
														) : null}
													</span>
												</span>
												{mocks.hideCost ? null : (
													<span className="rt">{cost}</span>
												)}
											</button>
											{realMode ? (
												<button
													type="button"
													className="msrow-more"
													aria-label="Session actions"
													title="Session actions"
													onClick={(event) => {
														const rect =
															event.currentTarget.getBoundingClientRect();
														setSessionMenu({
															id,
															anchor: {
																left: rect.left,
																right: rect.right,
																top: rect.top,
																bottom: rect.bottom,
															},
														});
													}}
													data-testid={`session-menu-${id}`}
												>
													<KebabIcon />
												</button>
											) : null}
										</div>
									);
								})}
							</div>
						</div>
					))
				)}
			</div>
			{commands.available("session.new") ? (
				<footer className="mfooter">
					<button
						type="button"
						className="mbtn primary wide"
						onClick={() => {
							void commands.run("session.new").then(() => navigation.back());
						}}
						data-testid="new-session"
					>
						+ New session
					</button>
				</footer>
			) : null}
			{workspaceSheet ? (
				<BottomSheet
					title="Workspaces"
					onClose={() => setWorkspaceSheet(false)}
					testId="workspace-sheet"
					footer={
						capabilities.multiGateway ? undefined : (
							<div className="msheet-gateway-footer">
								<span className="gw-current" data-testid="workspace-sheet-gateway">
									<Dot tone={gatewayTone} />
									{gatewayRow?.name ?? "No gateway"}
								</span>
								<span className="spacer" />
								<button
									type="button"
									className="mbtn small"
									onClick={() => {
										setWorkspaceSheet(false);
										openGateways();
									}}
									data-testid="workspace-switch-gateway"
								>
									Switch gateway…
								</button>
							</div>
						)
					}
				>
					<div className="msheet-list">
						{workspaceOptions.map((workspace) => (
							<button
								type="button"
								key={workspace.name}
								className="msheet-row"
								onClick={() => {
									setWorkspaceSheet(false);
									if (realMode) real.selectWorkspace(workspace.name);
								}}
								data-testid={`workspace-option-${workspace.name}`}
							>
								<span>{workspace.title}</span>
								<span className="spacer" />
								<span className="k">{workspace.meta}</span>
							</button>
						))}
						<button
							type="button"
							className="msheet-row"
							onClick={() => {
								setWorkspaceSheet(false);
								void commands.run("view.workspaces");
							}}
							data-testid="workspace-new-action"
						>
							<span>New workspace…</span>
						</button>
						<button
							type="button"
							className="msheet-row"
							onClick={() => {
								setWorkspaceSheet(false);
								void commands.run("view.workspaces");
							}}
							data-testid="workspace-manage-action"
						>
							<span>Manage workspaces…</span>
						</button>
					</div>
				</BottomSheet>
			) : null}
			{sessionMenu !== null ? (
				<SessionMenuSheet
					controller={controller}
					conversationId={sessionMenu.id}
					anchor={sessionMenu.anchor}
					onClose={() => setSessionMenu(null)}
					onSecrets={() => {
						setSessionMenu(null);
						void navigation.open({ kind: "settings", pane: "secrets" });
					}}
				/>
			) : null}
		</div>
	);
}
