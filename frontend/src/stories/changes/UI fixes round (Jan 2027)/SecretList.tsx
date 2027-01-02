import { useState } from "react";
import type { SecretMeta } from "../../../bridge";
import { Button, Tag } from "../../../components/primitives";
import { restartLabel } from "../../../lib/restartLabel";
import { SecretDialog } from "../../../settings/RealSecretsPane";
import { secretLocationsLabel } from "../../../settings/settingsData";
import type { MockSecretGroupProps } from "../../../uiMocks";
import { mockDate } from "./mockDate";

export function SecretGroup(props: MockSecretGroupProps) {
	const { scope, substitutes, busy, overriddenNames, workspace } = props;
	const [open, setOpen] = useState<string | undefined>(undefined);
	const [confirming, setConfirming] = useState(false);
	// Global secrets are listed only under Global; a workspace value that replaces one stays here.
	const secrets =
		scope === "workspace"
			? props.secrets.filter((item) => item.source !== "global")
			: props.secrets;
	const replaces = (item: SecretMeta): string => {
		if (scope === "workspace") return item.overrides === true ? "replaces global" : "";
		return overriddenNames.has(item.name) ? `replaced in ${workspace}` : "";
	};
	const secret = secrets.find((item) => item.name === open);
	const note = secret === undefined ? "" : replaces(secret);
	const prefix = scope === "global" ? "secret-global" : "secret";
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
						<span className="main mono">
							{item.name}
							{replaces(item) === "" ? null : (
								<>
									{" "}
									<Tag tone="mute">{replaces(item)}</Tag>
								</>
							)}
						</span>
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
							<dt>Scope</dt>
							<dd>{note === "" ? scope : `${scope}, ${note}`}</dd>
							{substitutes ? (
								<>
									<dt>Placeholder</dt>
									<dd className="mono">{secret.placeholder || "—"}</dd>
								</>
							) : (
								<>
									<dt>Give value to commands</dt>
									<dd>{secret.allowEnv ? "yes" : "no"}</dd>
								</>
							)}
							{secret.format ? (
								<>
									<dt>Format hint</dt>
									<dd>{secret.format}</dd>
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
								{scope === "workspace" && secret.overrides === true ? (
									<span className="mock-consequence">
										{workspace} will use the global value.
									</span>
								) : null}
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
										props.onForget(scope, secret.name);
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
								<Button
									variant="primary"
									className="btn-sm"
									onClick={() => {
										close();
										props.onEdit(secret, scope);
									}}
									data-testid="secret-detail-edit"
								>
									Edit
								</Button>
							</div>
						)}
					</div>
				</SecretDialog>
			)}
		</>
	);
}
