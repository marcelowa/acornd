import { useUiMocks } from "../uiMocks";
import { useEffect, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { UpdateStatus } from "../bridge";
import { Button, Dot, Tag } from "../components/primitives";
import { formatBytes } from "../slice8Data";
import { Markdown } from "../transcript/markdown";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadUpdates, settingsKeys } from "./loaders";
import { updateRunSummary } from "./settingsData";
import { usePaneResource } from "./usePaneResource";

export function RealUpdatesPane({
	gatewayId,
	onCount,
	onOpenReleases,
}: {
	gatewayId: string | undefined;
	onCount: (value: string | undefined) => void;
	onOpenReleases?: (() => void) | undefined;
}) {
	const mocks = useUiMocks();
	const resource = usePaneResource<UpdateStatus>(settingsKeys.updates(gatewayId), loadUpdates);
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [confirmInstall, setConfirmInstall] = useState(false);
	const [confirmRollback, setConfirmRollback] = useState(false);
	const [restarting, setRestarting] = useState(false);
	const status = resource.data;

	useEffect(() => {
		if (status === null) return;
		onCount(status.available === true ? "1" : undefined);
	}, [status, onCount]);

	const act = async (
		kind: string,
		action: (generation: number) => Promise<void>,
	): Promise<void> => {
		if (busy !== null) return;
		setBusy(kind);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			await action(generation);
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	};

	const check = (): Promise<void> =>
		act("check", async (generation) => {
			const answer = await desktopBridge().checkUpdate();
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
		});

	const refresh = (): Promise<void> =>
		act("refresh", async (generation) => {
			const answer = await desktopBridge().updateStatus();
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
		});

	const apply = (drain?: "stop"): Promise<void> =>
		act("apply", async (generation) => {
			const answer = await desktopBridge().applyUpdate(drain === undefined ? {} : { drain });
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
			setRestarting(true);
			setConfirmInstall(false);
		});

	const restart = (): Promise<void> =>
		act("restart", async (generation) => {
			await desktopBridge().restartUpdate();
			if (!resource.isCurrent(generation)) return;
			setRestarting(true);
		});

	const rollback = (): Promise<void> =>
		act("rollback", async (generation) => {
			const answer = await desktopBridge().rollbackUpdate();
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
			setRestarting(false);
			setConfirmRollback(false);
		});

	const setAutoCheck = (value: boolean): Promise<void> =>
		act("settings", async (generation) => {
			const answer = await desktopBridge().setUpdateSettings({ autoCheck: value });
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
		});

	const setChannel = (value: string): Promise<void> =>
		act("settings", async (generation) => {
			const answer = await desktopBridge().setUpdateSettings({ channel: value });
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
		});

	const busyNow = busy !== null;
	const runSummary = status === null ? "" : updateRunSummary(status);
	const backups = status !== null && Array.isArray(status.backups) ? status.backups : undefined;
	const notes = status?.notes ?? "";
	const failed = status?.failed ?? "";

	return (
		<>
			<div className="pane-h">
				<div className="h">Updates</div>
			</div>
			<div className="pane-b">
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="updates-error"
						message={resource.error}
						retryTestId="updates-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="updates-action-error"
						message={actionError}
						dismissTestId="updates-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}
				{resource.loading && status === null ? (
					<PaneLoading testId="updates-loading" />
				) : status === null ? null : (
					<>
						{failed !== "" ? (
							<PaneErrorStrip testId="updates-failed" message={failed} />
						) : null}
						<div className="card" data-testid="update-status">
							<div className="row" style={{ marginBottom: 12 }}>
								<span style={{ fontSize: 14, fontWeight: 600 }}>Updates</span>
								<Tag tone={status.available === true ? "warn" : "ok"}>
									<span data-testid="update-available">
										{status.available === true ? "available" : "up to date"}
									</span>
								</Tag>
								{status.checking === true || busy === "check" ? (
									<Tag tone="warn">checking</Tag>
								) : null}
								{status.restartRequired === true ? (
									<Tag tone="warn">restart required</Tag>
								) : null}
							</div>
							<div className="grid2">
								<div className="card" style={{ background: "var(--rail)" }}>
									<div className="mono dim" style={{ fontSize: 11.5 }}>
										running
									</div>
									<div
										className="mono"
										style={{ fontSize: 15, marginTop: 3 }}
										data-testid="update-current"
									>
										{status.current !== undefined && status.current !== ""
											? status.current
											: "—"}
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
										style={{
											fontSize: 15,
											marginTop: 3,
											color: "var(--accent)",
										}}
										data-testid="update-latest"
									>
										{status.latest !== undefined && status.latest !== ""
											? status.latest
											: "—"}
									</div>
								</div>
							</div>
							<div className="frow" style={{ marginTop: 12 }}>
								<span className="field-label">Channel</span>
								<select
									className="gw-input"
									aria-label="Channel"
									value="releases"
									disabled={busyNow}
									onChange={(event) => void setChannel(event.target.value)}
									data-testid="update-channel"
								>
									<option value="releases">releases</option>
								</select>
							</div>
							<div className="frow">
								<span className="field-label">Auto check</span>
								<div className="row" style={{ gap: 8 }}>
									<button
										type="button"
										className={`tgl${status.autoCheck === true ? " on" : ""}`}
										aria-pressed={status.autoCheck === true}
										aria-label="Auto check"
										disabled={busyNow}
										onClick={() => void setAutoCheck(status.autoCheck !== true)}
										data-testid="update-auto-check"
									>
										<i />
									</button>
									<span className="dim">
										{status.autoCheck === true ? "on" : "off"}
									</span>
								</div>
							</div>
							<div className="frow">
								<span className="field-label">Sizes</span>
								<span className="v mono" data-testid="update-sizes">
									Download {formatBytes(status.downloadSize ?? 0)} · Worker{" "}
									{formatBytes(status.workerSize ?? 0)}
								</span>
							</div>
							{backups !== undefined ? (
								<div className="frow">
									<span className="field-label">Backups</span>
									<span className="v" data-testid="update-backups">
										{backups.length} backup
										{backups.length === 1 ? "" : "s"}
									</span>
								</div>
							) : null}
							{status.restartRequired === true ? (
								<div
									className="gw-strip"
									style={{ marginTop: 8 }}
									data-testid="update-restart-required"
								>
									<Tag tone="warn">restart required</Tag>
									<span>Restart to finish the update.</span>
								</div>
							) : null}
							{status.runsActive === true ? (
								<div
									className="gw-strip"
									style={{ marginTop: 8 }}
									data-testid="update-runs"
								>
									<Dot tone="run" />
									<span>
										{runSummary !== "" ? runSummary : "Runs are active"}
									</span>
								</div>
							) : null}
							<div className="row" style={{ marginTop: 14, flexWrap: "wrap" }}>
								<Button
									variant="primary"
									className="btn-sm"
									disabled={busyNow}
									onClick={() => {
										if (status.runsActive === true) {
											setConfirmInstall(true);
											setConfirmRollback(false);
										} else {
											void apply();
										}
									}}
									data-testid="update-install"
								>
									{busy === "apply" ? "Installing…" : "Install"}
								</Button>
								<Button
									className="btn-sm"
									disabled={busyNow}
									onClick={() => void check()}
									data-testid="update-check"
								>
									{busy === "check" ? "Checking…" : "Check now"}
								</Button>
								<Button
									className="btn-sm"
									disabled={busyNow}
									onClick={() => void restart()}
									data-testid="update-restart"
								>
									{busy === "restart" ? "Restarting…" : "Restart"}
								</Button>
								<Button
									className="btn-sm"
									disabled={busyNow}
									onClick={() => {
										setConfirmRollback(true);
										setConfirmInstall(false);
									}}
									data-testid="update-rollback"
								>
									Rollback
								</Button>
								<Button
									className="btn-sm"
									disabled={busyNow}
									onClick={() => void refresh()}
									data-testid="update-refresh"
								>
									{busy === "refresh" ? "Refreshing…" : "Refresh status"}
								</Button>
							</div>
							{confirmInstall ? (
								<div
									className="gw-strip"
									style={{ marginTop: 10 }}
									data-testid="update-install-confirm"
								>
									<span>
										{runSummary !== "" ? runSummary : "Runs are active"}
									</span>
									<span className="spacer" />
									<Button
										variant="primary"
										className="btn-sm"
										disabled={busyNow}
										onClick={() => void apply("stop")}
										data-testid="update-install-stop"
									>
										Stop runs and install
									</Button>
									<Button
										className="btn-sm"
										disabled={busyNow}
										onClick={() => setConfirmInstall(false)}
										data-testid="update-install-cancel"
									>
										Cancel
									</Button>
								</div>
							) : null}
							{confirmRollback ? (
								<div
									className="gw-strip"
									style={{ marginTop: 10 }}
									data-testid="update-rollback-confirm"
								>
									<span>Roll back to the previous version?</span>
									<span className="spacer" />
									<Button
										className="btn-sm"
										disabled={busyNow}
										onClick={() => void rollback()}
										data-testid="update-rollback-confirm-button"
									>
										Confirm rollback
									</Button>
									<Button
										className="btn-sm"
										disabled={busyNow}
										onClick={() => setConfirmRollback(false)}
										data-testid="update-rollback-cancel"
									>
										Cancel
									</Button>
								</div>
							) : null}
							{restarting ? (
								<div
									className="gw-strip"
									style={{ marginTop: 10 }}
									data-testid="update-restarting"
								>
									<Dot tone="run" />
									<span>Restarting…</span>
								</div>
							) : null}
						</div>
						{notes.trim() !== "" ? (
							<>
								<h2 className="gal-sub">Notes</h2>
								<div className="card" data-testid="update-notes-card">
									<div data-testid="update-notes">
										<Markdown>{notes}</Markdown>
									</div>
								</div>
							</>
						) : null}
						{onOpenReleases !== undefined ? (
							<div className="card" style={{ marginTop: 16 }}>
								<button
									type="button"
									className="sitem"
									style={{ width: "100%" }}
									onClick={onOpenReleases}
									data-testid="open-releases"
								>
									<span
										style={{
											display: "flex",
											flexDirection: "column",
											alignItems: "flex-start",
											gap: 2,
										}}
									>
										<span>Releases</span>
										{mocks.plainReleases ? null : (
											<span className="dim" style={{ fontSize: 11 }}>
												See what changed, and pick a version to install
											</span>
										)}
									</span>
									<span className="spacer" />
									<span aria-hidden="true">›</span>
								</button>
							</div>
						) : null}
					</>
				)}
			</div>
		</>
	);
}
