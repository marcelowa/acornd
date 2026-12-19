import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type {
	HostCapabilities,
	SupportBundleReceipt,
	WorkspaceSupportPreview,
	WorkspacesListing,
} from "../bridge";
import { supportReceiptLabel } from "../navigationState";
import { WindowFrame } from "../components/WindowFrame";
import { Button, Dot, Tag } from "../components/primitives";
import { activeGateway, useGatewayStore } from "../gateways";
import { formatBytes, parseWorkspaceSupportPreview } from "../slice8Data";
import {
	engineAvailable,
	engineChoices,
	engineNote,
	engineDisplayName,
	isPersonalWorkspace,
	parseCanMakeRoomState,
	selectionAfterListing,
	selectionAfterRemove,
	workspaceCreateBody,
	workspaceKind,
	workspaceMembers,
	workspaceRowSummary,
	workspaceShareable,
	workspaceStatus,
	workspaceStatusTone,
	workspaceTone,
} from "../workspaces/workspaceData";
import { requestWorkspaceSwitch, useActiveWorkspace } from "../workspaceScope";

interface Member {
	email: string;
	role: "owner" | "guest";
}

interface Workspace {
	name: string;
	title: string;
	kind: "personal" | "room";
	status: "ready" | "opening" | "failed";
	stage?: string;
	error?: string;
	engine: string;
	members: Member[];
	keepAlive: boolean;
	privateNet: boolean;
	disableDevices: boolean;
}

const seed: Workspace[] = [
	{
		name: "marcelo",
		title: "Personal",
		kind: "personal",
		status: "ready",
		engine: "bwrap",
		members: [{ email: "marcelo@example.com", role: "owner" }],
		keepAlive: false,
		privateNet: false,
		disableDevices: false,
	},
	{
		name: "acornd",
		title: "acornd",
		kind: "room",
		status: "ready",
		engine: "bwrap",
		members: [
			{ email: "marcelo@example.com", role: "owner" },
			{ email: "sofia@example.com", role: "guest" },
		],
		keepAlive: false,
		privateNet: true,
		disableDevices: false,
	},
	{
		name: "site",
		title: "site",
		kind: "room",
		status: "ready",
		engine: "youki",
		members: [{ email: "marcelo@example.com", role: "owner" }],
		keepAlive: true,
		privateNet: false,
		disableDevices: false,
	},
	{
		name: "infra",
		title: "infra",
		kind: "room",
		status: "opening",
		stage: "pulling image node:26-alpine",
		engine: "microsandbox",
		members: [{ email: "marcelo@example.com", role: "owner" }],
		keepAlive: false,
		privateNet: false,
		disableDevices: false,
	},
	{
		name: "old-site",
		title: "old-site",
		kind: "room",
		status: "failed",
		error: "image pull failed: unauthorized",
		engine: "bwrap",
		members: [{ email: "marcelo@example.com", role: "owner" }],
		keepAlive: false,
		privateNet: false,
		disableDevices: true,
	},
];

