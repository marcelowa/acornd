import { Button } from "../../../components/primitives";
import type { MockPasskeyListProps } from "../../../uiMocks";
import { mockDate } from "./mockDate";

/** One card per passkey, so nothing scrolls sideways on a narrow screen. */
export function PasskeyList(props: MockPasskeyListProps) {
	const { passkeys, busy, renameId } = props;
	return (
		<div className="mock-passkeys" data-testid="mock-passkeys">
			{passkeys.map((passkey) => {
				const name = passkey.name ?? "Passkey";
				const renaming = renameId === passkey.id;
				return (
					<div className="mock-passkey" key={passkey.id}>
						<div className="main">
							{renaming ? (
								<input
									className="gw-input"
									aria-label="Passkey name"
									value={props.renameName}
									onChange={(event) => props.onRenameName(event.target.value)}
									disabled={busy !== null}
									autoFocus
								/>
							) : (
								name
							)}
							<span className="sub mono">{passkey.rp_id || "—"}</span>
							<span className="sub">Created {mockDate(passkey.created)}</span>
						</div>
						<div className="mock-actions">
							{renaming ? (
								<>
									<Button
										className="btn-sm"
										disabled={busy !== null}
										onClick={props.onCancelRename}
									>
										Cancel
									</Button>
									<Button
										variant="primary"
										className="btn-sm"
										disabled={busy !== null}
										onClick={props.onSaveRename}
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
										onClick={() => props.onStartRename(passkey)}
										data-testid={`account-passkey-rename-${passkey.id}`}
									>
										Rename
									</Button>
									<Button
										className="btn-sm"
										disabled={busy !== null}
										aria-label={`Remove ${name}`}
										onClick={() => props.onRemove(passkey)}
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
