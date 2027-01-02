import type { AccountPasskey } from "../bridge";
import { Button } from "../components/primitives";
import { formatDateTime } from "../lib/format";

/** One card per passkey, so nothing scrolls sideways on a narrow screen. */
export function PasskeyList({
	passkeys,
	busy,
	renameId,
	renameName,
	onRenameName,
	onStartRename,
	onSaveRename,
	onCancelRename,
	onRemove,
}: {
	passkeys: AccountPasskey[];
	busy: string | null;
	renameId: string | null;
	renameName: string;
	onRenameName: (name: string) => void;
	onStartRename: (passkey: AccountPasskey) => void;
	onSaveRename: () => void;
	onCancelRename: () => void;
	onRemove: (passkey: AccountPasskey) => void;
}) {
	return (
		<div className="passkey-list" data-testid="account-passkeys-list">
			{passkeys.map((passkey) => {
				const name = passkey.name ?? "Passkey";
				const renaming = renameId === passkey.id;
				return (
					<div
						className="passkey-card"
						key={passkey.id}
						data-testid={`account-passkey-${passkey.id}`}
					>
						<div className="main">
							{renaming ? (
								<input
									className="gw-input"
									aria-label="Passkey name"
									value={renameName}
									onChange={(event) => onRenameName(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											onSaveRename();
										} else if (event.key === "Escape") {
											event.preventDefault();
											onCancelRename();
										}
									}}
									disabled={busy !== null}
									autoFocus
									data-testid={`account-passkey-rename-input-${passkey.id}`}
								/>
							) : (
								<span data-testid={`account-passkey-name-${passkey.id}`}>
									{name}
								</span>
							)}
							<span className="sub mono">{passkey.rp_id || "—"}</span>
							<span className="sub">Created {formatDateTime(passkey.created)}</span>
						</div>
						<div className="dialog-actions">
							{renaming ? (
								<>
									<Button
										className="btn-sm"
										disabled={busy !== null}
										onClick={onCancelRename}
										data-testid={`account-passkey-rename-cancel-${passkey.id}`}
									>
										Cancel
									</Button>
									<Button
										variant="primary"
										className="btn-sm"
										disabled={busy !== null}
										aria-label={`Save passkey name for ${name}`}
										onClick={onSaveRename}
										data-testid={`account-passkey-rename-save-${passkey.id}`}
									>
										{busy === `rename:${passkey.id}` ? "Saving…" : "Save"}
									</Button>
								</>
							) : (
								<>
									<Button
										className="btn-sm"
										disabled={busy !== null}
										aria-label={`Rename ${name}`}
										onClick={() => onStartRename(passkey)}
										data-testid={`account-passkey-rename-${passkey.id}`}
									>
										Rename
									</Button>
									<Button
										className="btn-sm"
										disabled={busy !== null}
										aria-label={`Remove ${name}`}
										onClick={() => onRemove(passkey)}
										data-testid={`account-passkey-remove-${passkey.id}`}
									>
										{busy === `remove:${passkey.id}` ? "Removing…" : "Remove"}
									</Button>
								</>
							)}
						</div>
					</div>
				);
			})}
		</div>
	);
}