function PreviewWorkspaces({ initialWorkspace }: { initialWorkspace?: string | undefined }) {
	const [workspaces, setWorkspaces] = useState<Workspace[]>(seed);
	const [selected, setSelected] = useState(initialWorkspace ?? "acornd");
	const [draftName, setDraftName] = useState("");
	const current = workspaces.find((workspace) => workspace.name === selected) ?? seed[0]!;

	const update = (patch: Partial<Workspace>) => {
		setWorkspaces((list) =>
			list.map((workspace) =>
				workspace.name === current.name ? { ...workspace, ...patch } : workspace,
			),
		);
	};

	const create = () => {
		const title = draftName.trim();
		if (title === "") return;
		const base = title.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
		let name = base;
		let index = 2;
		while (workspaces.some((workspace) => workspace.name === name)) {
			name = `${base}-${index}`;
			index += 1;
		}
		const created: Workspace = {
			name,
			title,
			kind: "room",
			status: "ready",
			engine: "bwrap",
			members: [{ email: "marcelo@example.com", role: "owner" }],
			keepAlive: false,
			privateNet: false,
			disableDevices: false,
		};
		setWorkspaces((list) => [...list, created]);
		setSelected(name);
		setDraftName("");
	};

	const forget = () => {
		if (current.kind === "personal") return;
		setWorkspaces((list) => list.filter((workspace) => workspace.name !== current.name));
		setSelected(
			workspaces.find((workspace) => workspace.name !== current.name)?.name ?? "marcelo",
		);
	};

	return (
		<WindowFrame title="Workspaces">
			<div className="ws-window" data-testid="workspaces">
				<aside className="wslist">
					<div className="grp" style={{ padding: "10px 8px 6px" }}>
						Workspaces
					</div>
					{workspaces.map((workspace) => (
						<button
							type="button"
							key={workspace.name}
							className={`wsrow${workspace.name === current.name ? " on" : ""}`}
							onClick={() => setSelected(workspace.name)}
						>
							<Dot
								tone={
									workspace.status === "ready"
										? "ok"
										: workspace.status === "opening"
											? "run"
											: "err"
								}
							/>
							<div>
								<div className="nm">{workspace.title}</div>
								<div className="sub">
									{workspace.kind} ·{" "}
									{workspace.status === "ready"
										? `${workspace.members.length} member${workspace.members.length === 1 ? "" : "s"}`
										: workspace.status}
								</div>
							</div>
							<span className="rt">{workspace.engine}</span>
						</button>
					))}
					<div className="ws-new">
						<input
							className="input"
							placeholder="New workspace"
							value={draftName}
							onChange={(event) => setDraftName(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") create();
							}}
							aria-label="New workspace name"
						/>
						<Button
							variant="primary"
							className="btn-sm"
							onClick={create}
							data-testid="create-workspace"
						>
							Create
						</Button>
					</div>
				</aside>

				<section className="detail">
					<div className="dhead">
						<div>
							<div className="ttl">{current.title}</div>
							<div className="row" style={{ marginTop: 5, gap: 6 }}>
								<Tag>{current.kind}</Tag>
								{current.status === "ready" ? <Tag tone="ok">ready</Tag> : null}
								{current.status === "opening" ? (
									<Tag tone="warn">opening</Tag>
								) : null}
								{current.status === "failed" ? <Tag tone="warn">failed</Tag> : null}
								{current.status === "opening" && current.stage ? (
									<span className="mono dim" style={{ fontSize: 11.5 }}>
										{current.stage}
									</span>
								) : null}
								{current.status === "failed" && current.error ? (
									<span
										className="mono"
										style={{ fontSize: 11.5, color: "var(--err)" }}
									>
										{current.error}
									</span>
								) : null}
							</div>
						</div>
					</div>

					<div className="pane-b">
						<div className="grid2">
							<div className="card">
								<h3 className="card-h">General</h3>
								<div className="frow">
									<span className="field-label">Title</span>
									<div className="input" style={{ maxWidth: 240 }}>
										{current.title}
									</div>
								</div>
								<div className="frow">
									<span className="field-label">Kind</span>
									<div className="seg" style={{ width: 200 }}>
										<button
											type="button"
											className={current.kind === "personal" ? "on" : ""}
										>
											Personal
										</button>
										<button
											type="button"
											className={current.kind === "room" ? "on" : ""}
										>
											Room
										</button>
									</div>
								</div>
								<div className="frow">
									<span className="field-label">Engine</span>
									<div className="select">
										<span className="mono">{current.engine}</span>
										<span className="tri" />
									</div>
								</div>
							</div>

							<div className="card">
								<h3 className="card-h">Sandbox</h3>
								<Switch
									label="Keep running when nobody watches"
									checked={current.keepAlive}
									onChange={(value) => update({ keepAlive: value })}
								/>
								<Switch
									label="Reach private networks"
									checked={current.privateNet}
									onChange={(value) => update({ privateNet: value })}
								/>
								<Switch
									label="Disable /dev/net/tun and /dev/kvm"
									checked={current.disableDevices}
									onChange={(value) => update({ disableDevices: value })}
								/>
								<div className="row" style={{ marginTop: 12 }}>
									<Button className="btn-sm">Support preview</Button>
									<Button className="btn-sm">Download bundle</Button>
								</div>
							</div>
						</div>

						<h2 className="gal-sub">Members</h2>
						<div className="card">
							{current.members.map((member) => (
								<div className="engine-row" key={member.email}>
									<Dot tone={member.role === "owner" ? "ok" : "idle"} />
									<span style={{ fontSize: 13.5 }}>{member.email}</span>
									<Tag tone={member.role === "owner" ? "ok" : "mute"}>
										{member.role}
									</Tag>
									<span className="spacer" />
									{member.role === "guest" ? (
										<Button className="btn-sm">Remove</Button>
									) : null}
								</div>
							))}
							<div className="row" style={{ marginTop: 10 }}>
								<div className="input ph" style={{ maxWidth: 240 }}>
									Invite by email
								</div>
								<Button className="btn-sm">Invite</Button>
							</div>
						</div>

						<div
							className="row"
							style={{ marginTop: 18, justifyContent: "space-between" }}
						>
							<Button
								className="btn-sm"
								onClick={forget}
								disabled={current.kind === "personal"}
								data-testid="forget-workspace"
							>
								Forget workspace
							</Button>
							<Button variant="primary" className="btn-sm">
								Save
							</Button>
						</div>
					</div>
				</section>
			</div>
		</WindowFrame>
	);
}

function Switch({
	label,
	checked,
	onChange,
}: {
	label: string;
	checked: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<div
			className="engine-row"
			style={{ cursor: "pointer" }}
			onClick={() => onChange(!checked)}
		>
			<span style={{ fontSize: 13.5, flex: 1 }}>{label}</span>
			<button
				type="button"
				className={`tgl${checked ? " on" : ""}`}
				aria-pressed={checked}
				aria-label={label}
			>
				<i />
			</button>
		</div>
	);
}

export function Workspaces({
	initialWorkspace,
	capabilities,
}: {
	initialWorkspace?: string | undefined;
	capabilities?: HostCapabilities | undefined;
} = {}) {
	if (desktopBridge().kind !== "preview") {
		return <RealWorkspaces initialWorkspace={initialWorkspace} capabilities={capabilities} />;
	}
	return <PreviewWorkspaces initialWorkspace={initialWorkspace} />;
}

