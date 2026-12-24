import { useEffect, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SessionDevice, SessionDevicesAnswer } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadDevices, settingsKeys } from "./loaders";
import { usePaneResource } from "./usePaneResource";

type ConfirmTarget = { kind: "device"; device: SessionDevice } | { kind: "all" };

function deviceName(device: SessionDevice): string {
	return device.label !== "" ? device.label : device.client;
}

export function RealDevicesPane({ gatewayId }: { gatewayId: string | undefined }) {
	const resource = usePaneResource<SessionDevicesAnswer>(
		settingsKeys.devices(gatewayId),
		loadDevices,
	);
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
	const data = resource.data;
	const devices = data?.devices ?? [];

	useEffect(() => {
		if (confirm === null) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			if (busy === null) setConfirm(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [confirm, busy]);

	const notifySessionChanged = (): void => {
		window.dispatchEvent(new Event("acornd:session-changed"));
	};

	const revoke = async (device: SessionDevice): Promise<void> => {
		if (busy !== null) return;
		setBusy(`device:${device.id}`);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			const answer = await desktopBridge().revokeSession(device.id);
			if (!resource.isCurrent(generation)) return;
			resource.setData(answer);
			setConfirm(null);
			if (device.current || !answer.devices.some((item) => item.current)) {
				notifySessionChanged();
			}
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	};

	const signOutAll = async (): Promise<void> => {
		if (busy !== null) return;
		setBusy("all");
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			await desktopBridge().signOutAll();
			if (!resource.isCurrent(generation)) return;
			resource.setData({ devices: [] });
			setConfirm(null);
			notifySessionChanged();
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	};

	const confirmNow = (): void => {
		if (confirm === null) return;
		if (confirm.kind === "all") void signOutAll();
		else void revoke(confirm.device);
	};

	return (
		<>
			<div className="pane-h">
				<div className="h">Devices</div>
			</div>
			<div className="pane-b">
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="devices-error"
						message={resource.error}
						retryTestId="devices-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="devices-action-error"
						message={actionError}
						dismissTestId="devices-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}
				{resource.loading && data === null ? (
					<PaneLoading testId="devices-loading" />
				) : data === null ? null : (
					<>
						<div className="dim devices-intro">
							Devices signed in to your account. Each one keeps its own session.
						</div>
						<div className="row devices-toolbar">
							<span className="dim">
								{devices.length === 0
									? "No devices"
									: `${devices.length} device${devices.length === 1 ? "" : "s"}`}
							</span>
							<span className="spacer" />
							<Button
								className="btn-sm"
								disabled={busy !== null || devices.length === 0}
								onClick={() => {
									setActionError(null);
									setConfirm({ kind: "all" });
								}}
								data-testid="devices-sign-out-all"
							>
								Sign out all
							</Button>
						</div>
						{devices.length === 0 ? (
							<div className="card" data-testid="devices-empty">
								No devices are signed in.
							</div>
						) : (
							<div className="card table-card" style={{ padding: 0 }}>
								<table className="mtbl" data-testid="devices-table">
									<thead>
										<tr>
											<th>Device</th>
											<th>Last seen</th>
											<th>Expires</th>
											<th />
										</tr>
									</thead>
									<tbody>
										{devices.map((device) => (
											<tr
												key={device.id}
												data-testid={`device-row-${device.id}`}
												data-current={device.current ? "true" : "false"}
											>
												<td>
													<div className="device-name">
														<span>{deviceName(device)}</span>
														{device.current ? (
															<Tag tone="ok">current</Tag>
														) : null}
													</div>
													<div
														className="mono dim device-client"
														data-testid={`device-client-${device.id}`}
													>
														{device.client}
													</div>
												</td>
												<td className="mono">{device.last_seen || "—"}</td>
												<td className="mono">{device.expires_at || "—"}</td>
												<td>
													<div
														className="row"
														style={{ justifyContent: "flex-end" }}
													>
														<Button
															className="btn-sm"
															disabled={busy !== null}
															onClick={() => {
																setActionError(null);
																setConfirm({
																	kind: "device",
																	device,
																});
															}}
															data-testid={`device-sign-out-${device.id}`}
														>
															Sign out this device
														</Button>
													</div>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</>
				)}
			</div>
			{confirm !== null ? (
				<>
					<div
						className="scrim pdlg-scrim"
						onClick={() => {
							if (busy === null) setConfirm(null);
						}}
					/>
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label={
							confirm.kind === "all" ? "Sign out all devices" : "Sign out this device"
						}
						data-testid="device-confirm-dialog"
					>
						<div className="pdlg-head">
							<span>
								{confirm.kind === "all"
									? "Sign out all devices"
									: "Sign out this device"}
							</span>
						</div>
						<div className="pdlg-body">
							<div>
								{confirm.kind === "all"
									? "Sign out every device signed in to your account? This browser will be signed out too."
									: `Sign out ${deviceName(confirm.device)}?`}
							</div>
							{actionError !== null ? (
								<div
									className="ob-err"
									role="alert"
									data-testid="device-confirm-error"
								>
									{actionError}
								</div>
							) : null}
						</div>
						<div className="pdlg-foot">
							<Button
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => setConfirm(null)}
								data-testid="device-confirm-cancel"
							>
								Cancel
							</Button>
							<Button
								variant="primary"
								className="btn-sm"
								disabled={busy !== null}
								onClick={confirmNow}
								data-testid="device-confirm-submit"
							>
								{busy !== null ? "Signing out…" : "Sign out"}
							</Button>
						</div>
					</div>
				</>
			) : null}
		</>
	);
}
