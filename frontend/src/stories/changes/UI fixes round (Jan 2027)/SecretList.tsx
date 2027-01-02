import { useState } from "react";
import { Button, Tag } from "../../../components/primitives";
import { restartLabel } from "../../../lib/restartLabel";
import { SecretDialog } from "../../../settings/RealSecretsPane";
import { secretLocationsLabel } from "../../../settings/settingsData";
import type { MockSecretGroupProps } from "../../../uiMocks";
import { mockDate } from "./mockDate";

function SecretGroup({ extras, ...props }: MockSecretGroupProps & { extras: boolean }) {
	const { secrets, scope, substitutes, busy, overriddenNames } = props;
	const [open, setOpen] = useState<string | undefined>(undefined);
	const [confirming, setConfirming] = useState(false);
	const secret = secrets.find((item) => item.name === open);
	const close = (): void => {
		setOpen(undefined);
		setConfirming(false);
	};

	if (secrets.length === 0) {
		return (
			<div className="dim" style={{ fontSize: 13, marginBottom: 10 }}>
				{scope === "workspace" ? "No secrets here yet." : "No global secrets."}
			</div>
		);
	}

	const actionScope = scope === "global" || secret?.source === "global" ? "global" : "workspace";
	const canOverride =
		secret !== undefined &&
		(scope === "workspace" ? secret.source === "global" : !overriddenNames.has(secret.name));
	const prefix = scope === "global" ? "secret-global" : "secret";

	return (
		<>
			<div
				className="mock-list"
				data-testid={scope === "workspace" ? "secrets-cards" : "secrets-global-cards"}
			>
				{secrets.map((item) => (
					<button
						type="button"
						className="mock-row secret"
						key={item.name}
						onClick={() => setOpen(item.name)}
						data-testid={`${prefix}-row-${item.name}`}
					>
						<span className="main mono">{item.name}</span>
						<span className="mock-side">Rotated {mockDate(item.rotatedAt)}</span>
					</button>
				))}
			</div>
			{secret === undefined ? null : (
				<SecretDialog title={secret.name} busy={busy} onClose={close}>
					<div className="pdlg-body">
						<dl className="mock-facts" data-testid="secret-detail">
							<dt>Name</dt>
							<dd className="mono">{secret.name}</dd>
							<dt>Description</dt>
							<dd>{secret.description || "—"}</dd>
							<dt>Rotated</dt>
							<dd>{mockDate(secret.rotatedAt)}</dd>
							<dt>Hosts</dt>
							<dd className="mono">{(secret.hosts ?? []).join(", ") || "—"}</dd>
							<dt>Locations</dt>
							<dd>{secretLocationsLabel(secret, substitutes)}</dd>
							{extras ? (
								<>
									<dt>Scope</dt>
									<dd>{(secret.source ?? secret.scope) || scope}</dd>
									{substitutes ? (
										<>
											<dt>Placeholder</dt>
											<dd className="mono">{secret.placeholder || "—"}</dd>
										</>
									) : null}
									<dt>Sandbox value</dt>
									<dd>{secret.allowEnv ? "may enter" : "keep out"}</dd>
									{secret.format ? (
										<>
											<dt>Format hint</dt>
											<dd>{secret.format}</dd>
										</>
									) : null}
								</>
							) : null}
						</dl>
					</div>
					<div className="pdlg-foot">
						{confirming ? (
							<div className="mock-actions" style={{ alignItems: "center" }}>
								<span style={{ color: "var(--err)", fontSize: 13 }}>
									Forget {secret.name}?
								</span>
								{secret.restartKind === undefined ? null : (
									<Tag tone="warn">{restartLabel(secret.restartKind)}</Tag>
								)}
								<Button className="btn-sm" onClick={() => setConfirming(false)}>
									Keep
								</Button>
								<Button
									className="btn-sm"
									disabled={busy}
									onClick={() => {
										close();
										props.onForget(actionScope, secret.name);
									}}
								>
									Forget
								</Button>
							</div>
						) : (
							<div className="mock-actions">
								<Button
									className="btn-sm"
									onClick={() => setConfirming(true)}
									data-testid="secret-detail-forget"
								>
									Forget
								</Button>
								{canOverride ? (
									<Button
										className="btn-sm"
										onClick={() => {
											close();
											props.onOverride(secret);
										}}
									>
										Override here
									</Button>
								) : null}
								<Button
									variant="primary"
									className="btn-sm"
									onClick={() => {
										close();
										props.onRotate(secret, actionScope);
									}}
								>
									Replace value
								</Button>
							</div>
						)}
					</div>
				</SecretDialog>
			)}
		</>
	);
}

export function SecretGroupAsAsked(props: MockSecretGroupProps) {
	return <SecretGroup {...props} extras={false} />;
}

export function SecretGroupWithExtras(props: MockSecretGroupProps) {
	return <SecretGroup {...props} extras />;
}