type UpdateField =
	| "title"
	| "image"
	| "engine"
	| "network"
	| "keep_alive"
	| "private"
	| "disable_devices"
	| "disable_vm_nesting";

function RealWorkspaces({
	initialWorkspace,
	capabilities,
}: {
	initialWorkspace?: string | undefined;
	capabilities?: HostCapabilities | undefined;
} = {}) {
	const gatewayStore = useGatewayStore();
	const gatewayId = activeGateway(gatewayStore)?.id ?? "";
	const [listing, setListing] = useState<WorkspacesListing | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [selectedName, setSelectedName] = useState<string | null>(initialWorkspace ?? null);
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
	const [shareSheet, setShareSheet] = useState(capabilities?.shareSheet === true);
	const webHost = desktopBridge().kind === "web";
	const activeWorkspace = useActiveWorkspace();
	const engineList = useMemo(() => listing?.engines ?? [], [listing]);
	const [pending, setPending] = useState<Set<string>>(() => new Set());
	const pendingRef = useRef<Set<string>>(new Set());
	const requestRef = useRef(0);
	const selectedNameRef = useRef<string | null>(null);
	selectedNameRef.current = selectedName;
	useEffect(() => {
		if (capabilities !== undefined) {
			setShareSheet(capabilities.shareSheet);
			return;
		}
		let alive = true;
		void desktopBridge()
			.capabilities()
			.then(
				(value) => {
					if (alive) setShareSheet(value.shareSheet);
				},
				() => undefined,
			);
		return () => {
			alive = false;
		};
	}, [capabilities]);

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
		setListing(null);
		void desktopBridge()
			.workspaceListing()
			.then((next) => {
				if (request !== requestRef.current) return;
				setListing(next);
				setSelectedName((previous) => selectionAfterListing(next.workspaces, previous));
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

	useEffect(() => {
		if (engineList.length === 0) return;
		setCreateEngine((current) => {
			if (current !== "" && engineList.some((engine) => engine.name === current)) {
				return current;
			}
			return engineList.find((engine) => engine.default === true)?.name ?? "";
		});
	}, [engineList]);

	const workspaces = listing?.workspaces ?? [];
	const engines = engineList;
	const workspacesDir = listing?.workspacesDir ?? "";
	const current =
		selectedName === null
			? null
			: (workspaces.find((workspace) => workspace.name === selectedName) ?? null);
	const canAdminister = current !== null && current.can_administer !== false;
	const personal = current !== null && isPersonalWorkspace(current);
	const status = current === null ? "" : workspaceStatus(current);
	const kind = current === null ? "" : workspaceKind(current);
	const members = current === null ? [] : workspaceMembers(current);
	const engineChoiceList = current === null ? [] : engineChoices(engines, current.engine);
	const selectedEngineValue = current === null ? "" : (current.engine ?? "").trim();
	const selectedEngineChoice = engineChoiceList.find(
		(choice) => choice.value === selectedEngineValue,
	);
	const titleDirty = current !== null && titleDraft.trim() !== current.title;
	const createPending = pending.has("create");
	const titlePending = pending.has("title");
	const enginePending = pending.has("engine");
	const networkPending = pending.has("network");
	const keepAlivePending = pending.has("keep_alive");
	const privatePending = pending.has("private");
	const disableDevicesPending = pending.has("disable_devices");
	const disableVmNestingPending = pending.has("disable_vm_nesting");
	const invitePending = pending.has("invite");
	const forgetPending = pending.has("forget");
	const supportPreviewPending = pending.has("support-preview");
	const supportDownloadPending = pending.has("support-download");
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
	const canCreate = canMakeRoom;

	useEffect(() => {
		setTitleDraft(current?.title ?? "");
	}, [current?.name, current?.title]);

	useEffect(() => {
		setImageDraft(current?.image ?? "");
	}, [current?.image]);

	useEffect(() => {
		setImageAttempt(undefined);
		setImageError(null);
	}, [current?.name]);

	useEffect(() => {
		setSupportPreview(null);
		setSupportReceipt(null);
		setInviteError(null);
	}, [current?.name]);

	const runUpdate = async (
		field: UpdateField,
		patch: Record<string, unknown>,
		oldTitle?: string,
	): Promise<void> => {
		if (current === null || !canAdminister) return;
		if (!begin(field)) return;
		const workspaceName = current.name;
		const request = requestRef.current;
		setActionError(null);
		try {
			const next = await desktopBridge().updateWorkspace(workspaceName, patch);
			if (request !== requestRef.current) return;
			setListing(next);
			setSelectedName((previous) => selectionAfterListing(next.workspaces, previous));
		} catch (caught) {
			if (request !== requestRef.current) return;
			const message = errorSentence(caught);
			if (field === "image") setImageError(message);
			else setActionError(message);
			if (
				field === "title" &&
				oldTitle !== undefined &&
				selectedNameRef.current === workspaceName
			) {
				setTitleDraft(oldTitle);
			}
		} finally {
			end(field);
		}
	};

	const commitTitle = async (): Promise<void> => {
		if (current === null || !canAdminister) return;
		const nextTitle = titleDraft.trim();
		if (nextTitle === "" || nextTitle === current.title) return;
		await runUpdate("title", { title: nextTitle }, current.title);
	};

	const createWorkspace = async (): Promise<void> => {
		const title = createDraft.trim();
		if (title === "" || !begin("create")) return;
		const body = workspaceCreateBody(title, createEngine);
		const oldNames = new Set(workspaces.map((workspace) => workspace.name));
		const request = requestRef.current;
		setActionError(null);
		try {
			const next = await desktopBridge().createWorkspace(body);
			if (request !== requestRef.current) return;
			const created =
				next.workspaces.find((workspace) => workspace.name === body.name) ??
				next.workspaces.find((workspace) => !oldNames.has(workspace.name));
			setListing(next);
			const createdName = created?.name ?? body.name;
			setSelectedName((previous) =>
				selectionAfterListing(next.workspaces, previous, createdName),
			);
			requestWorkspaceSwitch(createdName);
			setCreateDraft("");
		} catch (caught) {
			if (request !== requestRef.current) return;
			setActionError(errorSentence(caught));
		} finally {
			end("create");
		}
	};

	const inviteMember = async (): Promise<void> => {
		if (current === null || !canAdminister) return;
		const email = inviteDraft.trim();
		if (email === "" || !begin("invite")) return;
		const workspaceName = current.name;
		const request = requestRef.current;
		setActionError(null);
		setInviteError(null);
		setInviteDraft("");
		try {
			const next = await desktopBridge().addWorkspaceMember(workspaceName, email);
			if (request !== requestRef.current) return;
			setListing(next);
			setSelectedName((previous) => selectionAfterListing(next.workspaces, previous));
		} catch (caught) {
			if (request !== requestRef.current) return;
			setInviteError(errorSentence(caught));
		} finally {
			end("invite");
		}
	};

	const removeMember = async (email: string): Promise<void> => {
		if (current === null || !canAdminister) return;
		const key = `remove-member:${email}`;
		if (!begin(key)) return;
		const workspaceName = current.name;
		const request = requestRef.current;
		setActionError(null);
		try {
			const next = await desktopBridge().removeWorkspaceMember(workspaceName, email);
			if (request !== requestRef.current) return;
			setListing(next);
			setSelectedName((previous) => selectionAfterListing(next.workspaces, previous));
		} catch (caught) {
			if (request !== requestRef.current) return;
			setActionError(errorSentence(caught));
		} finally {
			end(key);
		}
	};

	const previewSupport = async (): Promise<void> => {
		if (current === null || !canAdminister || !begin("support-preview")) return;
		const workspaceName = current.name;
		const request = requestRef.current;
		setActionError(null);
		try {
			const preview = parseWorkspaceSupportPreview(
				await desktopBridge().workspaceSupportPreview(workspaceName),
			);
			if (request !== requestRef.current) return;
			setSupportPreview(preview);
		} catch (caught) {
			if (request !== requestRef.current) return;
			setActionError(errorSentence(caught));
		} finally {
			end("support-preview");
		}
	};

	const downloadSupport = async (): Promise<void> => {
		if (current === null || !canAdminister || !begin("support-download")) return;
		const workspaceName = current.name;
		const request = requestRef.current;
		setActionError(null);
		try {
			const result = await desktopBridge().downloadWorkspaceSupport(workspaceName);
			if (request !== requestRef.current) return;
			setSupportReceipt(result);
		} catch (caught) {
			if (request !== requestRef.current) return;
			setActionError(errorSentence(caught));
		} finally {
			end("support-download");
		}
	};

	const forgetWorkspace = async (): Promise<void> => {
		if (current === null || personal || !canAdminister || !begin("forget")) return;
		const removedName = current.name;
		const previousIndex = workspaces.findIndex((workspace) => workspace.name === removedName);
		const request = requestRef.current;
		setActionError(null);
		try {
			const next = await desktopBridge().removeWorkspace(removedName);
			if (request !== requestRef.current) return;
			setListing(next);
			setSelectedName(() =>
				selectionAfterRemove(next.workspaces, removedName, previousIndex),
			);
		} catch (caught) {
			if (request !== requestRef.current) return;
			setActionError(errorSentence(caught));
		} finally {
			end("forget");
		}
	};

	return (
		<WindowFrame title="Workspaces">
			<div className="ws-window" data-testid="workspaces">
				<aside className="wslist">
					<div className="grp" style={{ padding: "10px 8px 6px" }}>
						Workspaces
					</div>
					{workspaces.map((workspace) => {
						const rowStatus = workspaceStatus(workspace);
						return (
							<button
								type="button"
								key={workspace.name}
								className={`wsrow${workspace.name === current?.name ? " on" : ""}`}
								onClick={() => setSelectedName(workspace.name)}
								data-testid="real-workspace-row"
								data-workspace={workspace.name}
							>
								<Dot tone={workspaceTone(rowStatus, workspace.running)} />
								<div>
									<div className="nm">{workspace.title}</div>
									<div className="sub">{workspaceRowSummary(workspace)}</div>
								</div>
								<span className="rt">{workspace.engine ?? ""}</span>
							</button>
						);
					})}
					{listing !== null && canCreate ? (
						<div
							className="ws-new"
							style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}
						>
							{engines.length > 0 ? (
								<div
									className="seg"
									role="group"
									aria-label="Sandbox engine for the new workspace"
									style={{ flexWrap: "wrap" }}
								>
									{engines.map((engine) => (
										<button
											type="button"
											key={engine.name}
											className={createEngine === engine.name ? "on" : ""}
											aria-pressed={createEngine === engine.name}
											disabled={!engineAvailable(engine)}
											title={engineNote(engine)}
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
										className="dim"
										key={`note-${engine.name}`}
										style={{ fontSize: 11 }}
										data-testid={`engine-note-${engine.name}`}
									>
										{engineDisplayName(engine.name)}: {note}
									</div>
								);
							})}
							<div className="row" style={{ gap: 6 }}>
								<input
									className="input"
									placeholder="New workspace name"
									value={createDraft}
									disabled={createPending}
									onChange={(event) => setCreateDraft(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											void createWorkspace();
										}
									}}
									aria-label="New workspace name"
								/>
								<Button
									variant="primary"
									className="btn-sm"
									onClick={() => void createWorkspace()}
									disabled={createPending || createDraft.trim() === ""}
									data-testid="create-workspace"
								>
									Create
								</Button>
							</div>
							<div className="dim" style={{ fontSize: 11 }}>
								The folder is created inside the workspaces folder, and the new
								workspace opens with an empty conversation. The sandbox engine is
								fixed when the workspace is made.
							</div>
						</div>
					) : null}
				</aside>

				<section className="detail">
					{error !== null ? (
						<div className="gw-strip err" role="alert" data-testid="workspace-error">
							<Dot tone="err" />
							<span>{error}</span>
							<span className="spacer" />
							{loadError !== null ? (
								<Button
									className="btn-sm"
									onClick={() => reloadListing()}
									data-testid="workspace-retry"
								>
									Retry
								</Button>
							) : (
								<Button className="btn-sm" onClick={() => setActionError(null)}>
									Dismiss
								</Button>
							)}
						</div>
					) : null}
					{listing === null ? (
						loading ? (
							<div className="empty-pane">Loading…</div>
						) : null
					) : workspaces.length === 0 ? (
						<div className="empty-pane">No workspaces</div>
					) : current === null ? null : (
						<>
							<div className="dhead">
								<div className="row" style={{ alignItems: "flex-start" }}>
									<div>
										<div className="ttl">{current.title}</div>
										<div
											className="mono dim"
											style={{ marginTop: 4, fontSize: 11.5 }}
										>
											{kind} · {current.engine ?? ""}
										</div>
									</div>
									<span className="spacer" />
									<Tag tone={workspaceStatusTone(status)}>{status}</Tag>
									{!canAdminister ? <Tag tone="mute">read-only</Tag> : null}
								</div>
								{current.stage !== undefined && current.stage.trim() !== "" ? (
									<div
										className="mono dim"
										style={{ marginTop: 6, fontSize: 11.5 }}
									>
										{current.stage}
									</div>
								) : null}
								{current.error !== undefined && current.error.trim() !== "" ? (
									<div
										className="mono"
										style={{
											marginTop: 6,
											fontSize: 11.5,
											color: "var(--err)",
										}}
									>
										{current.error}
									</div>
								) : null}
							</div>

							<div className="pane-b">
								<div className="grid2">
									<div className="card">
										<h3 className="card-h">General</h3>
										<div className="frow">
											<span className="field-label">Title</span>
											{canAdminister ? (
												<>
													<div
														className="input"
														style={{ maxWidth: 280 }}
													>
														<input
															data-testid="workspace-title"
															aria-label="Title"
															value={titleDraft}
															disabled={titlePending}
															onChange={(event) =>
																setTitleDraft(event.target.value)
															}
															onBlur={() => {
																if (titleDirty) void commitTitle();
															}}
															onKeyDown={(event) => {
																if (event.key === "Enter") {
																	event.preventDefault();
																	void commitTitle();
																}
															}}
														/>
													</div>
													{titleDirty ? (
														<span
															className="mono dim"
															style={{ fontSize: 10.5 }}
															data-testid="workspace-title-dirty"
														>
															unsaved
														</span>
													) : null}
												</>
											) : (
												<span
													className="mono"
													data-testid="workspace-title"
												>
													{current.title}
												</span>
											)}
										</div>
										<div className="frow">
											<span className="field-label">Kind</span>
											<Tag>{kind}</Tag>
										</div>
										<div className="frow">
											<span className="field-label">Engine</span>
											{canAdminister ? (
												<select
													className="gw-input mono"
													data-testid="workspace-engine"
													aria-label="Engine"
													value={selectedEngineValue}
													disabled={enginePending}
													onChange={(event) => {
														const value = event.target.value;
														if (value === selectedEngineValue) return;
														void runUpdate("engine", { engine: value });
													}}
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
												<span
													className="mono"
													data-testid="workspace-engine"
												>
													{selectedEngineChoice?.label ??
														current.engine ??
														"default"}
												</span>
											)}
										</div>
										{workspacesDir !== "" ? (
											<div className="frow">
												<span className="field-label">Folder</span>
												<span
													className="mono"
													style={{
														fontSize: 12.5,
														overflowWrap: "anywhere",
													}}
													data-testid="workspace-folder"
												>
													{workspacesDir}
												</span>
											</div>
										) : null}
										<div className="frow">
											<span className="field-label">Network</span>
											{canAdminister ? (
												<div
													className="seg"
													style={{ width: 160 }}
													role="group"
													aria-label="Network"
												>
													{(["on", "off"] as const).map((value) => {
														const active =
															(current.network === "off"
																? "off"
																: "on") === value;
														return (
															<button
																type="button"
																key={value}
																className={active ? "on" : ""}
																aria-pressed={active}
																data-testid={`workspace-network-${value}`}
																disabled={networkPending}
																onClick={() => {
																	if (!active) {
																		void runUpdate("network", {
																			network: value,
																		});
																	}
																}}
															>
																{value === "on" ? "On" : "Off"}
															</button>
														);
													})}
												</div>
											) : (
												<span
													className="mono"
													data-testid="workspace-network"
												>
													{current.network === "off" ? "Off" : "On"}
												</span>
											)}
											<div
												className="dim"
												style={{ fontSize: 11, marginTop: -4 }}
											>
												{(current.network === "off" ? "off" : "on") === "on"
													? "reaches the network as this machine: its tailnet and private networks included"
													: "no network at all: nothing to install, nothing to fetch"}
											</div>
										</div>
										<div className="frow" style={{ alignItems: "flex-start" }}>
											<span className="field-label">Image</span>
											<div style={{ flex: 1, maxWidth: 360 }}>
												{canAdminister ? (
													<div className="row" style={{ gap: 6 }}>
														<input
															className="gw-input mono"
															style={{ flex: 1 }}
															value={imageDraft}
															placeholder="the engine's default image"
															aria-label="Sandbox image"
															disabled={pending.has("image")}
															onChange={(event) => {
																setImageDraft(event.target.value);
																setImageAttempt(undefined);
																setImageError(null);
															}}
															data-testid="workspace-image"
														/>
														<Button
															className="btn-sm"
															disabled={
																!imageDirty ||
																pending.has("image") ||
																current === null
															}
															onClick={() => {
																setImageAttempt(imageDraft);
																setImageError(null);
																void runUpdate("image", {
																	image: imageDraft,
																});
															}}
															data-testid="workspace-image-apply"
														>
															Apply
														</Button>
													</div>
												) : (
													<span
														className="mono"
														data-testid="workspace-image"
													>
														{committedImage !== ""
															? committedImage
															: "—"}
													</span>
												)}
												{imageOutcome === undefined ? null : (
													<div
														style={{
															fontSize: 11,
															marginTop: 4,
															color:
																imageOutcome === "refused"
																	? "var(--err)"
																	: imageOutcome === "applied"
																		? "var(--ok)"
																		: "var(--fg-dim)",
														}}
														data-testid="workspace-image-outcome"
													>
														{imageOutcome === "applied"
															? "Applied — takes effect at the next sandbox"
															: imageOutcome === "pending"
																? "Applying…"
																: `Refused: ${imageError ?? ""}`}
													</div>
												)}
											</div>
										</div>
									</div>

									<div className="card">
										<h3 className="card-h">Sandbox</h3>
										{canAdminister ? (
											<>
												<RealSwitch
													label="Keep running when nobody watches"
													checked={current.keep_alive === true}
													disabled={keepAlivePending}
													testId="workspace-toggle-keep_alive"
													onChange={(value) =>
														void runUpdate("keep_alive", {
															keep_alive: value,
														})
													}
												/>
												<div
													className="dim"
													style={{
														fontSize: 11,
														marginTop: -2,
														marginBottom: 8,
													}}
												>
													Stopping a sandbox kills what is running in it:
													a daemon or a cron job needs keep running.
												</div>
												{(current.network === "off" ? "off" : "on") ===
												"on" ? (
													<>
														<RealSwitch
															label="Reach private networks"
															checked={current.private === true}
															disabled={privatePending}
															testId="workspace-toggle-private"
															onChange={(value) =>
																void runUpdate("private", {
																	private: value,
																})
															}
														/>
														<div
															className="dim"
															style={{
																fontSize: 11,
																marginTop: -2,
																marginBottom: 8,
															}}
														>
															{current.private === true
																? "reaches this machine's LAN, link-local addresses, and its tailnet, as this machine"
																: "public internet only: this machine's LAN, link-local addresses, and its tailnet are refused"}
														</div>
													</>
												) : null}
												<RealSwitch
													label="Disable /dev/net/tun and /dev/kvm"
													checked={current.disable_devices === true}
													disabled={disableDevicesPending}
													testId="workspace-toggle-disable_devices"
													onChange={(value) =>
														void runUpdate("disable_devices", {
															disable_devices: value,
														})
													}
												/>
												<div
													className="dim"
													style={{ fontSize: 11, marginTop: -2 }}
												>
													{current.disable_devices === true
														? "no /dev/net/tun or /dev/kvm: nothing nested starts in this sandbox"
														: "binds /dev/net/tun and /dev/kvm, so a bubblewrap sandbox can run another acornd or a hypervisor inside itself"}
												</div>
												<div
													className="dim"
													style={{ fontSize: 11, marginTop: 4 }}
												>
													Changing this rebuilds the sandbox, so anything
													running in it stops.
												</div>
												<RealSwitch
													label="Disable VM nesting"
													checked={current.disable_vm_nesting === true}
													disabled={disableVmNestingPending}
													testId="workspace-toggle-disable_vm_nesting"
													onChange={(value) =>
														void runUpdate("disable_vm_nesting", {
															disable_vm_nesting: value,
														})
													}
												/>
											</>
										) : (
											<>
												<ReadOnlySwitch
													label="Keep running when nobody watches"
													checked={current.keep_alive === true}
												/>
												{(current.network === "off" ? "off" : "on") ===
												"on" ? (
													<ReadOnlySwitch
														label="Reach private networks"
														checked={current.private === true}
													/>
												) : null}
												<ReadOnlySwitch
													label="Disable /dev/net/tun and /dev/kvm"
													checked={current.disable_devices === true}
												/>
												<ReadOnlySwitch
													label="Disable VM nesting"
													checked={current.disable_vm_nesting === true}
												/>
											</>
										)}
										<div
											className="dim"
											style={{ fontSize: 11, marginTop: 10 }}
										>
											Applies as chosen; the image on Apply. Everything takes
											effect at the next sandbox, and a device change rebuilds
											it.
										</div>
										{canAdminister ? (
											<div className="row" style={{ marginTop: 12 }}>
												<Button
													className="btn-sm"
													disabled={supportPreviewPending}
													onClick={() => void previewSupport()}
													data-testid="workspace-support-preview"
												>
													Support preview
												</Button>
												<Button
													className="btn-sm"
													disabled={supportDownloadPending}
													onClick={() => void downloadSupport()}
													data-testid="workspace-download-bundle"
												>
													{shareSheet
														? "Share bundle"
														: "Download bundle"}
												</Button>
											</div>
										) : null}
										{supportReceipt !== null ? (
											<div
												className="row"
												style={{ marginTop: 10 }}
												data-testid="workspace-support-path"
											>
												<span className="mono" style={{ fontSize: 11.5 }}>
													{supportReceiptLabel(supportReceipt, {
														webHost,
													})}
												</span>
											</div>
										) : null}
									</div>
								</div>

								{supportPreview !== null ? (
									<div
										className="card"
										style={{ marginTop: 16 }}
										data-testid="workspace-support-panel"
									>
										<div className="row" style={{ marginBottom: 10 }}>
											<h3 className="card-h" style={{ margin: 0 }}>
												Support preview
											</h3>
											<span className="mono dim">
												{supportPreview.workspace}
											</span>
											<span className="spacer" />
											<Button
												className="btn-sm"
												onClick={() => setSupportPreview(null)}
												data-testid="workspace-support-close"
											>
												Close
											</Button>
										</div>
										<div className="frow">
											<span className="field-label">Created</span>
											<span className="mono">{supportPreview.created}</span>
										</div>
										<div className="frow" style={{ alignItems: "flex-start" }}>
											<span className="field-label">Files</span>
											<div style={{ flex: 1, minWidth: 0 }}>
												{supportPreview.files.length === 0 ? (
													<span className="dim">none</span>
												) : (
													supportPreview.files.map((file) => (
														<div
															className="row"
															key={file.name}
															style={{
																justifyContent: "space-between",
																gap: 12,
															}}
														>
															<span
																className="mono"
																style={{ fontSize: 12 }}
															>
																{file.name}
															</span>
															<span className="mono dim">
																{formatBytes(file.size)}
															</span>
														</div>
													))
												)}
											</div>
										</div>
										<div className="frow">
											<span className="field-label">Redactions</span>
											<div className="row" style={{ gap: 6 }}>
												{supportPreview.redactions.length === 0 ? (
													<span className="dim">none</span>
												) : (
													supportPreview.redactions.map(
														(redaction, index) => (
															<Tag key={`${redaction}-${index}`}>
																{redaction}
															</Tag>
														),
													)
												)}
											</div>
										</div>
										<div className="frow">
											<span className="field-label">Warnings</span>
											<div className="row" style={{ gap: 6 }}>
												{supportPreview.warnings.length === 0 ? (
													<span className="dim">none</span>
												) : (
													supportPreview.warnings.map(
														(warning, index) => (
															<Tag
																key={`${warning}-${index}`}
																tone="warn"
															>
																{warning}
															</Tag>
														),
													)
												)}
											</div>
										</div>
									</div>
								) : null}

								{shareable ? (
									<>
										<div className="row" style={{ margin: "18px 0 8px" }}>
											<h2 className="gal-sub" style={{ margin: 0 }}>
												Share {current.title}
											</h2>
											<span data-testid="workspace-member-count">
												<Tag tone="mute">{members.length}</Tag>
											</span>
										</div>
										<div className="card">
											<div
												className="dim"
												style={{ fontSize: 12, marginBottom: 10 }}
											>
												{canAdminister
													? "Anyone you add speaks in this room's conversations. They cannot make, rename or delete one."
													: "The room's owner adds and removes guests."}
											</div>
											{members.length <= 1 ? (
												<div
													className="dim"
													style={{ fontSize: 12, marginBottom: 8 }}
												>
													Only you, so far.
												</div>
											) : null}
											{members.length === 0 ? (
												<div className="empty-pane">No members</div>
											) : null}
											{members.map((member) => {
												const removePending = pending.has(
													`remove-member:${member.email}`,
												);
												return (
													<div
														className="engine-row"
														key={member.email}
														data-testid="workspace-member-row"
														data-email={member.email}
													>
														<Dot
															tone={
																member.role === "owner"
																	? "ok"
																	: "idle"
															}
														/>
														<span
															style={{
																fontSize: 13.5,
																overflowWrap: "anywhere",
															}}
														>
															{member.email}
														</span>
														<Tag
															tone={
																member.role === "owner"
																	? "ok"
																	: "mute"
															}
														>
															{member.role}
														</Tag>
														<span className="spacer" />
														{canAdminister &&
														member.role !== "owner" ? (
															<Button
																className="btn-sm"
																disabled={removePending}
																onClick={() =>
																	void removeMember(member.email)
																}
																data-testid="workspace-remove-member"
															>
																Remove
															</Button>
														) : null}
													</div>
												);
											})}
											{canAdminister ? (
												<div className="row" style={{ marginTop: 10 }}>
													<div
														style={{
															display: "flex",
															flexDirection: "column",
															gap: 4,
															maxWidth: 320,
															flex: 1,
														}}
													>
														<div className="row">
															<div
																className="input"
																style={{ flex: 1 }}
															>
																<input
																	data-testid="workspace-invite"
																	aria-label="Invite by email"
																	placeholder="Invite by email"
																	value={inviteDraft}
																	disabled={invitePending}
																	onChange={(event) => {
																		setInviteDraft(
																			event.target.value,
																		);
																		setInviteError(null);
																	}}
																	onKeyDown={(event) => {
																		if (event.key === "Enter") {
																			event.preventDefault();
																			void inviteMember();
																		}
																	}}
																/>
															</div>
															<Button
																className="btn-sm"
																disabled={
																	invitePending ||
																	inviteDraft.trim() === ""
																}
																onClick={() => void inviteMember()}
																data-testid="workspace-invite-submit"
															>
																Add guest
															</Button>
														</div>
														<div
															className="dim"
															style={{ fontSize: 11 }}
														>
															They have to be in People first.
														</div>
														{inviteError !== null ? (
															<div
																role="alert"
																style={{
																	color: "var(--err)",
																	fontSize: 12,
																}}
																data-testid="workspace-invite-error"
															>
																{inviteError}
															</div>
														) : null}
													</div>
												</div>
											) : null}
										</div>
									</>
								) : null}

								<div
									className="row"
									style={{ marginTop: 18, justifyContent: "space-between" }}
								>
									<Button
										className="btn-sm"
										onClick={() => void forgetWorkspace()}
										disabled={personal || !canAdminister || forgetPending}
										data-testid="forget-workspace"
									>
										Forget workspace
									</Button>
									{canAdminister ? (
										<Button
											variant="primary"
											className="btn-sm"
											disabled={
												!titleDirty ||
												titlePending ||
												titleDraft.trim() === ""
											}
											onClick={() => void commitTitle()}
											data-testid="workspace-save"
										>
											Save
										</Button>
									) : null}
								</div>
							</div>
						</>
					)}
				</section>
			</div>
		</WindowFrame>
	);
}

function RealSwitch({
	label,
	checked,
	disabled,
	testId,
	onChange,
}: {
	label: string;
	checked: boolean;
	disabled: boolean;
	testId: string;
	onChange: (value: boolean) => void;
}) {
	return (
		<div
			className="engine-row"
			style={{ cursor: disabled ? "default" : "pointer" }}
			onClick={() => {
				if (!disabled) onChange(!checked);
			}}
		>
			<span style={{ fontSize: 13.5, flex: 1 }}>{label}</span>
			<button
				type="button"
				className={`tgl${checked ? " on" : ""}`}
				aria-pressed={checked}
				aria-label={label}
				data-testid={testId}
				disabled={disabled}
				onClick={(event) => {
					event.stopPropagation();
					if (!disabled) onChange(!checked);
				}}
			>
				<i />
			</button>
		</div>
	);
}

function ReadOnlySwitch({ label, checked }: { label: string; checked: boolean }) {
	return (
		<div className="engine-row">
			<span style={{ fontSize: 13.5, flex: 1 }}>{label}</span>
			<span className="mono dim">{checked ? "on" : "off"}</span>
		</div>
	);
}
