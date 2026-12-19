import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SupportBundleReceipt, WorkspacesListing, WorkspaceSupportPreview } from "../bridge";
import { supportReceiptLabel } from "../navigationState";
import { Dot, Tag } from "../components/primitives";
import { formatBytes, parseWorkspaceSupportPreview } from "../slice8Data";
import {
	engineAvailable,
	engineChoices,
	engineDisplayName,
	engineNote,
	isPersonalWorkspace,
	parseCanMakeRoomState,
	selectionAfterRemove,
	workspaceCreateBody,
	workspaceKind,
	workspaceMembers,
	workspaceShareable,
	workspaceStatus,
	workspaceStatusTone,
	workspaceTone,
} from "../workspaces/workspaceData";
import { requestWorkspaceSwitch, useActiveWorkspace } from "../workspaceScope";
import { BottomSheet } from "./BottomSheet";

export function CompactWorkspaces({
	gatewayId,
	gatewayName,
	workspaceName,
	shareSheet,
	onOpen,
	onBack,
	onSwitchWorkspace,
}: {
	gatewayId: string;
	gatewayName: string;
	workspaceName: string | undefined;
	shareSheet: boolean;
	onOpen: (workspace: string) => void;
	onBack: () => void;
	onSwitchWorkspace?: ((workspace: string) => void) | undefined;
}) {
	const webHost = desktopBridge().kind === "web";
	const [listing, setListing] = useState<WorkspacesListing | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [createDraft, setCreateDraft] = useState("");
	const [createEngine, setCreateEngine] = useState("");
	const [canMakeRoom, setCanMakeRoom] = useState(true);
	const [titleDraft, setTitleDraft] = useState("");
	const [imageDraft, setImageDraft] = useState("");
	const [imageAttempt, setImageAttempt] = useState<string | undefined>(undefined);
	const [imageError, setImageError] = useState<string | null>(null);
	const [inviteDraft, setInviteDraft] = useState("");
	const [inviteError, setInviteError] = useState<string | null>(null);
	const [supportPreview, setSupportPreview] = useState<WorkspaceSupportPreview | null>(null);
	const [supportReceipt, setSupportReceipt] = useState<SupportBundleReceipt | null>(null);
	const [pending, setPending] = useState<Set<string>>(() => new Set());
	const pendingRef = useRef<Set<string>>(new Set());
	const requestRef = useRef(0);
	const activeWorkspace = useActiveWorkspace();

	const begin = (key: string): boolean => {
		if (pendingRef.current.has(key)) return false;
		const next = new Set(pendingRef.current);
		next.add(key);
		pendingRef.current = next;
		setPending(next);
		return true;
	};
	const end = (key: string): void => {
		if (!pendingRef.current.has(key)) return;
		const next = new Set(pendingRef.current);
		next.delete(key);
		pendingRef.current = next;
		setPending(next);
	};

	const reloadListing = useCallback((): void => {
		const request = ++requestRef.current;
		setLoading(true);
		setLoadError(null);
		setActionError(null);
		void desktopBridge()
			.workspaceListing()
			.then((next) => {
				if (request !== requestRef.current) return;
				setListing(next);
			})
			.catch((caught: unknown) => {
				if (request !== requestRef.current) return;
				setLoadError(errorSentence(caught));
			})
			.finally(() => {
				if (request === requestRef.current) setLoading(false);
			});
	}, []);

	useEffect(() => {
		reloadListing();
		return () => {
			requestRef.current += 1;
		};
	}, [gatewayId, reloadListing]);

	useEffect(() => {
		let alive = true;
		void desktopBridge()
			.loadWorkspace(activeWorkspace)
			.then(
				(raw) => {
					if (!alive) return;
					const allowed = parseCanMakeRoomState(raw);
					setCanMakeRoom(allowed !== false);
				},
				() => {
					if (alive) setCanMakeRoom(true);
				},
			);
		return () => {
			alive = false;
		};
	}, [gatewayId, activeWorkspace]);

	const workspaces = useMemo(() => listing?.workspaces ?? [], [listing]);
	const engines = useMemo(() => listing?.engines ?? [], [listing]);

	useEffect(() => {
		if (engines.length === 0) return;
		setCreateEngine((current) => {
			if (current !== "" && engines.some((engine) => engine.name === current)) {
				return current;
			}
			return engines.find((engine) => engine.default === true)?.name ?? "";
		});
	}, [engines]);
	const current =
		workspaceName === undefined
			? null
			: (workspaces.find((workspace) => workspace.name === workspaceName) ?? null);
	const canAdminister = current !== null && current.can_administer !== false;
	const personal = current !== null && isPersonalWorkspace(current);
	const members = current === null ? [] : workspaceMembers(current);
	const engineChoiceList = current === null ? [] : engineChoices(engines, current.engine);
	const header = (
		title: string,
		subtitle: string,
		right?: { label: string; tone?: "ok" | "warn" | "mute" },
	) => (
		<header className="mscreen-head">
			<button type="button" className="mback" aria-label="Back" onClick={onBack}>
				‹
			</button>
			<div className="mtitle-wrap">
				<div className="mtitle">{title}</div>
				{subtitle !== "" ? <div className="msub">{subtitle}</div> : null}
			</div>
			{right !== undefined ? (
				<div className="mright">
					<Tag tone={right.tone ?? "mute"}>{right.label}</Tag>
				</div>
			) : null}
		</header>
	);

	useEffect(() => {
		setTitleDraft(current?.title ?? "");
	}, [current?.name, current?.title]);

	useEffect(() => {
		setImageDraft(current?.image ?? "");
	}, [current?.image]);

	useEffect(() => {
		setImageAttempt(undefined);
		setImageError(null);
		setInviteDraft("");
		setInviteError(null);
		setSupportPreview(null);
		setSupportReceipt(null);
		setActionError(null);
	}, [current?.name]);

	const error = loadError ?? actionError;
	const committedImage = current?.image ?? "";
	const imageDirty = imageDraft !== committedImage;
	const imageOutcome =
		imageAttempt === undefined
			? undefined
			: committedImage === imageAttempt
				? "applied"
				: imageError !== null
					? "refused"
					: "pending";
	const shareable = current !== null && workspaceShareable(current, activeWorkspace);

	const runUpdate = async (field: string, patch: Record<string, unknown>): Promise<void> => {
		if (current === null || !canAdminister || !begin(field)) return;
		setActionError(null);
		try {
			const next = await desktopBridge().updateWorkspace(current.name, patch);
			setListing(next);
		} catch (caught) {
			const message = errorSentence(caught);
			if (field === "image") setImageError(message);
			else setActionError(message);
		} finally {
			end(field);
		}
	};

	const createWorkspace = async (): Promise<void> => {
		const title = createDraft.trim();
		if (title === "" || !begin("create")) return;
		setActionError(null);
		try {
			const body = workspaceCreateBody(title, createEngine);
			const next = await desktopBridge().createWorkspace(body);
			setListing(next);
			setCreateDraft("");
			const created = next.workspaces.find((workspace) => workspace.name === body.name);
			const createdName = created?.name ?? body.name;
			if (createdName !== "") {
				requestWorkspaceSwitch(createdName);
				onSwitchWorkspace?.(createdName);
			}
			if (created !== undefined) onOpen(created.name);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			end("create");
		}
	};

	const saveTitle = async (): Promise<void> => {
		if (current === null || !canAdminister) return;
		const title = titleDraft.trim();
		if (title === "" || title === current.title) return;
		if (!begin("title")) return;
		setActionError(null);
		try {
			const next = await desktopBridge().updateWorkspace(current.name, { title });
			setListing(next);
			setTitleDraft(title);
		} catch (caught) {
			setActionError(errorSentence(caught));
			setTitleDraft(current.title);
		} finally {
			end("title");
		}
	};

	const inviteMember = async (): Promise<void> => {
		if (current === null || !canAdminister || !begin("invite")) return;
		const email = inviteDraft.trim();
		if (email === "") {
			end("invite");
			return;
		}
		setActionError(null);
		setInviteError(null);
		setInviteDraft("");
		try {
			const next = await desktopBridge().addWorkspaceMember(current.name, email);
			setListing(next);
		} catch (caught) {
			setInviteError(errorSentence(caught));
		} finally {
			end("invite");
		}
	};

	const removeMember = async (email: string): Promise<void> => {
		if (current === null || !canAdminister || !begin(`member:${email}`)) return;
		setActionError(null);
		try {
			const next = await desktopBridge().removeWorkspaceMember(current.name, email);
			setListing(next);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			end(`member:${email}`);
		}
	};

	const previewSupport = async (): Promise<void> => {
		if (current === null || !canAdminister || !begin("support")) return;
		setActionError(null);
		try {
			setSupportPreview(
				parseWorkspaceSupportPreview(
					await desktopBridge().workspaceSupportPreview(current.name),
				),
			);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			end("support");
		}
	};

	const downloadSupport = async (): Promise<void> => {
		if (current === null || !canAdminister || !begin("bundle")) return;
		setActionError(null);
		try {
			const result = await desktopBridge().downloadWorkspaceSupport(current.name);
			setSupportReceipt(result);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			end("bundle");
		}
	};

	const forgetWorkspace = async (): Promise<void> => {
		if (current === null || personal || !canAdminister || !begin("forget")) return;
		const previous = workspaces;
		const removed = current.name;
		const index = previous.findIndex((workspace) => workspace.name === removed);
		setActionError(null);
		try {
			const next = await desktopBridge().removeWorkspace(removed);
			setListing(next);
			const nextSelection = selectionAfterRemove(next.workspaces, removed, index);
			if (nextSelection !== null) {
				onOpen(nextSelection);
			} else {
				onBack();
			}
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			end("forget");
		}
	};

	if (workspaceName === undefined) {
		return (
			<>
				{header(
					"Workspaces",
					listing !== null ? `${workspaces.length} workspaces` : gatewayName,
				)}
				<div className="mscroll plain compact-workspaces-list" data-testid="workspaces">
					{error !== null ? (
						<div className="mstrip err" role="alert" data-testid="workspace-error">
							<span className="dot err" />
							<div className="txt">
								<span>{error}</span>
							</div>
							{loadError !== null ? (
								<button
									type="button"
									className="mbtn small"
									onClick={() => reloadListing()}
									data-testid="workspace-retry"
								>
									Retry
								</button>
							) : (
								<button
									type="button"
									className="mbtn small"
									onClick={() => setActionError(null)}
								>
									Dismiss
								</button>
							)}
						</div>
					) : null}
					{listing === null ? (
						loading ? (
							<div className="mempty">Loading…</div>
						) : null
					) : workspaces.length === 0 ? (
						<div className="mempty">No workspaces</div>
					) : (
						<div style={{ padding: "4px 6px 0" }}>
							{workspaces.map((workspace) => {
								const rowStatus = workspaceStatus(workspace);
								return (
									<button
										type="button"
										key={workspace.name}
										className={`msrow${workspace.name === current?.name ? " sel" : ""}`}
										onClick={() => onOpen(workspace.name)}
										data-testid={`workspace-row-${workspace.name}`}
										data-workspace={workspace.name}
									>
										<span className="st">
											<span className="nm">{workspace.title}</span>
											<span className="sub">
												<Dot
													tone={workspaceTone(
														rowStatus,
														workspace.running,
													)}
												/>
												{workspaceKind(workspace)} · {rowStatus} ·{" "}
												{workspace.engine ?? ""}
												{workspace.stage !== undefined &&
												workspace.stage !== "" ? (
													<span> · {workspace.stage}</span>
												) : null}
											</span>
											{workspace.error !== undefined &&
											workspace.error !== "" ? (
												<span
													className="sub"
													style={{ color: "var(--err)" }}
												>
													{workspace.error}
												</span>
											) : null}
										</span>
										<span className="rt">{workspace.engine ?? ""}</span>
									</button>
								);
							})}
						</div>
					)}
					{canMakeRoom ? (
						<footer className="mfooter">
							<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
								{engines.length > 0 ? (
									<div
										className="seg compact-seg"
										role="group"
										aria-label="Sandbox engine for the new workspace"
									>
										{engines.map((engine) => (
											<button
												type="button"
												key={engine.name}
												className={createEngine === engine.name ? "on" : ""}
												aria-pressed={createEngine === engine.name}
												disabled={!engineAvailable(engine)}
												onClick={() => setCreateEngine(engine.name)}
												data-testid={`create-engine-${engine.name}`}
											>
												{engineDisplayName(engine.name)}
											</button>
										))}
									</div>
								) : null}
								{engines.map((engine) => {
									const note = engineNote(engine);
									return note === "" ? null : (
										<div
											className="mdim"
											key={`note-${engine.name}`}
											style={{ fontSize: 11 }}
											data-testid={`engine-note-${engine.name}`}
										>
											{engineDisplayName(engine.name)}: {note}
										</div>
									);
								})}
								<div className="rowline">
									<input
										className="minput-box half"
										placeholder="New workspace"
										aria-label="New workspace name"
										value={createDraft}
										onChange={(event) => setCreateDraft(event.target.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												void createWorkspace();
											}
										}}
									/>
									<button
										type="button"
										className="mbtn primary"
										disabled={
											pending.has("create") || createDraft.trim() === ""
										}
										onClick={() => void createWorkspace()}
										data-testid="create-workspace"
									>
										Create
									</button>
								</div>
							</div>
						</footer>
					) : null}
				</div>
			</>
		);
	}

	if (listing === null) {
		return (
			<>
				{header(gatewayName === "" ? "Workspaces" : "Workspaces", gatewayName)}
				<div className="mempty" data-testid="workspaces">
					{loadError !== null ? loadError : "Loading…"}
				</div>
			</>
		);
	}

	if (current === null) {
		return (
			<>
				{header("Workspaces", gatewayName)}
				<div className="mempty" data-testid="workspaces">
					No workspace
				</div>
			</>
		);
	}

	const memberAction = (email: string) =>
		canAdminister && email !== "marcelo@waisman.dev" && !personal ? (
			<button
				type="button"
				className="mbtn small"
				disabled={pending.has(`member:${email}`)}
				onClick={() => void removeMember(email)}
				data-testid={`workspace-remove-${email}`}
			>
				Remove
			</button>
		) : null;

	const switchRow = (label: string, key: string, value: boolean, patchKey: string) => (
		<div className="mfield">
			<span className="lab">{label}</span>
			{canAdminister ? (
				<button
					type="button"
					className={`mswitch${value ? " on" : ""}`}
					role="switch"
					aria-label={label}
					aria-checked={value}
					disabled={pending.has(key)}
					onClick={() => void runUpdate(key, { [patchKey]: !value })}
					data-testid={`workspace-switch-${patchKey}`}
				>
					<i />
				</button>
			) : (
				<span className="val">{value ? "on" : "off"}</span>
			)}
		</div>
	);

	const detailSubtitle = [workspaceKind(current), workspaceStatus(current), current.engine ?? ""]
		.filter((part) => part !== "")
		.join(" · ");
	return (
		<>
			{header(current.title, detailSubtitle, {
				label: canAdminister ? workspaceStatus(current) : "read-only",
				tone: canAdminister ? workspaceStatusTone(workspaceStatus(current)) : "mute",
			})}
			<div className="mscroll plain compact-workspace-detail" data-testid="workspace-detail">
				{error !== null ? (
					<div className="mstrip err" role="alert" data-testid="workspace-error">
						<span className="dot err" />
						<div className="txt">
							<span>{error}</span>
						</div>
						<button
							type="button"
							className="mbtn small"
							onClick={() => setActionError(null)}
						>
							Dismiss
						</button>
					</div>
				) : null}
				<div className="mcard compact" style={{ marginTop: 10 }}>
					<div className="mcard-h">General</div>
					<div className="mfield">
						<span className="lab">Title</span>
						{canAdminister ? (
							<input
								className="compact-field"
								aria-label="Title"
								value={titleDraft}
								disabled={pending.has("title")}
								onChange={(event) => setTitleDraft(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										void saveTitle();
									}
								}}
								data-testid="workspace-title"
							/>
						) : (
							<span className="val" data-testid="workspace-title">
								{current.title}
							</span>
						)}
					</div>
					<div className="mfield">
						<span className="lab">Kind</span>
						<Tag>{workspaceKind(current)}</Tag>
					</div>
					<div className="mfield">
						<span className="lab">Engine</span>
						{canAdminister ? (
							<select
								className="compact-field mono"
								aria-label="Engine"
								value={(current.engine ?? "").trim()}
								disabled={pending.has("engine")}
								onChange={(event) =>
									void runUpdate("engine", { engine: event.target.value })
								}
								data-testid="workspace-engine"
							>
								{engineChoiceList.map((choice) => (
									<option
										key={choice.value}
										value={choice.value}
										disabled={choice.disabled}
									>
										{choice.label}
									</option>
								))}
							</select>
						) : (
							<span className="val" data-testid="workspace-engine">
								{current.engine ?? "default"}
							</span>
						)}
					</div>
					<div className="mfield">
						<span className="lab">Network</span>
						{canAdminister ? (
							<div className="seg compact-seg" role="group" aria-label="Network">
								{(["on", "off"] as const).map((value) => {
									const active =
										(current.network === "off" ? "off" : "on") === value;
									return (
										<button
											type="button"
											key={value}
											className={active ? "on" : ""}
											aria-pressed={active}
											onClick={() =>
												void runUpdate("network", { network: value })
											}
											data-testid={`workspace-network-${value}`}
										>
											{value}
										</button>
									);
								})}
							</div>
						) : (
							<span className="val">{current.network === "off" ? "off" : "on"}</span>
						)}
					</div>
					<div className="mfield stack">
						<span className="lab">Image</span>
						{canAdminister ? (
							<>
								<div className="rowline">
									<input
										className="compact-field half"
										aria-label="Sandbox image"
										placeholder="the engine's default image"
										value={imageDraft}
										disabled={pending.has("image")}
										onChange={(event) => {
											setImageDraft(event.target.value);
											setImageAttempt(undefined);
											setImageError(null);
										}}
										data-testid="workspace-image"
									/>
									<button
										type="button"
										className="mbtn small"
										disabled={!imageDirty || pending.has("image")}
										onClick={() => {
											setImageAttempt(imageDraft);
											setImageError(null);
											void runUpdate("image", { image: imageDraft });
										}}
										data-testid="workspace-image-apply"
									>
										Apply
									</button>
								</div>
								{imageOutcome === undefined ? null : (
									<span
										className="val"
										style={{
											color:
												imageOutcome === "refused"
													? "var(--err)"
													: imageOutcome === "applied"
														? "var(--ok)"
														: undefined,
										}}
										data-testid="workspace-image-outcome"
									>
										{imageOutcome === "applied"
											? "Applied — takes effect at the next sandbox"
											: imageOutcome === "pending"
												? "Applying…"
												: `Refused: ${imageError ?? ""}`}
									</span>
								)}
							</>
						) : (
							<span className="val" data-testid="workspace-image">
								{committedImage !== "" ? committedImage : "—"}
							</span>
						)}
					</div>
					<div className="mfield stack">
						<span className="lab">Network effect</span>
						<span className="val" style={{ fontSize: 12 }}>
							{(current.network === "off" ? "off" : "on") === "on"
								? "reaches the network as this machine: its tailnet and private networks included"
								: "no network at all: nothing to install, nothing to fetch"}
						</span>
					</div>
					{current.stage !== undefined && current.stage !== "" ? (
						<div className="mfield stack">
							<span className="lab">Stage</span>
							<span className="val">{current.stage}</span>
						</div>
					) : null}
					{current.error !== undefined && current.error !== "" ? (
						<div className="mfield stack">
							<span className="lab">Error</span>
							<span className="val" style={{ color: "var(--err)" }}>
								{current.error}
							</span>
						</div>
					) : null}
				</div>
				<div className="mcard compact">
					<div className="mcard-h">Sandbox</div>
					{switchRow(
						"Keep running when nobody watches",
						"keep_alive",
						current.keep_alive === true,
						"keep_alive",
					)}
					<div className="mdim" style={{ fontSize: 11, padding: "0 0 8px" }}>
						Stopping a sandbox kills what is running in it: a daemon or a cron job needs
						keep running.
					</div>
					{(current.network === "off" ? "off" : "on") === "on" ? (
						<>
							{switchRow(
								"Reach private networks",
								"private",
								current.private === true,
								"private",
							)}
							<div className="mdim" style={{ fontSize: 11, padding: "0 0 8px" }}>
								{current.private === true
									? "reaches this machine's LAN, link-local addresses, and its tailnet, as this machine"
									: "public internet only: this machine's LAN, link-local addresses, and its tailnet are refused"}
							</div>
						</>
					) : null}
					{switchRow(
						"Disable /dev/net/tun and /dev/kvm",
						"disable_devices",
						current.disable_devices === true,
						"disable_devices",
					)}
					<div className="mdim" style={{ fontSize: 11, padding: "0 0 8px" }}>
						{current.disable_devices === true
							? "no /dev/net/tun or /dev/kvm: nothing nested starts in this sandbox"
							: "binds /dev/net/tun and /dev/kvm, so a bubblewrap sandbox can run another acornd or a hypervisor inside itself"}
						{" · Changing this rebuilds the sandbox, so anything running in it stops."}
					</div>
					{switchRow(
						"Disable VM nesting",
						"disable_vm_nesting",
						current.disable_vm_nesting === true,
						"disable_vm_nesting",
					)}
					<div className="mdim" style={{ fontSize: 11 }}>
						Applies as chosen; the image on Apply. Everything takes effect at the next
						sandbox, and a device change rebuilds it.
					</div>
				</div>
				{shareable ? (
					<div className="mcard compact">
						<div className="mcard-h">Share {current.title}</div>
						<div className="mdim" style={{ fontSize: 12, padding: "0 0 8px" }}>
							{canAdminister
								? "Anyone you add speaks in this room's conversations. They cannot make, rename or delete one."
								: "The room's owner adds and removes guests."}
						</div>
						{members.map((member) => (
							<div className="mfield" key={member.email}>
								<span className="lab mono compact-email">{member.email}</span>
								<Tag tone={member.role === "owner" ? "ok" : "mute"}>
									{member.role}
								</Tag>
								{memberAction(member.email)}
							</div>
						))}
						{canAdminister ? (
							<div className="mfield stack">
								<div className="rowline">
									<input
										className="minput-box half"
										placeholder="Invite by email"
										aria-label="Invite by email"
										value={inviteDraft}
										onChange={(event) => {
											setInviteDraft(event.target.value);
											setInviteError(null);
										}}
										onKeyDown={(event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												void inviteMember();
											}
										}}
										data-testid="workspace-invite-input"
									/>
									<button
										type="button"
										className="mbtn small"
										disabled={
											pending.has("invite") || inviteDraft.trim() === ""
										}
										onClick={() => void inviteMember()}
										data-testid="workspace-invite"
									>
										Add guest
									</button>
								</div>
								<span className="mdim" style={{ fontSize: 11 }}>
									They have to be in People first.
								</span>
								{inviteError !== null ? (
									<span
										role="alert"
										style={{ color: "var(--err)", fontSize: 12 }}
										data-testid="workspace-invite-error"
									>
										{inviteError}
									</span>
								) : null}
							</div>
						) : null}
					</div>
				) : null}
				{canAdminister ? (
					<div className="mcard compact">
						<div className="mcard-h">Support</div>
						<div className="mfield">
							<button
								type="button"
								className="mbtn small half"
								disabled={pending.has("support")}
								onClick={() => void previewSupport()}
								data-testid="workspace-support-preview"
							>
								Support preview
							</button>
							<button
								type="button"
								className="mbtn small half"
								disabled={pending.has("bundle")}
								onClick={() => void downloadSupport()}
								data-testid="workspace-download-bundle"
							>
								{shareSheet ? "Share bundle" : "Download bundle"}
							</button>
						</div>
						{supportReceipt !== null ? (
							<div className="mfield stack">
								<span className="val" data-testid="workspace-support-path">
									{supportReceiptLabel(supportReceipt, { webHost })}
								</span>
							</div>
						) : null}
					</div>
				) : null}
				<div className="mclear" />
			</div>
			<footer className="mfooter">
				<div className="rowline">
					{canAdminister && !personal ? (
						<button
							type="button"
							className="mbtn danger half"
							disabled={pending.has("forget")}
							onClick={() => void forgetWorkspace()}
							data-testid="forget-workspace"
						>
							Forget workspace
						</button>
					) : null}
					{canAdminister ? (
						<button
							type="button"
							className="mbtn primary half"
							disabled={pending.has("title") || titleDraft.trim() === ""}
							onClick={() => void saveTitle()}
							data-testid="workspace-save"
						>
							Save
						</button>
					) : null}
				</div>
			</footer>
			{supportPreview !== null ? (
				<BottomSheet
					testId="workspace-support-panel"
					title="Support preview"
					hint={supportPreview.workspace}
					tall
					onClose={() => {
						setSupportPreview(null);
						setSupportReceipt(null);
					}}
					footer={
						<>
							<button
								type="button"
								className="mbtn small"
								onClick={() => {
									setSupportPreview(null);
									setSupportReceipt(null);
								}}
							>
								Close
							</button>
							<span className="spacer" />
							<button
								type="button"
								className="mbtn small primary"
								disabled={pending.has("bundle")}
								onClick={() => void downloadSupport()}
								data-testid="workspace-support-share"
							>
								{shareSheet ? "Share bundle" : "Download bundle"}
							</button>
						</>
					}
				>
					<div className="msupport-row">
						<span className="k">Created</span>
						<span className="v mono">{supportPreview.created}</span>
					</div>
					<div className="msec-h">Files</div>
					<div className="mcard">
						{supportPreview.files.map((file) => (
							<div className="msupport-file" key={file.name}>
								<span>{file.name}</span>
								<span>{formatBytes(file.size)}</span>
							</div>
						))}
					</div>
					<div className="msec-h">Redactions</div>
					<div className="mpad">
						<div className="rowline" style={{ flexWrap: "wrap", gap: 6 }}>
							{supportPreview.redactions.length === 0 ? (
								<span className="mdim">none</span>
							) : (
								supportPreview.redactions.map((item) => (
									<Tag key={item} tone="mute">
										{item}
									</Tag>
								))
							)}
						</div>
					</div>
					<div className="msec-h">Warnings</div>
					<div className="mpad">
						<span className="mdim">
							{supportPreview.warnings.length === 0
								? "none"
								: supportPreview.warnings.join(" · ")}
						</span>
					</div>
					{supportReceipt !== null ? (
						<div className="mpad">
							<span className="mmono" data-testid="workspace-support-sheet-path">
								{supportReceiptLabel(supportReceipt, { webHost })}
							</span>
						</div>
					) : null}
				</BottomSheet>
			) : null}
		</>
	);
}
