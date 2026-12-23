import { useCallback, useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { DoorReport, RemotePreview, RemoteStatus, RemoteStep } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { completeHostname, tunnelLine } from "../onboardingData";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadRemote, settingsKeys } from "./loaders";
import { usePaneResource } from "./usePaneResource";

function stepLine(step: RemoteStep): string {
	if (step.name === "manual step") return step.detail ?? "";
	if (step.name === "access cleanup") return "removed old Cloudflare Access resources";
	const verb = step.created ? "created" : step.moved ? "pointed" : "kept";
	return step.detail === undefined || step.detail === ""
		? `${verb} ${step.name}`
		: `${verb} ${step.name} · ${step.detail}`;
}

function mark(done: boolean, current: boolean): string {
	if (done) return "✓";
	return current ? "●" : "○";
}

export function RealRemotePane({ gatewayId }: { gatewayId: string | undefined }) {
	const resource = usePaneResource<RemoteStatus>(settingsKeys.remote(gatewayId), loadRemote);
	const [hostname, setHostname] = useState("");
	const [zone, setZone] = useState("");
	const [token, setToken] = useState("");
	const [preview, setPreview] = useState<RemotePreview | undefined>(undefined);
	const [checkReport, setCheckReport] = useState<DoorReport | undefined>(undefined);
	const [restarting, setRestarting] = useState(false);
	const [restarted, setRestarted] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [previewBusy, setPreviewBusy] = useState(false);
	const [checking, setChecking] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const status = resource.data ?? undefined;

	useEffect(() => {
		if (status === undefined) return;
		setHostname(status.hostname ?? "");
	}, [status]);

	useEffect(() => {
		if (preview === undefined) return;
		const names = preview.zones.map((item) => item.name);
		setZone((current) => {
			if (current !== "" && names.includes(current)) return current;
			return names.length === 1 ? (names[0] ?? "") : "";
		});
	}, [preview]);

	const zones = preview?.zones ?? [];
	const target = completeHostname(hostname, zone);
	const ready = target !== "" && zone !== "" && token.trim() !== "";
	const configured = status?.configured === true;
	const needsOpening = configured && status?.restartRequired === true && !restarted;
	const tunnel = tunnelLine(status?.tunnel, status?.tunnelDetail);

	const act = useCallback(
		async (kind: string, action: (generation: number) => Promise<void>): Promise<void> => {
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
		},
		[busy, resource],
	);

	const previewRemote = (): Promise<void> =>
		act("preview", async (generation) => {
			if (previewBusy) return;
			setPreviewBusy(true);
			try {
				const answer = await desktopBridge().remotePreview(token.trim());
				if (!resource.isCurrent(generation)) return;
				setPreview(answer);
			} finally {
				setPreviewBusy(false);
			}
		});

	const applyRemote = (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (!ready) return Promise.resolve();
		return act("apply", async (generation) => {
			const answer = await desktopBridge().remoteApply(
				hostname.trim(),
				zone.trim(),
				token.trim(),
			);
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
			setHostname(answer.hostname ?? hostname.trim());
			setCheckReport(undefined);
			setRestarted(false);
			setRestarting(false);
		});
	};

	const enableRemote = useCallback(async (): Promise<void> => {
		if (busy !== null) return;
		setBusy("enable");
		setActionError(null);
		try {
			const answer = await desktopBridge().remoteEnable();
			setRestarted(true);
			if (answer.restarting) {
				setRestarting(true);
			} else {
				setRestarting(false);
				const next = await desktopBridge().remoteStatus();
				resource.setData(next);
			}
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			setBusy(null);
		}
	}, [busy, resource]);

	const checkNow = useCallback(async (): Promise<void> => {
		if (checking) return;
		setChecking(true);
		try {
			const report = await desktopBridge().remoteCheck();
			setCheckReport(report);
		} catch (caught) {
			setCheckReport({
				ok: false,
				status: 0,
				detail: errorSentence(caught),
			});
		} finally {
			setChecking(false);
		}
	}, [checking]);

	const done = {
		connect: preview !== undefined,
		address: zone !== "" && target !== "",
		tunnel: configured,
		open: configured && !needsOpening && status?.restartRequired !== true,
	};
	const currentStep = !done.connect
		? "connect"
		: !done.address
			? "address"
			: !done.tunnel
				? "tunnel"
				: !done.open
					? "open"
					: "";
	const busyNow = busy !== null;
	const zoneNames = zones.map((item) => item.name);

	return (
		<>
			<div className="pane-h">
				<div className="h">Remote access</div>
			</div>
			<div className="pane-b">
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="remote-error"
						message={resource.error}
						retryTestId="remote-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="remote-action-error"
						message={actionError}
						dismissTestId="remote-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}
				{resource.loading && status === undefined ? (
					<PaneLoading testId="remote-loading" />
				) : status === undefined ? null : (
					<>
						<div className="dim" style={{ fontSize: 12, marginBottom: 12 }}>
							{configured
								? `A browser reaches this install at ${status.hostname ?? ""} through Cloudflare Tunnel. Everybody signs in with acornd itself.`
								: "Nobody can reach this install from outside yet. A Cloudflare account, a domain, and a token for the tunnel and DNS are what it takes."}
						</div>
						<div className="card" data-testid="remote-status">
							<div className="row" style={{ marginBottom: 12 }}>
								<span style={{ fontSize: 14, fontWeight: 600 }}>Remote access</span>
								<Tag tone={status.configured ? "ok" : "mute"}>
									<span data-testid="remote-configured">
										{status.configured ? "configured" : "not configured"}
									</span>
								</Tag>
								{restarting ? (
									<Tag tone="warn">
										<span data-testid="remote-restarting">Restarting…</span>
									</Tag>
								) : null}
							</div>
							<div className="kv">
								<span className="k">hostname</span>
								<span className="v mono" data-testid="remote-status-hostname">
									{status.hostname !== undefined && status.hostname !== ""
										? status.hostname
										: "—"}
								</span>
							</div>
							<div className="kv">
								<span className="k">zone id</span>
								<span className="v mono" data-testid="remote-status-zone">
									{status.zoneId !== undefined && status.zoneId !== ""
										? status.zoneId
										: "—"}
								</span>
							</div>
							<div className="kv">
								<span className="k">account id</span>
								<span className="v mono" data-testid="remote-status-account">
									{status.accountId !== undefined && status.accountId !== ""
										? status.accountId
										: "—"}
								</span>
							</div>
							<div className="kv">
								<span className="k">updated</span>
								<span className="v mono" data-testid="remote-status-updated">
									{status.updated !== undefined && status.updated !== ""
										? status.updated
										: "—"}
								</span>
							</div>
							<div className="kv">
								<span className="k">tunnel</span>
								<span className="v" data-testid="remote-tunnel">
									{tunnel === "" ? "not running" : tunnel}
								</span>
							</div>
							{status.tunnelDetail !== undefined && status.tunnelDetail !== "" ? (
								<div className="kv">
									<span className="k">tunnel detail</span>
									<span className="v" data-testid="remote-tunnel-detail">
										{status.tunnelDetail}
									</span>
								</div>
							) : null}
							<div className="kv">
								<span className="k">restart</span>
								<span className="v" data-testid="remote-restart">
									{status.restartRequired === true ? (
										<>
											<Tag tone="warn">restart required</Tag>{" "}
											<span>Restart to start the tunnel.</span>
										</>
									) : (
										<Tag tone="mute">no restart needed</Tag>
									)}
								</span>
							</div>
							{status.steps !== undefined && status.steps.length > 0 ? (
								<div style={{ marginTop: 12 }} data-testid="remote-steps">
									{status.steps.map((item, index) => (
										<div
											className="trace-row"
											key={`${item.name}-${index}`}
											data-testid={`remote-step-${index}`}
										>
											<span>{stepLine(item)}</span>
										</div>
									))}
								</div>
							) : null}
						</div>

						<form
							className="card"
							style={{ marginTop: 16 }}
							onSubmit={(event) => void applyRemote(event)}
							noValidate
							data-testid="remote-form"
						>
							<ol
								className="ob-steps"
								style={{ listStyle: "none", padding: 0, margin: 0 }}
							>
								<li className="ob-step">
									<div className="ob-step-h">
										<span>{mark(done.connect, currentStep === "connect")}</span>
										<span>1. Connect your Cloudflare account</span>
									</div>
									<div className="dim" style={{ fontSize: 12 }}>
										The token needs Account · Cloudflare Tunnel · Edit and Zone
										· DNS · Edit for the zone you pick. It is used for the apply
										and never stored.
									</div>
									<input
										id="remote-token-input"
										className="gw-input mono ob-input"
										type="password"
										dir="ltr"
										placeholder="Paste the API token"
										aria-label="API token"
										value={token}
										onChange={(event) => setToken(event.target.value)}
										disabled={busyNow}
										autoComplete="off"
										data-testid="remote-token"
									/>
									<div className="row">
										<Button
											className="btn-sm"
											onClick={() => void previewRemote()}
											disabled={previewBusy || token.trim() === ""}
											data-testid="remote-preview"
										>
											{previewBusy ? "Checking…" : "Check the token"}
										</Button>
									</div>
									{preview !== undefined ? (
										<div
											className="card"
											style={{ background: "var(--rail)" }}
											data-testid="remote-preview-result"
										>
											<div className="kv">
												<span className="k">zones</span>
												<span className="v mono" data-testid="remote-zones">
													{preview.zones.length > 0
														? preview.zones
																.map((item) => item.name)
																.join(", ")
														: "—"}
												</span>
											</div>
										</div>
									) : null}
								</li>

								<li className="ob-step">
									<div className="ob-step-h">
										<span>{mark(done.address, currentStep === "address")}</span>
										<span>2. Choose the address</span>
									</div>
									<div className="frow">
										<label className="field-label" htmlFor="remote-zone-input">
											Zone
										</label>
										<select
											id="remote-zone-input"
											className="gw-input mono"
											value={zone}
											onChange={(event) => setZone(event.target.value)}
											disabled={preview === undefined || busyNow}
											data-testid="remote-zone"
										>
											<option value="">
												{preview === undefined
													? "Check the token first"
													: "Choose the zone"}
											</option>
											{zoneNames.map((name) => (
												<option key={name} value={name}>
													{name}
												</option>
											))}
										</select>
									</div>
									<div className="frow">
										<label
											className="field-label"
											htmlFor="remote-hostname-input"
										>
											Hostname
										</label>
										<input
											id="remote-hostname-input"
											className="gw-input mono"
											dir="ltr"
											value={hostname}
											placeholder={
												zone === "" ? "console" : `console.${zone}`
											}
											onChange={(event) => setHostname(event.target.value)}
											disabled={busyNow || zone === ""}
											autoComplete="off"
											spellCheck={false}
											data-testid="remote-hostname"
										/>
									</div>
									<div className="dim" style={{ fontSize: 12 }}>
										{target === ""
											? "A label such as console is completed with the zone; a whole name has to end with it."
											: `Answers at ${target}`}
									</div>
								</li>

								<li className="ob-step">
									<div className="ob-step-h">
										<span>{mark(done.tunnel, currentStep === "tunnel")}</span>
										<span>3. Make the tunnel</span>
									</div>
									<div className="row">
										<Button
											variant="primary"
											className="btn-sm"
											type="submit"
											disabled={busyNow || !ready}
											data-testid="remote-apply"
										>
											{busy === "apply"
												? "Making it…"
												: configured
													? "Apply again"
													: "Make the tunnel"}
										</Button>
									</div>
								</li>

								<li className="ob-step">
									<div className="ob-step-h">
										<span>{mark(done.open, currentStep === "open")}</span>
										<span>4. Turn it on</span>
									</div>
									{!configured ? (
										<>
											<Button className="btn-sm" disabled>
												Waiting for the tunnel to be made
											</Button>
											<div className="dim" style={{ fontSize: 12 }}>
												The console restarts itself once the tunnel is
												recorded.
											</div>
										</>
									) : needsOpening ? (
										<>
											<div style={{ fontSize: 12 }}>
												The console restarts once to start the tunnel and
												listen on loopback only.
											</div>
											{restarting ? (
												<div className="dim" style={{ fontSize: 12 }}>
													Restarting the console…
												</div>
											) : null}
											<div className="row">
												<Button
													variant="primary"
													className="btn-sm"
													disabled={busyNow || restarting || restarted}
													onClick={() => void enableRemote()}
													data-testid="remote-enable"
												>
													{restarting ? "Restarting…" : "Turn it on"}
												</Button>
											</div>
										</>
									) : (
										<>
											<div style={{ fontSize: 12 }}>
												The console serves the tunnel
												{tunnel === "" ? "." : `, and ${tunnel}.`}
											</div>
											{status.hostname !== undefined &&
											status.hostname !== "" ? (
												<a
													href={`https://${status.hostname}`}
													target="_blank"
													rel="noreferrer"
													onClick={(event) => {
														event.preventDefault();
														void desktopBridge().openUrl(
															`https://${status.hostname}`,
														);
													}}
													data-testid="remote-open-hostname"
												>
													Open {status.hostname}
												</a>
											) : null}
										</>
									)}
								</li>

								<li className="ob-step">
									<div className="ob-step-h">
										<span>{mark(checkReport?.ok === true, false)}</span>
										<span>5. Check it from outside</span>
									</div>
									<div>
										<Button
											className="btn-sm"
											disabled={!configured || checking}
											onClick={() => void checkNow()}
											data-testid="remote-check"
										>
											{checking ? "Checking…" : "Check the tunnel"}
										</Button>
									</div>
									{checkReport === undefined ? (
										<div className="dim" style={{ fontSize: 12 }}>
											Fetches the public hostname the way a browser with
											nobody signed in would, and expects this acornd's own
											sign-in page (200 or 401), not a Cloudflare Access
											redirect.
										</div>
									) : (
										<div data-testid="remote-check-result">
											<div style={{ fontSize: 12 }}>
												{checkReport.ok ? "✅ " : "❌ "}
												{checkReport.detail}
											</div>
											<div className="mono dim" style={{ fontSize: 11 }}>
												status {checkReport.status} ·{" "}
												{checkReport.ok
													? "answers as acornd"
													: "not acornd"}
											</div>
										</div>
									)}
								</li>
							</ol>
						</form>
					</>
				)}
			</div>
		</>
	);
}
