import { useMemo, useState } from "react";
import type { HostCapabilities } from "../bridge";
import type { NavigationHost } from "../routes";
import type { ConsoleController } from "../consoleController";
import { Dot } from "../components/primitives";
import { KebabIcon, SettingsIcon } from "../components/icons";
import { activeGateway, gatewayStateLabel, switchGateway, useGatewayStore } from "../gateways";
import { formatConversationAge, formatConversationCost, groupConversations } from "../gatewayData";
import { runState } from "../lib/clock";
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
	const { realMode, real, allSessions, selectedId, hiddenCount, commands, gateway } = controller;
	const store = useGatewayStore();
	const gatewayRow = activeGateway(store) ?? gateway;
	const multiGateway = capabilities.multiGateway;
	const [query, setQuery] = useState("");
	const [showHidden, setShowHidden] = useState(false);
	const [workspaceSheet, setWorkspaceSheet] = useState(false);
	const [gatewaySheet, setGatewaySheet] = useState(false);
	const [menuId, setMenuId] = useState<string | undefined>(undefined);
	const needle = query.trim().toLowerCase();

	const workspaceTitle = realMode
		? (real.workspace?.title ?? real.workspaceName ?? "Workspace")
		: "acornd";
	const workspaceInitial = workspaceTitle.slice(0, 1).toUpperCase() || "A";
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

	return (
		<div className="compact-sessions-screen" data-testid="compact-sessions">
			<header className="mhead compact-sessions-head">
				<button
					type="button"
					className="mws"
					aria-expanded={workspaceSheet}
					onClick={() => setWorkspaceSheet(true)}
					data-testid="compact-workspace-switcher"
				>
					<span className="mav">{workspaceInitial}</span>
					<span>{workspaceTitle}</span>
					<span className="tri" />
				</button>
				<span className="spacer" style={{ flex: 1 }} />
				<button
					type="button"
					className="mchip compact-gateway-chip"
					disabled={!multiGateway}
					onClick={() => {
						if (multiGateway) setGatewaySheet(true);
					}}
					data-testid="compact-gateway-chip"
				>
					<Dot
						tone={
							gatewayRow?.state === "connected"
								? "ok"
								: gatewayRow?.state === "offline" ||
									  gatewayRow?.state === "unauthorized"
									? "err"
									: "idle"
						}
					/>
					{gatewayRow?.name ?? "No gateway"}
					{multiGateway ? <span className="tri" /> : null}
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
				<button type="button" className="micon" aria-label="Close sessions" onClick={close}>
					×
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
						Hidden {realMode ? hiddenCount : 0}
					</button>
				</div>
			</div>
			<div className="mscroll plain compact-sessions-scroll">
				{showHidden ? (
					<>
						<div className="msec-h">Hidden</div>
						{hiddenConversations.length === 0 ? (
							<div className="mempty" data-testid="empty-hidden">
								No hidden sessions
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
											Restore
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
									const child = realMode
										? realItem?.root === false
										: previewItem?.child === true;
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
												className={`msrow${selected ? " sel" : ""}${child ? " child" : ""}`}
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
													</span>
												</span>
												<span className="rt">{cost}</span>
											</button>
											{realMode ? (
												<button
													type="button"
													className="msrow-more"
													aria-label="Session actions"
													title="Session actions"
													onClick={() => setMenuId(id)}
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
			{gatewaySheet ? (
				<BottomSheet
					title="Gateways"
					onClose={() => setGatewaySheet(false)}
					testId="gateway-sheet"
				>
					<div className="msheet-list">
						{store.gateways.map((row) => (
							<button
								type="button"
								key={row.id}
								className="msheet-row"
								onClick={() => {
									setGatewaySheet(false);
									if (row.id !== store.activeId) switchGateway(row.id);
								}}
								data-testid={`gateway-option-${row.id}`}
							>
								<Dot
									tone={
										row.state === "connected"
											? "ok"
											: row.state === "offline" ||
												  row.state === "unauthorized"
												? "err"
												: row.state === "connecting"
													? "run"
													: "idle"
									}
								/>
								<span>{row.name}</span>
								<span className="spacer" />
								<span className="k">
									{row.id === store.activeId
										? gatewayStateLabel(row.state) || "active"
										: gatewayStateLabel(row.state)}
								</span>
							</button>
						))}
						<button
							type="button"
							className="msheet-row"
							onClick={() => {
								setGatewaySheet(false);
								void navigation.open({ kind: "gateways" });
							}}
							data-testid="gateway-manage-action"
						>
							<span>Manage gateways…</span>
						</button>
					</div>
				</BottomSheet>
			) : null}
			{menuId !== undefined ? (
				<SessionMenuSheet
					controller={controller}
					conversationId={menuId}
					onClose={() => setMenuId(undefined)}
					onSecrets={() => {
						setMenuId(undefined);
						void navigation.open({ kind: "settings", pane: "secrets" });
					}}
				/>
			) : null}
		</div>
	);
}
