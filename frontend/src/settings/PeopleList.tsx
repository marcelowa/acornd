import { useState } from "react";
import type { Person } from "../bridge";
import { FormDialog } from "../components/FormDialog";
import { Button, Tag } from "../components/primitives";
import { formatDateTime } from "../lib/format";

/** The people as rows; a row opens everything about one person and what can be done. */
export function PeopleList({
	people,
	busy,
	onLink,
	onEndSessions,
	onModels,
	onRevoke,
	onRestore,
	onCanCreate,
}: {
	people: Person[];
	busy: boolean;
	onLink: (person: Person, kind: "invite" | "reset") => void;
	onEndSessions: (person: Person) => void;
	onModels: (person: Person) => void;
	onRevoke: (person: Person) => void;
	onRestore: (person: Person) => void;
	onCanCreate: (person: Person) => void;
}) {
	const [open, setOpen] = useState<string | undefined>(undefined);
	const person = people.find((item) => item.email === open);
	const admin = person?.role === "admin";
	const models = person?.models ?? [];
	// An active or invited person with no password and no passkey cannot sign in without a link.
	const needsLink =
		person !== undefined &&
		person.state !== "revoked" &&
		person.has_password !== true &&
		(person.passkeys ?? []).length === 0;
	const close = (): void => setOpen(undefined);
	/** Close the detail first, so the next dialog is the only one on screen. */
	const then = (run: (person: Person) => void) => () => {
		if (person === undefined) return;
		close();
		run(person);
	};

	return (
		<>
			<div className="row-list people-list" data-testid="people-cards">
				<div className="list-row head">
					<span>Name</span>
					<span />
					<span>Created</span>
					<span>Last seen</span>
				</div>
				{people.map((item) => (
					<button
						type="button"
						className="list-row"
						key={item.email}
						onClick={() => setOpen(item.email)}
						data-testid={`person-row-${item.email}`}
						data-state={item.state}
					>
						<span className="main">
							{item.name || item.email}
							{item.name ? <span className="sub mono">{item.email}</span> : null}
						</span>
						<span className="side-facts">
							<Tag tone={item.state === "active" ? "ok" : "warn"}>{item.state}</Tag>
							<Tag tone="mute">{item.role}</Tag>
						</span>
						<span className="when">{formatDateTime(item.created)}</span>
						<span className="when">{formatDateTime(item.last_seen)}</span>
					</button>
				))}
			</div>
			{person === undefined ? null : (
				<FormDialog
					title={person.name || person.email}
					testId="person-dialog"
					busy={busy}
					onClose={close}
				>
					<div className="pdlg-body">
						<dl className="detail-facts" data-testid="person-detail">
							<dt>Name</dt>
							<dd>{person.name || "—"}</dd>
							<dt>Email</dt>
							<dd className="mono">{person.email}</dd>
							<dt>Status</dt>
							<dd>
								<Tag tone={person.state === "active" ? "ok" : "warn"}>
									{person.state}
								</Tag>
							</dd>
							<dt>Role</dt>
							<dd>{person.role}</dd>
							<dt>Models</dt>
							<dd>
								{admin ? (
									"all"
								) : (
									<Button
										className="btn-sm"
										aria-label={`Models for ${person.email}`}
										disabled={busy}
										onClick={then(onModels)}
										data-testid={`person-models-${person.email}`}
									>
										{models.length === 0 ? "all" : models.length} ›
									</Button>
								)}
							</dd>
							<dt>Create workspaces</dt>
							<dd>
								<button
									type="button"
									className={`tgl${admin || person.can_create === true ? " on" : ""}`}
									aria-pressed={admin || person.can_create === true}
									aria-label="Create workspaces"
									disabled={busy || admin || person.state === "revoked"}
									onClick={() => onCanCreate(person)}
									data-testid={`person-can-create-${person.email}`}
								>
									<i />
								</button>
							</dd>
							<dt>Last seen</dt>
							<dd>{formatDateTime(person.last_seen)}</dd>
							<dt>Created</dt>
							<dd>{formatDateTime(person.created)}</dd>
						</dl>
						{needsLink ? (
							<div className="dim" data-testid="person-no-credential">
								No credential — create a link
							</div>
						) : null}
						{person.link === undefined ? null : (
							<div className="dim" data-testid="person-link-state">
								{person.link.kind === "reset" ? "Reset" : "Invite"} link open ·
								expires {formatDateTime(person.link.expires)}
							</div>
						)}
					</div>
					<div className="pdlg-foot">
						<div className="dialog-actions">
							{person.state === "revoked" ? (
								<Button
									className="btn-sm"
									aria-label={`Restore ${person.email}`}
									disabled={busy}
									onClick={then(onRestore)}
									data-testid={`person-restore-${person.email}`}
								>
									Restore
								</Button>
							) : (
								<>
									{admin ? null : (
										<Button
											className="btn-sm"
											aria-label={`Revoke ${person.email}`}
											disabled={busy}
											onClick={then(onRevoke)}
											data-testid={`person-revoke-${person.email}`}
										>
											Revoke
										</Button>
									)}
									<Button
										className="btn-sm"
										aria-label={`End sessions for ${person.email}`}
										disabled={busy}
										onClick={then(onEndSessions)}
										data-testid={`person-sessions-${person.email}`}
									>
										End sessions
									</Button>
									{person.state === "invited" ? (
										<Button
											className="btn-sm"
											aria-label={`Create invite link for ${person.email}`}
											disabled={busy}
											onClick={then((target) => onLink(target, "invite"))}
											data-testid={`person-invite-${person.email}`}
										>
											Create invite link
										</Button>
									) : (
										<Button
											className="btn-sm"
											aria-label={`Create reset link for ${person.email}`}
											disabled={busy}
											onClick={then((target) => onLink(target, "reset"))}
											data-testid={`person-reset-${person.email}`}
										>
											Create reset link
										</Button>
									)}
								</>
							)}
						</div>
					</div>
				</FormDialog>
			)}
		</>
	);
}
