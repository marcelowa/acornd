import { useState } from "react";
import type { SecretMeta } from "../bridge";
import { FormDialog } from "../components/FormDialog";
import { Button, Tag } from "../components/primitives";
import { formatDateTime } from "../lib/format";
import { restartLabel } from "../lib/restartLabel";
import { secretLocationsLabel } from "./settingsData";

/** One scope's secrets as rows; a row opens the details with Edit and Forget. */
export function SecretList({
	secrets,
	scope,
	busy,
	workspace,
	replacedHere,
	canForget,
	canEdit,
	onEdit,
	onForget,
}: {
	secrets: SecretMeta[];
	scope: "workspace" | "global";
	busy: boolean;
	workspace: string;
	/** Names of the global secrets this workspace has its own value for. */
	replacedHere: Set<string>;
	canForget: boolean;
	canEdit: (secret: SecretMeta) => boolean;
	onEdit: (secret: SecretMeta) => void;
	onForget: (name: string) => void;
}) {
	const [open, setOpen] = useState<string | undefined>(undefined);
	const [confirming, setConfirming] = useState(false);
	const noteFor = (item: SecretMeta): string => {
		if (scope === "workspace") return item.overrides === true ? "replaces global" : "";
		return replacedHere.has(item.name) ? `replaced in ${workspace}` : "";
	};
	const secret = secrets.find((item) => item.name === open);
	const note = secret === undefined ? "" : noteFor(secret);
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
				className="row-list"
				data-testid={scope === "workspace" ? "secrets-cards" : "secrets-global-cards"}
			>
				{secrets.map((item) => (
					<button
						type="button"
						className="list-row secret-row"
						key={item.name}
						onClick={() => setOpen(item.name)}
						data-testid={`${prefix}-row-${item.name}`}
					>
						<span className="main mono">
							{item.name}
							{noteFor(item) === "" ? null : (
								<>
									{" "}
									<Tag tone="mute">{noteFor(item)}</Tag>
								</>
							)}
						</span>
						<span className="side-facts">Rotated {formatDateTime(item.rotatedAt)}</span>
					</button>
				))}
			</div>
			{secret === undefined ? null : (
				<FormDialog title={secret.name} testId="secret-dialog" busy={busy} onClose={close}>
					<div className="pdlg-body">
						<dl className="detail-facts" data-testid="secret-detail">
							<dt>Name</dt>
							<dd className="mono">{secret.name}</dd>
							<dt>Description</dt>
							<dd>{secret.description || "—"}</dd>
							<dt>Rotated</dt>
							<dd>{formatDateTime(secret.rotatedAt)}</dd>
							<dt>Hosts</dt>
							<dd className="mono">{(secret.hosts ?? []).join(", ") || "—"}</dd>
							<dt>Locations</dt>
							<dd>{secretLocationsLabel(secret)}</dd>
							<dt>Scope</dt>
							<dd>{note === "" ? scope : `${scope}, ${note}`}</dd>
							<dt>Placeholder</dt>
							<dd className="mono">{secret.placeholder || "—"}</dd>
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
							<div className="dialog-actions" style={{ alignItems: "center" }}>
								<span style={{ color: "var(--err)", fontSize: 13 }}>
									Forget {secret.name}?
								</span>
								{scope === "workspace" && secret.overrides === true ? (
									<span className="consequence">
										{workspace} will use the global value.
									</span>
								) : null}
								{secret.restartKind === undefined ? null : (
									<Tag tone="warn">{restartLabel(secret.restartKind)}</Tag>
								)}
								<Button
									className="btn-sm"
									onClick={() => setConfirming(false)}
									data-testid={`${prefix}-delete-cancel-${secret.name}`}
								>
									Keep
								</Button>
								<Button
									className="btn-sm"
									disabled={busy}
									onClick={() => {
										close();
										onForget(secret.name);
									}}
									data-testid={`${prefix}-delete-confirm-${secret.name}`}
								>
									Forget
								</Button>
							</div>
						) : (
							<div className="dialog-actions">
								{canForget ? (
									<Button
										className="btn-sm"
										disabled={busy}
										onClick={() => setConfirming(true)}
										data-testid="secret-detail-forget"
									>
										Forget
									</Button>
								) : null}
								{canEdit(secret) ? (
									<Button
										variant="primary"
										className="btn-sm"
										disabled={busy}
										onClick={() => {
											close();
											onEdit(secret);
										}}
										data-testid="secret-detail-edit"
									>
										Edit
									</Button>
								) : null}
							</div>
						)}
					</div>
				</FormDialog>
			)}
		</>
	);
}
