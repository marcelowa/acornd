import { useUiMocks } from "../uiMocks";
import { useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { PeopleAnswer, Person, PersonLinkAnswer } from "../bridge";
import { CopyButton } from "../components/CopyButton";
import { Button, Tag } from "../components/primitives";
import {
	personCredentialLine,
	personLinkLine,
	personMayRun,
	personSummaryLine,
} from "./settingsData";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadPeople, settingsKeys, type PeopleBook } from "./loaders";
import { SettingsCard, SettingsCards } from "./SettingsCard";
import { usePaneResource } from "./usePaneResource";

interface LinkNotice {
	kind: "invite" | "reset";
	email: string;
	url: string;
	code: string;
	expires: string;
}

export function RealPeoplePane({
	gatewayId,
	workspace,
	onCount,
}: {
	gatewayId: string | undefined;
	workspace: string;
	onCount: (value: string | undefined) => void;
}) {
	const mocks = useUiMocks();
	const resource = usePaneResource<PeopleBook>(settingsKeys.people(gatewayId, workspace), () =>
		loadPeople(workspace),
	);
	const [addOpen, setAddOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [canCreate, setCanCreate] = useState(true);
	const [editingEmail, setEditingEmail] = useState<string | null>(null);
	const [chosen, setChosen] = useState<Set<string>>(() => new Set());
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [linkNotice, setLinkNotice] = useState<LinkNotice | null>(null);
	const [confirmEnd, setConfirmEnd] = useState<Person | null>(null);
	const data = resource.data;
	const people = data?.people.people ?? [];
	const catalog = data?.catalog ?? [];

	useEffect(() => {
		if (data === null) return;
		onCount(String(people.length));
	}, [data, people.length, onCount]);

	useEffect(() => {
		if (linkNotice === null && confirmEnd === null) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			if (busy !== null) return;
			if (confirmEnd !== null) setConfirmEnd(null);
			else setLinkNotice(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [linkNotice, confirmEnd, busy]);

	async function mutate<T extends PeopleAnswer>(
		key: string,
		command: () => Promise<T>,
		after?: (answer: T) => void,
	): Promise<void> {
		if (busy !== null) return;
		setBusy(key);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			const answer = await command();
			if (!resource.isCurrent(generation)) return;
			// Keep only the metadata book in the shared cache; one-time link answers never stay there.
			resource.setData({ people: { people: answer.people }, catalog });
			after?.(answer);
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	}

	const showLink = (kind: "invite" | "reset", email: string, answer: PersonLinkAnswer): void => {
		setConfirmEnd(null);
		setLinkNotice({
			kind,
			email,
			url: answer.url,
			code: answer.code,
			expires: answer.expires,
		});
	};

	const submitAdd = (event: FormEvent): void => {
		event.preventDefault();
		if (busy !== null) return;
		const address = email.trim();
		if (address === "") return;
		const displayName = name.trim();
		const create = canCreate;
		void mutate(
			"add",
			() =>
				desktopBridge().addPerson({
					email: address,
					name: displayName,
					can_create: create,
				}),
			(answer) => {
				showLink("invite", address, answer);
				setAddOpen(false);
				setEmail("");
				setName("");
				setCanCreate(true);
			},
		);
	};

	const createLink = (person: Person, kind: "invite" | "reset"): void => {
		if (busy !== null) return;
		void mutate(
			`${kind}:${person.email}`,
			() =>
				kind === "invite"
					? desktopBridge().createInviteLink(person.email)
					: desktopBridge().createResetLink(person.email),
			(answer) => showLink(kind, person.email, answer),
		);
	};

	const endSessions = (person: Person): void => {
		if (busy !== null) return;
		void mutate(
			`sessions:${person.email}`,
			() => desktopBridge().revokePersonSessions(person.email),
			() => setConfirmEnd(null),
		);
	};

	const openModels = (person: Person): void => {
		const every = catalog.flatMap((provider) =>
			provider.models.map((model) => `${provider.id}/${model.id}`),
		);
		const narrowed = (person.models ?? []).length > 0;
		setChosen(new Set(narrowed ? (person.models ?? []) : every));
		setEditingEmail(person.email);
		setActionError(null);
	};

	const editing =
		editingEmail === null ? undefined : people.find((p) => p.email === editingEmail);
	const every = catalog.flatMap((provider) =>
		provider.models.map((model) => `${provider.id}/${model.id}`),
	);
	const selectedList = every.filter((value) => chosen.has(value));
	const savingModels = selectedList.length === every.length ? [] : selectedList;

	const toggleModel = (value: string): void => {
		setChosen((current) => {
			const next = new Set(current);
			if (next.has(value)) next.delete(value);
			else next.add(value);
			return next;
		});
	};

	const saveModels = (person: Person): void => {
		if (busy !== null) return;
		void mutate(
			`models:${person.email}`,
			() => desktopBridge().setPersonModels(person.email, savingModels),
			() => setEditingEmail(null),
		);
	};

	return (
		<>
			<div className="pane-h">
				<div className="h">People</div>
				<Button
					variant="primary"
					className="btn-sm"
					onClick={() => {
						setAddOpen((open) => !open);
						setActionError(null);
					}}
					disabled={busy !== null}
					data-testid="person-add"
				>
					Add person
				</Button>
			</div>
			<div className="pane-b">
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="people-error"
						message={resource.error}
						retryTestId="people-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="people-action-error"
						message={actionError}
						dismissTestId="people-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}
				{addOpen ? (
					<form
						className={`card${mocks.plainPeople ? " mock-add-person" : ""}`}
						style={{ marginBottom: 16 }}
						onSubmit={submitAdd}
						noValidate
						data-testid="person-form"
					>
						<h3 className="card-h">Add person</h3>
						<div className="frow">
							<label className="field-label" htmlFor="person-email-input">
								Email
							</label>
							<input
								id="person-email-input"
								className="gw-input mono"
								dir="ltr"
								type="email"
								placeholder="ana@example.com"
								value={email}
								onChange={(event) => setEmail(event.target.value)}
								disabled={busy !== null}
								autoComplete="off"
								data-testid="person-email"
							/>
						</div>
						<div className="frow">
							<label className="field-label" htmlFor="person-name-input">
								Name
							</label>
							<input
								id="person-name-input"
								className="gw-input"
								placeholder="Ana (optional)"
								value={name}
								onChange={(event) => setName(event.target.value)}
								disabled={busy !== null}
								data-testid="person-name"
							/>
						</div>
						<div className="frow">
							<span className="field-label">
								{mocks.plainPeople ? "Create workspaces" : "Can create"}
							</span>
							{mocks.plainPeople ? (
								<button
									type="button"
									className={`tgl${canCreate ? " on" : ""}`}
									aria-pressed={canCreate}
									aria-label="Create workspaces"
									onClick={() => setCanCreate((current) => !current)}
									disabled={busy !== null}
								>
									<i />
								</button>
							) : (
								<label className="row" style={{ gap: 6 }}>
									<input
										type="checkbox"
										checked={canCreate}
										aria-label="Can create"
										onChange={(event) => setCanCreate(event.target.checked)}
										disabled={busy !== null}
										data-testid="person-new-can-create"
									/>
									<span className="dim">can make rooms</span>
								</label>
							)}
						</div>
						{mocks.plainPeople ? null : (
							<div className="dim" style={{ fontSize: 12, marginTop: 8 }}>
								They get an invite link to sign in and choose a password. A guest is
								invited from the room, not from here.
							</div>
						)}
						<div className="row" style={{ marginTop: 12 }}>
							<Button
								variant="primary"
								className="btn-sm"
								type="submit"
								disabled={busy !== null || email.trim() === ""}
								data-testid="person-save"
							>
								{busy === "add" ? "Saving…" : "Add person"}
							</Button>
							<Button
								className="btn-sm"
								onClick={() => {
									setAddOpen(false);
									setEmail("");
									setName("");
									setCanCreate(true);
								}}
								disabled={busy !== null}
								data-testid="person-cancel"
							>
								Cancel
							</Button>
						</div>
					</form>
				) : null}
				{resource.loading && data === null ? (
					<PaneLoading testId="people-loading" />
				) : data === null ? null : people.length === 0 ? (
					<div className="card" data-testid="people-empty">
						<div style={{ fontSize: 13, marginBottom: 8 }}>
							This install has no admin yet. Claim it from the machine that runs it,
							and then everybody else can be named here:
						</div>
						<code className="mono">acornd people claim you@example.com</code>
					</div>
				) : mocks.PeopleList !== undefined ? (
					<mocks.PeopleList
						people={people}
						busy={busy !== null}
						onLink={createLink}
						onEndSessions={(person) => setConfirmEnd(person)}
						onModels={openModels}
						onRevoke={(person) =>
							void mutate(`state:${person.email}`, () =>
								desktopBridge().revokePerson(person.email),
							)
						}
						onRestore={(person) =>
							void mutate(`state:${person.email}`, () =>
								desktopBridge().restorePerson(person.email),
							)
						}
						onCanCreate={(person) =>
							void mutate(`canCreate:${person.email}`, () =>
								desktopBridge().setPersonCanCreate(
									person.email,
									person.can_create !== true,
								),
							)
						}
					/>
				) : (
					<SettingsCards testId="people-cards">
						{people.map((person) => {
							const revoked = person.state === "revoked";
							const admin = person.role === "admin";
							const credentialLine = personCredentialLine(person);
							const named = (person.name ?? "") !== "";
							return (
								<SettingsCard
									key={person.email}
									data-testid={`person-row-${person.email}`}
									data-state={person.state}
									title={named ? person.name : person.email}
									tags={
										<>
											<Tag tone={admin ? "ok" : "mute"}>{person.role}</Tag>
											<Tag tone={person.state === "active" ? "ok" : "warn"}>
												{person.state}
											</Tag>
										</>
									}
									facts={[
										["Models", personMayRun(person)],
										[
											"Can create",
											admin || revoked ? (
												"—"
											) : (
												<div className="row" style={{ gap: 8 }}>
													<button
														type="button"
														className={`tgl${person.can_create === true ? " on" : ""}`}
														aria-pressed={person.can_create === true}
														aria-label={`Can create ${person.email}`}
														disabled={busy !== null}
														onClick={() =>
															void mutate(
																`canCreate:${person.email}`,
																() =>
																	desktopBridge().setPersonCanCreate(
																		person.email,
																		person.can_create !== true,
																	),
															)
														}
														data-testid={`person-can-create-${person.email}`}
													>
														<i />
													</button>
													<span className="dim">
														{person.can_create === true
															? "can make rooms"
															: "no"}
													</span>
												</div>
											),
										],
									]}
									actions={
										revoked ? (
											<Button
												className="btn-sm"
												aria-label={`Restore ${person.email}`}
												disabled={busy !== null}
												onClick={() =>
													void mutate(`state:${person.email}`, () =>
														desktopBridge().restorePerson(person.email),
													)
												}
												data-testid={`person-restore-${person.email}`}
											>
												Restore
											</Button>
										) : (
											<>
												{person.state === "invited" ? (
													<Button
														className="btn-sm"
														aria-label={`Create invite link for ${person.email}`}
														disabled={busy !== null}
														onClick={() => createLink(person, "invite")}
														data-testid={`person-invite-${person.email}`}
													>
														Create invite link
													</Button>
												) : null}
												{person.state === "active" ? (
													<Button
														className="btn-sm"
														aria-label={`Create reset link for ${person.email}`}
														disabled={busy !== null}
														onClick={() => createLink(person, "reset")}
														data-testid={`person-reset-${person.email}`}
													>
														Create reset link
													</Button>
												) : null}
												<Button
													className="btn-sm"
													aria-label={`End sessions for ${person.email}`}
													disabled={busy !== null}
													onClick={() => {
														setActionError(null);
														setLinkNotice(null);
														setConfirmEnd(person);
													}}
													data-testid={`person-sessions-${person.email}`}
												>
													End sessions
												</Button>
												{admin ? null : (
													<>
														<Button
															className="btn-sm"
															aria-label={`Models for ${person.email}`}
															disabled={busy !== null}
															onClick={() => openModels(person)}
															data-testid={`person-models-${person.email}`}
														>
															Models…
														</Button>
														<Button
															className="btn-sm"
															aria-label={`Revoke ${person.email}`}
															disabled={busy !== null}
															onClick={() =>
																void mutate(
																	`state:${person.email}`,
																	() =>
																		desktopBridge().revokePerson(
																			person.email,
																		),
																)
															}
															data-testid={`person-revoke-${person.email}`}
														>
															Revoke
														</Button>
													</>
												)}
											</>
										)
									}
								>
									{named ? (
										<div className="set-card-note mono">{person.email}</div>
									) : null}
									<div className="set-card-note">{personSummaryLine(person)}</div>
									{credentialLine !== "" ? (
										<div
											className="set-card-note"
											data-testid={`person-credential-${person.email}`}
										>
											{credentialLine}
										</div>
									) : null}
									{person.link !== undefined ? (
										<div
											className="set-card-note"
											data-testid={`person-link-state-${person.email}`}
										>
											{personLinkLine(person.link)}
										</div>
									) : null}
								</SettingsCard>
							);
						})}
					</SettingsCards>
				)}
			</div>
			{editing !== undefined ? (
				<>
					<div className="scrim pdlg-scrim" onClick={() => setEditingEmail(null)} />
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label={`${editing.name ?? editing.email}: ${mocks.plainPeople ? "allowed models" : "models they may choose"}`}
						data-testid="person-models-dialog"
					>
						<div className="pdlg-head">
							<span>
								{editing.name ?? editing.email}:{" "}
								{mocks.plainPeople ? "allowed models" : "models they may choose"}
							</span>
							<button
								type="button"
								className="hact"
								onClick={() => setEditingEmail(null)}
								aria-label="Close"
								style={{ marginLeft: "auto" }}
							>
								×
							</button>
						</div>
						<div className="pdlg-body">
							<div className="dim" style={{ fontSize: 12 }}>
								{selectedList.length} of {every.length} models allowed.
								{mocks.plainPeople
									? null
									: " Everything allowed is the same as no limit at all."}
							</div>
							<div
								style={{
									display: "flex",
									flexDirection: "column",
									gap: 10,
									maxHeight: 320,
									overflowY: "auto",
								}}
							>
								{catalog.length === 0 ? (
									<div className="dim" style={{ fontSize: 12 }}>
										This install has no models to choose from yet.
									</div>
								) : null}
								{catalog.map((provider) => (
									<div
										key={provider.id}
										style={{
											display: "flex",
											flexDirection: "column",
											gap: 4,
										}}
									>
										<div
											className="dim"
											style={{ fontSize: 11, fontWeight: 600 }}
										>
											{provider.name}
										</div>
										{provider.models.map((model) => {
											const value = `${provider.id}/${model.id}`;
											return mocks.plainPeople ? (
												<div key={value} className="mock-model">
													<span style={{ fontSize: 12 }}>
														{model.name}
													</span>
													<span
														className="dim mono"
														style={{ fontSize: 11 }}
													>
														{model.id}
													</span>
													<button
														type="button"
														role="switch"
														className={`tgl${chosen.has(value) ? " on" : ""}`}
														aria-checked={chosen.has(value)}
														aria-label={model.name}
														onClick={() => toggleModel(value)}
														data-testid={`person-model-${value}`}
													>
														<i />
													</button>
												</div>
											) : (
												<label
													key={value}
													className="row"
													style={{ gap: 8 }}
												>
													<input
														type="checkbox"
														checked={chosen.has(value)}
														onChange={() => toggleModel(value)}
														data-testid={`person-model-${value}`}
													/>
													<span style={{ fontSize: 12 }}>
														{model.name}
													</span>
													<span
														className="dim mono"
														style={{ fontSize: 11 }}
													>
														{model.id}
													</span>
												</label>
											);
										})}
									</div>
								))}
							</div>
						</div>
						<div className="pdlg-foot">
							<Button
								className="btn-sm"
								onClick={() => setEditingEmail(null)}
								data-testid="person-models-cancel"
							>
								Cancel
							</Button>
							<Button
								variant="primary"
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => saveModels(editing)}
								data-testid={`person-models-save-${editing.email}`}
							>
								Save
							</Button>
						</div>
					</div>
				</>
			) : null}
			{linkNotice !== null ? (
				<>
					<div
						className="scrim pdlg-scrim"
						onClick={() => {
							if (busy === null) setLinkNotice(null);
						}}
					/>
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label={linkNotice.kind === "invite" ? "Invite link" : "Reset link"}
						data-testid="person-link-dialog"
					>
						<div className="pdlg-head">
							<span data-testid="person-link-kind">
								{linkNotice.kind === "invite" ? "Invite link" : "Reset link"}
							</span>
							<button
								type="button"
								className="hact"
								onClick={() => setLinkNotice(null)}
								aria-label="Close"
								style={{ marginLeft: "auto" }}
								data-testid="person-link-close"
							>
								×
							</button>
						</div>
						<div className="pdlg-body">
							<div className="dim">
								Share this once with {linkNotice.email}. It will not be shown again
								after you close this.
							</div>
							<div className="pdlg-notice">
								<span className="pdlg-url" data-testid="person-link-url">
									{linkNotice.url}
								</span>
								<div className="row">
									<CopyButton
										value={linkNotice.url}
										label="Copy link"
										testId="person-link-copy-url"
									/>
								</div>
							</div>
							<div className="pdlg-notice">
								<span className="pdlg-code" data-testid="person-link-code">
									{linkNotice.code}
								</span>
								<div className="row">
									<CopyButton
										value={linkNotice.code}
										label="Copy code"
										testId="person-link-copy-code"
									/>
								</div>
							</div>
							<div className="dim" data-testid="person-link-expires">
								Expires {linkNotice.expires}
							</div>
						</div>
						<div className="pdlg-foot">
							<Button
								variant="primary"
								className="btn-sm"
								onClick={() => setLinkNotice(null)}
								data-testid="person-link-done"
							>
								Done
							</Button>
						</div>
					</div>
				</>
			) : null}
			{confirmEnd !== null ? (
				<>
					<div
						className="scrim pdlg-scrim"
						onClick={() => {
							if (busy === null) setConfirmEnd(null);
						}}
					/>
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label={`End sessions for ${confirmEnd.email}`}
						data-testid="person-sessions-dialog"
					>
						<div className="pdlg-head">
							<span>End sessions</span>
						</div>
						<div className="pdlg-body">
							<div>
								Sign out every device for{" "}
								<span className="mono">{confirmEnd.email}</span>?
							</div>
							{actionError !== null ? (
								<div
									className="ob-err"
									role="alert"
									data-testid="person-sessions-error"
								>
									{actionError}
								</div>
							) : null}
						</div>
						<div className="pdlg-foot">
							<Button
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => setConfirmEnd(null)}
								data-testid="person-sessions-cancel"
							>
								Cancel
							</Button>
							<Button
								variant="primary"
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => endSessions(confirmEnd)}
								data-testid={`person-sessions-confirm-${confirmEnd.email}`}
							>
								{busy === `sessions:${confirmEnd.email}`
									? "Ending…"
									: "End sessions"}
							</Button>
						</div>
					</div>
				</>
			) : null}
		</>
	);
}
