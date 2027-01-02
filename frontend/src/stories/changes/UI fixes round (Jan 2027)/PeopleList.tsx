import { useState } from "react";
import type { Person } from "../../../bridge";
import { Button, Tag } from "../../../components/primitives";
import { SecretDialog as Dialog } from "../../../settings/RealSecretsPane";
import type { MockPeopleListProps } from "../../../uiMocks";
import { mockDate } from "./mockDate";

function Toggle({
	on,
	label,
	disabled,
	onClick,
}: {
	on: boolean;
	label: string;
	disabled: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			className={`tgl${on ? " on" : ""}`}
			aria-pressed={on}
			aria-label={label}
			disabled={disabled}
			onClick={onClick}
		>
			<i />
		</button>
	);
}

export function PeopleList(props: MockPeopleListProps) {
	const { people, busy } = props;
	const [open, setOpen] = useState<string | undefined>(undefined);
	const person = people.find((item) => item.email === open);
	const admin = person?.role === "admin";
	const models = person?.models ?? [];
	const close = (): void => setOpen(undefined);
	/** Close the detail first, so the next dialog is the only one on screen. */
	const then = (run: (person: Person) => void) => () => {
		if (person === undefined) return;
		close();
		run(person);
	};

	return (
		<>
			<div className="mock-list mock-people" data-testid="people-cards">
				<div className="mock-row head">
					<span>Name</span>
					<span />
					<span>Created</span>
					<span>Last seen</span>
				</div>
				{people.map((item) => (
					<button
						type="button"
						className="mock-row"
						key={item.email}
						onClick={() => setOpen(item.email)}
						data-testid={`person-row-${item.email}`}
					>
						<span className="main">
							{item.name || item.email}
							{item.name ? <span className="sub mono">{item.email}</span> : null}
						</span>
						<span className="mock-side">
							<Tag tone={item.state === "active" ? "ok" : "warn"}>{item.state}</Tag>
							<Tag tone="mute">{item.role}</Tag>
						</span>
						<span className="mock-date">{mockDate(item.created)}</span>
						<span className="mock-date">{mockDate(item.last_seen)}</span>
					</button>
				))}
			</div>
			{person === undefined ? null : (
				<Dialog title={person.name || person.email} busy={busy} onClose={close}>
					<div className="pdlg-body">
						<dl className="mock-facts" data-testid="person-detail">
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
										onClick={then(props.onModels)}
										data-testid="person-detail-models"
									>
										{models.length === 0 ? "all" : models.length} ›
									</Button>
								)}
							</dd>
							<dt>Create workspaces</dt>
							<dd>
								<Toggle
									on={admin || person.can_create === true}
									label="Create workspaces"
									disabled={busy || admin || person.state === "revoked"}
									onClick={() => props.onCanCreate(person)}
								/>
							</dd>
							<dt>Last seen</dt>
							<dd>{mockDate(person.last_seen)}</dd>
							<dt>Created</dt>
							<dd>{mockDate(person.created)}</dd>
						</dl>
					</div>
					<div className="pdlg-foot">
						<div className="mock-actions">
							{person.state === "revoked" ? (
								<Button className="btn-sm" onClick={then(props.onRestore)}>
									Restore
								</Button>
							) : (
								<>
									{admin ? null : (
										<Button className="btn-sm" onClick={then(props.onRevoke)}>
											Revoke
										</Button>
									)}
									<Button className="btn-sm" onClick={then(props.onEndSessions)}>
										End sessions
									</Button>
									<Button
										className="btn-sm"
										onClick={then((target) =>
											props.onLink(
												target,
												target.state === "invited" ? "invite" : "reset",
											),
										)}
									>
										{person.state === "invited"
											? "Create invite link"
											: "Create reset link"}
									</Button>
								</>
							)}
						</div>
					</div>
				</Dialog>
			)}
		</>
	);
}
