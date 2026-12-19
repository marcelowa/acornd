import { useEffect, useMemo, useRef, useState } from "react";
import { desktopBridge } from "../bridge";
import type { UpdateRelease, UpdateStatus } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { Markdown } from "../transcript/markdown";
import { formatBytes } from "../slice8Data";
import { betweenReleases, notesTags, releaseRunsLine } from "../updatesData";

export interface ReleaseScreenProps {
	status: UpdateStatus | undefined;
	tag: string;
	applying: boolean;
	error?: string | null | undefined;
	onOpenTag: (tag: string) => void;
	onClose: () => void;
	onCheck: () => void;
	onRefresh: () => void;
	onApply: (tag: string, cleanVMs: boolean, drain: "wait" | "stop") => void;
	onRestart: () => void;
	onRollback: () => void;
	loadReleases?: ((includePrerelease: boolean) => Promise<UpdateRelease[]>) | undefined;
	loadRelease?: ((tag: string) => Promise<UpdateRelease>) | undefined;
	loadNotes?: ((tags: string[]) => Promise<Record<string, string>>) | undefined;
}

function clock(at: Date): string {
	return at.toTimeString().slice(0, 8);
}

export function ReleaseScreen({
	status,
	tag,
	applying,
	error,
	onOpenTag,
	onClose,
	onCheck,
	onRefresh,
	onApply,
	onRestart,
	onRollback,
	loadReleases = (include) => desktopBridge().updateReleases(include),
	loadRelease = (value) => desktopBridge().updateRelease(value),
	loadNotes = (tags) => desktopBridge().updateNotes(tags),
}: ReleaseScreenProps) {
	const [prereleases, setPrereleases] = useState(false);
	const [releases, setReleases] = useState<UpdateRelease[] | undefined>(undefined);
	const [listError, setListError] = useState<string | undefined>(undefined);
	const [target, setTarget] = useState<UpdateRelease | undefined>(undefined);
	const [targetError, setTargetError] = useState<string | undefined>(undefined);
	const [runningRow, setRunningRow] = useState<UpdateRelease | undefined>(undefined);
	const [notes, setNotes] = useState<Record<string, string>>({});
	const [readingNotes, setReadingNotes] = useState(false);
	const [cleanVMs, setCleanVMs] = useState(false);
	const [dialogOpen, setDialogOpen] = useState(false);
	const [answeredAt, setAnsweredAt] = useState(() => new Date());
	useEffect(() => {
		setAnsweredAt(new Date());
	}, [status?.current, status?.restartRequired, status?.checking, applying]);

	const loaders = useRef({ loadReleases, loadRelease, loadNotes });
	loaders.current = { loadReleases, loadRelease, loadNotes };

	const current = status?.current ?? "";
	const isTag = current !== "" && current !== "dev";
	const newestGa = releases?.find((release) => !release.prerelease)?.tag ?? "";
	const targetTag = tag !== "" ? tag : newestGa !== "" ? newestGa : (status?.latest ?? "");

	useEffect(() => {
		let cancelled = false;
		const load = async (): Promise<void> => {
			try {
				const next = await loaders.current.loadReleases(prereleases);
				if (cancelled) return;
				setReleases(next);
				setListError(undefined);
			} catch (caught) {
				if (!cancelled) {
					setListError(caught instanceof Error ? caught.message : String(caught));
				}
			}
		};
		void load();
		return () => {
			cancelled = true;
		};
	}, [prereleases]);

	useEffect(() => {
		if (targetTag === "") return;
		let cancelled = false;
		void loaders.current.loadRelease(targetTag).then(
			(release) => {
				if (!cancelled) {
					setTarget(release);
					setTargetError(undefined);
				}
			},
			(caught: unknown) => {
				if (!cancelled) {
					setTargetError(caught instanceof Error ? caught.message : String(caught));
				}
			},
		);
		return () => {
			cancelled = true;
		};
	}, [targetTag]);

	useEffect(() => {
		if (!isTag) {
			setRunningRow(undefined);
			return;
		}
		if (releases !== undefined && releases.some((release) => release.tag === current)) {
			setRunningRow(undefined);
			return;
		}
		let cancelled = false;
		void loaders.current.loadRelease(current).then(
			(release) => {
				if (!cancelled) setRunningRow(release);
			},
			() => undefined,
		);
		return () => {
			cancelled = true;
		};
	}, [current, isTag, releases]);

	const between = useMemo(
		() => betweenReleases(releases, targetTag, target?.relation === "newer"),
		[releases, targetTag, target?.relation],
	);
	const betweenNotesTags = useMemo(() => notesTags(between), [between]);
	const notesKey = betweenNotesTags.join(",");
	useEffect(() => {
		if (notesKey === "") return;
		let cancelled = false;
		setReadingNotes(true);
		void loaders.current.loadNotes(notesKey.split(",")).then(
			(loaded) => {
				if (!cancelled) {
					setNotes((existing) => ({ ...existing, ...loaded }));
					setReadingNotes(false);
				}
			},
			() => {
				if (!cancelled) setReadingNotes(false);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [notesKey]);

	const watching = applying || status?.restartRequired === true;
	useEffect(() => {
		if (!watching) return;
		if (current !== "" && current === targetTag) return;
		const timer = window.setInterval(onRefresh, 3000);
		return () => window.clearInterval(timer);
	}, [watching, current, targetTag, onRefresh]);

	const startUpdate = (): void => {
		if (status?.runsActive === true) {
			setDialogOpen(true);
			return;
		}
		onApply(targetTag, cleanVMs, "wait");
	};

	const runs = status?.runs ?? [];
	const runCount = runs.reduce((total, item) => total + item.runs, 0);
	const workspaces = runs.map((item) => item.workspace).join(", ");
	const failed = status?.failed !== undefined && status.failed !== "";
	const ownsCheck =
		listError !== undefined ||
		targetError !== undefined ||
		failed ||
		status?.restartRequired === true;

	return (
		<div className="release-screen" data-testid="release-screen">
			<div className="release-inner">
				<div className="row" style={{ marginBottom: 8 }}>
					<Button className="btn-sm" onClick={onClose} data-testid="release-back">
						‹ Back to the conversation
					</Button>
				</div>
				<div className="release-title">
					<h1>Update</h1>
					<div className="mono dim" style={{ fontSize: 12 }}>
						{isTag ? `acornd ${current}` : "dev build — not a release tag"}
					</div>
				</div>
				{status?.runsActive === true ? (
					<div
						className="mono dim"
						style={{ fontSize: 12, marginTop: 8 }}
						data-testid="release-runs-line"
					>
						{releaseRunsLine(runs)}
					</div>
				) : null}
				{error !== undefined && error !== null && error !== "" ? (
					<div className="gw-strip err" role="alert" data-testid="release-error">
						<span>{error}</span>
					</div>
				) : null}
				<StateLine
					status={status}
					target={target}
					tag={tag}
					applying={applying}
					listError={listError}
					now={answeredAt}
					onCheck={onCheck}
					onRestart={onRestart}
				/>
				{failed ? (
					<div data-testid="release-rolled-back" style={{ marginTop: 12 }}>
						<Tag tone="warn">Rolled back</Tag>
						<div style={{ fontSize: 13, marginTop: 6 }}>{status?.failed}</div>
						<div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
							{current} is running. Check the next release, or roll back by hand.
						</div>
						<div className="row" style={{ gap: 8, marginTop: 8 }}>
							<Button className="btn-sm" onClick={onCheck}>
								Check again
							</Button>
							<Button className="btn-sm" onClick={onRollback}>
								Roll back
							</Button>
						</div>
					</div>
				) : null}
				{targetError !== undefined ? (
					<div data-testid="release-missing" style={{ marginTop: 12 }}>
						<div style={{ fontSize: 14, fontWeight: 600 }}>No such release</div>
						<div style={{ fontSize: 13 }}>{targetError}</div>
						<div className="row" style={{ marginTop: 8 }}>
							<Button className="btn-sm" onClick={onCheck}>
								Check now
							</Button>
						</div>
					</div>
				) : null}
				{target !== undefined && targetError === undefined && !failed ? (
					<div className="card" style={{ marginTop: 14 }} data-testid="release-card">
						<div className="row" style={{ gap: 8 }}>
							<span className="mono" style={{ fontSize: 14, fontWeight: 600 }}>
								{target.tag}
							</span>
							{target.prerelease ? (
								<span className="mono dim" style={{ fontSize: 11 }}>
									pre
								</span>
							) : null}
						</div>
						<div className="mono dim" style={{ fontSize: 11, marginTop: 4 }}>
							{(target.publishedAt ?? "").slice(0, 10)}
							{target.relation === "running" ? " · running" : ""}
							{target.relation === "older" ? " · older than the running build" : ""}
							{target.relation === "unknown" ? " · not a release tag" : ""}
							{" · "}
							{formatBytes(target.downloadSize + target.workerSize)}
						</div>
						<div style={{ marginTop: 12 }} data-testid="release-notes">
							{notes[target.tag] === undefined && readingNotes ? (
								<div className="dim">Reading the release notes…</div>
							) : (notes[target.tag] ?? target.notes) === "" ? (
								<div className="dim">This release shipped no notes.</div>
							) : (
								<Markdown>{notes[target.tag] ?? target.notes}</Markdown>
							)}
						</div>
						{between.length > 0 ? (
							<div style={{ marginTop: 14 }} data-testid="release-between">
								<div
									className="dim"
									style={{ fontSize: 11, fontWeight: 600, marginBottom: 8 }}
								>
									changes in between
								</div>
								{between.map((release) => {
									const note = notes[release.tag];
									return (
										<div key={release.tag} style={{ marginBottom: 10 }}>
											<div className="mono" style={{ fontSize: 13 }}>
												{release.tag}
											</div>
											{note === undefined ? (
												<div className="dim">Reading the notes…</div>
											) : note === "" ? (
												<div className="dim">
													This release shipped no notes.
												</div>
											) : (
												<Markdown>{note}</Markdown>
											)}
										</div>
									);
								})}
							</div>
						) : null}
						{target.relation === "running" ||
						status?.restartRequired === true ? null : (
							<div style={{ marginTop: 16 }}>
								<div className="dim" style={{ fontSize: 11, marginBottom: 6 }}>
									sandbox VMs
								</div>
								<div
									className="seg"
									role="group"
									aria-label="Sandbox VMs"
									style={{ width: 220 }}
								>
									<button
										type="button"
										className={!cleanVMs ? "on" : ""}
										aria-pressed={!cleanVMs}
										onClick={() => setCleanVMs(false)}
										data-testid="release-vms-keep"
									>
										Keep VMs
									</button>
									<button
										type="button"
										className={cleanVMs ? "on" : ""}
										aria-pressed={cleanVMs}
										onClick={() => setCleanVMs(true)}
										data-testid="release-vms-clean"
									>
										Start clean
									</button>
								</div>
								<div className="dim" style={{ fontSize: 11, marginTop: 6 }}>
									Clean wipes the sandbox root only — never files under
									workspaces.
								</div>
								<div style={{ marginTop: 12 }}>
									<Button
										variant="primary"
										className="btn-sm"
										onClick={startUpdate}
										disabled={applying}
										data-testid="release-install"
									>
										{applying ? "Installing…" : "Install"}
									</Button>
								</div>
							</div>
						)}
					</div>
				) : null}
				{ownsCheck ? null : (
					<div style={{ marginTop: 12 }}>
						<Button className="btn-sm" onClick={onCheck} data-testid="release-check">
							{status?.checking === true ? "Checking…" : "Check now"}
						</Button>
					</div>
				)}
				<div style={{ marginTop: 22 }} data-testid="release-picker">
					<div className="row" style={{ marginBottom: 8 }}>
						<span style={{ fontSize: 13, fontWeight: 600 }}>Releases</span>
						<span className="spacer" />
						<button
							type="button"
							className={`hchip${prereleases ? " on" : ""}`}
							aria-label="Pre-release builds"
							aria-pressed={prereleases}
							onClick={() => setPrereleases((value) => !value)}
							data-testid="release-prerelease"
						>
							Pre-release builds
						</button>
					</div>
					{listError !== undefined ? null : (
						<>
							<div
								style={{
									display: "flex",
									flexDirection: "column",
									gap: 2,
								}}
							>
								{isTag && runningRow !== undefined ? (
									<ReleaseRow release={runningRow} onOpen={onOpenTag} />
								) : null}
								{(releases ?? []).map((release) => (
									<ReleaseRow
										key={release.tag}
										release={release}
										current={release.tag === targetTag}
										onOpen={onOpenTag}
									/>
								))}
							</div>
							{isTag && runningRow !== undefined ? (
								<div className="dim" style={{ fontSize: 12, marginTop: 6 }}>
									From the twenty most recent. Older changes are not listed.
								</div>
							) : null}
						</>
					)}
				</div>
			</div>

			{dialogOpen ? (
				<>
					<div className="scrim" onClick={() => setDialogOpen(false)} />
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label="Runs are active"
						data-testid="release-runs-dialog"
					>
						<div className="pdlg-head">Runs are active</div>
						<div className="pdlg-body">
							<div style={{ fontSize: 13 }}>
								{runCount > 0
									? `${runCount} runs are active across ${workspaces}. An update restarts the gateway.`
									: "Runs are active. An update restarts the gateway."}
							</div>
							<div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
								<Button
									className="btn-sm"
									onClick={() => setDialogOpen(false)}
									data-testid="release-runs-cancel"
								>
									Cancel
								</Button>
								<Button
									className="btn-sm"
									onClick={() => {
										setDialogOpen(false);
										onClose();
									}}
									data-testid="release-runs-not-now"
								>
									Not now
								</Button>
								<Button
									variant="primary"
									className="btn-sm"
									disabled={applying}
									onClick={() => {
										setDialogOpen(false);
										onApply(targetTag, cleanVMs, "stop");
									}}
									data-testid="release-install-stop"
								>
									{applying ? "Installing…" : "Stop runs and install"}
								</Button>
							</div>
						</div>
					</div>
				</>
			) : null}
		</div>
	);
}

function ReleaseRow({
	release,
	current,
	onOpen,
}: {
	release: UpdateRelease;
	current?: boolean | undefined;
	onOpen: (tag: string) => void;
}) {
	return (
		<button
			type="button"
			className={`release-row${current === true ? " on" : ""}`}
			onClick={() => onOpen(release.tag)}
			data-testid={`release-row-${release.tag}`}
		>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					alignItems: "flex-start",
					gap: 2,
				}}
			>
				<span className="row" style={{ gap: 6 }}>
					<span className="mono" style={{ fontSize: 13 }}>
						{release.tag}
					</span>
					{release.relation === "running" ? (
						<span className="mono dim" style={{ fontSize: 11 }}>
							running
						</span>
					) : null}
				</span>
				<span className="mono dim" style={{ fontSize: 11 }}>
					{release.publishedAt.slice(0, 10)} ·{" "}
					{formatBytes(release.downloadSize + release.workerSize)} ·{" "}
					{release.prerelease ? "pre-release" : "production"}
				</span>
			</div>
		</button>
	);
}

function StateLine({
	status,
	target,
	tag,
	applying,
	listError,
	now,
	onCheck,
	onRestart,
}: {
	status: UpdateStatus | undefined;
	target: UpdateRelease | undefined;
	tag: string;
	applying: boolean;
	listError: string | undefined;
	now: Date;
	onCheck: () => void;
	onRestart: () => void;
}) {
	if (status === undefined) {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>
					The gateway has not answered yet
				</div>
				<div className="dim" style={{ fontSize: 12 }}>
					The release page reads its state from the gateway. Check again in a moment.
				</div>
				<div style={{ marginTop: 8 }}>
					<Button className="btn-sm" onClick={onCheck}>
						Check now
					</Button>
				</div>
			</div>
		);
	}
	if (applying) {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>
					Installing {target?.tag ?? "the release"}
				</div>
				<div style={{ fontSize: 13 }}>
					Backup, download, verify, then runs stop and the build swaps.
				</div>
				<div className="mono dim" style={{ fontSize: 11 }}>
					the page follows until the new build answers · asked {clock(now)}
				</div>
			</div>
		);
	}
	if (status.restartRequired === true) {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>Restart pending</div>
				<div className="mono dim" style={{ fontSize: 11 }}>
					running {status.current} · the files are swapped, the old process still answers
				</div>
				<div style={{ marginTop: 8 }}>
					<Button
						variant="primary"
						className="btn-sm"
						onClick={onRestart}
						data-testid="release-restart"
					>
						Restart
					</Button>
				</div>
			</div>
		);
	}
	if (listError !== undefined) {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>
					The release source did not answer
				</div>
				<div style={{ fontSize: 13 }}>{listError}</div>
				<div className="mono dim" style={{ fontSize: 11 }}>
					{status.latest === undefined || status.latest === ""
						? `running ${status.current} · no release known yet`
						: `running ${status.current} · last known release ${status.latest}`}
				</div>
				<div style={{ marginTop: 8 }}>
					<Button className="btn-sm" onClick={onCheck}>
						Check now
					</Button>
				</div>
			</div>
		);
	}
	if (status.current === "dev") {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>dev build</div>
				<div className="dim" style={{ fontSize: 12 }}>
					Not a release tag. Releases can still be installed by hand; nothing prompts.
				</div>
			</div>
		);
	}
	if (status.available === true) {
		return (
			<div data-testid="release-state" style={{ marginTop: 12 }}>
				<div style={{ fontSize: 14, fontWeight: 600 }}>
					Newer release: {target?.tag ?? status.latest}
				</div>
				<div className="mono dim" style={{ fontSize: 11 }}>
					running {status.current} · newest production release {status.latest}
					{status.checking === true ? " · checking…" : ""}
				</div>
			</div>
		);
	}
	const upToDate = status.current === status.latest;
	return (
		<div data-testid="release-state" style={{ marginTop: 12 }}>
			<div style={{ fontSize: 14, fontWeight: 600 }}>
				{tag === "" ? "Up to date" : `Version ${tag}`}
			</div>
			<div className="mono dim" style={{ fontSize: 11 }}>
				running {status.current}
				{upToDate
					? " · the newest production release"
					: ` · newest production release ${status.latest}`}
				{status.checking === true ? " · checking…" : ""}
			</div>
		</div>
	);
}

export function ReleasePage({
	tag,
	onOpenTag,
	onClose,
	controller,
}: {
	tag: string;
	onOpenTag: (tag: string) => void;
	onClose: () => void;
	controller: {
		status: UpdateStatus | undefined;
		applying: boolean;
		error: string | null;
		check: () => Promise<void>;
		refresh: () => Promise<void>;
		apply: (options?: {
			tag?: string | undefined;
			cleanVMs?: boolean | undefined;
			drain?: "wait" | "stop" | undefined;
		}) => Promise<void>;
		restart: () => Promise<void>;
		rollback: () => Promise<void>;
	};
}) {
	return (
		<ReleaseScreen
			status={controller.status}
			tag={tag}
			applying={controller.applying}
			error={controller.error}
			onOpenTag={onOpenTag}
			onClose={onClose}
			onCheck={() => void controller.check()}
			onRefresh={() => void controller.refresh()}
			onApply={(targetTag, cleanVMs, drain) =>
				void controller.apply({
					tag: targetTag === "" ? undefined : targetTag,
					cleanVMs,
					drain,
				})
			}
			onRestart={() => void controller.restart()}
			onRollback={() => void controller.rollback()}
		/>
	);
}
