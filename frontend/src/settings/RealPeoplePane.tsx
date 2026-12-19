import { Fragment, useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { PeopleAnswer, Person, ProviderInfo } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { parseProviderCatalog } from "../providerData";
import { personMayRun, personSummaryLine } from "./settingsData";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { usePaneResource } from "./usePaneResource";

interface PeopleBook {
	people: PeopleAnswer;
	catalog: ProviderInfo[];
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
	const resource = usePaneResource<PeopleBook>(
		`${gatewayId ?? ""}\u0000${workspace}`,
		async () => {
			const [people, catalogRaw] = await Promise.all([
				desktopBridge().listPeople(),
				desktopBridge().providerCatalog(workspace),
			]);
			return { people, catalog: parseProviderCatalog(catalogRaw) };
		},
	);
	const [addOpen, setAddOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [canCreate, setCanCreate] = useState(true);
	const [editingEmail, setEditingEmail] = useState<string | null>(null);
	const [chosen, setChosen] = useState<Set<string>>(() => new Set());
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const data = resource.data;
	const people = data?.people.people ?? [];
	const catalog = data?.catalog ?? [];

	useEffect(() => {
		if (data === null) return;
		onCount(String(people.length));
	}, [data, people.length, onCount]);

	const mutate = async (
		key: string,
		command: () => Promise<PeopleAnswer>,
		after?: () => void,
	): Promise<void> => {
		if (busy !== null) return;
		setBusy(key);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			const answer = await command();
			if (!resource.isCurrent(generation)) return;
			resource.setData({ people: answer, catalog });
			after?.();
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	};

	const submitAdd = (event: FormEvent): void => {
		event.preventDefault();
		if (busy !== null) return;
		const address = email.trim();
		if (address === "") return;
		const displayName = name.trim();
		const create = canCreate;
		setEmail("");
		setName("");
		setCanCreate(true);
		void mutate(
			"add",
			() =>
				desktopBridge().addPerson({
					email: address,
					name: displayName,
					can_create: create,
				}),
			() => setAddOpen(false),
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

	const rows = people;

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
				<div className="dim" style={{ fontSize: 12, marginBottom: 12 }}>
					Who may use this install. Everybody here gets a room of their own, and the rooms
					they were invited to. A guest is invited from the room, not from here.
				</div>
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
						className="card"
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
							<span className="field-label">Can create</span>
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
						</div>
						<div className="dim" style={{ fontSize: 12, marginTop: 8 }}>
							They can sign in once they are here, and make a room of their own unless
							you say otherwise.
						</div>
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
				) : data === null ? null : rows.length === 0 ? (
					<div className="card" data-testid="people-empty">
						<div style={{ fontSize: 13, marginBottom: 8 }}>
							This install has no admin yet. Claim it from the machine that runs it,
							and then everybody else can be named here:
						</div>
						<code className="mono">acornd people claim you@example.com</code>
					</div>
				) : (
					<div className="card table-card" style={{ padding: 0 }}>
						<table className="mtbl" data-testid="people-table">
							<thead>
								<tr>
									<th>Email</th>
									<th>Role</th>
									<th>State</th>
									<th>Models</th>
									<th>Can create</th>
									<th style={{ width: 200 }} />
								</tr>
							</thead>
							<tbody>
								{rows.map((person) => {
									const revoked = person.state === "revoked";
									const admin = person.role === "admin";
									return (
										<Fragment key={person.email}>
											<tr
												data-testid={`person-row-${person.email}`}
												data-state={person.state}
											>
												<td>
													<div style={{ color: "var(--fg)" }}>
														{(person.name ?? "") === ""
															? person.email
															: person.name}
													</div>
													<div
														className="mono dim"
														style={{ fontSize: 11 }}
													>
														{(person.name ?? "") === ""
															? ""
															: person.email}
													</div>
													<div
														className="dim"
														style={{ fontSize: 11, marginTop: 3 }}
													>
														{personSummaryLine(person)}
													</div>
												</td>
												<td>
													<Tag tone={admin ? "ok" : "mute"}>
														{person.role}
													</Tag>
												</td>
												<td>
													<Tag
														tone={
															person.state === "active"
																? "ok"
																: revoked
																	? "warn"
																	: "warn"
														}
													>
														{person.state}
													</Tag>
												</td>
												<td className="mono">{personMayRun(person)}</td>
												<td>
													{admin || revoked ? (
														<span className="dim">—</span>
													) : (
														<div className="row" style={{ gap: 8 }}>
															<button
																type="button"
																className={`tgl${person.can_create === true ? " on" : ""}`}
																aria-pressed={
																	person.can_create === true
																}
																aria-label={`Can create ${person.email}`}
																disabled={busy !== null}
																onClick={() =>
																	void mutate(
																		`canCreate:${person.email}`,
																		() =>
																			desktopBridge().setPersonCanCreate(
																				person.email,
																				person.can_create !==
																					true,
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
													)}
												</td>
												<td>
													{admin ? null : (
														<div
															className="row"
															style={{
																gap: 5,
																justifyContent: "flex-end",
															}}
														>
															{revoked ? (
																<Button
																	className="btn-sm"
																	aria-label={`Restore ${person.email}`}
																	disabled={busy !== null}
																	onClick={() =>
																		void mutate(
																			`state:${person.email}`,
																			() =>
																				desktopBridge().restorePerson(
																					person.email,
																				),
																		)
																	}
																	data-testid={`person-restore-${person.email}`}
																>
																	Restore
																</Button>
															) : (
																<>
																	<Button
																		className="btn-sm"
																		aria-label={`Models for ${person.email}`}
																		disabled={busy !== null}
																		onClick={() =>
																			openModels(person)
																		}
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
														</div>
													)}
												</td>
											</tr>
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</div>
			{editing !== undefined ? (
				<>
					<div className="scrim pdlg-scrim" onClick={() => setEditingEmail(null)} />
					<div
						className="pdlg"
						role="dialog"
						aria-modal="true"
						aria-label={`${editing.name ?? editing.email}: models they may choose`}
						data-testid="person-models-dialog"
					>
						<div className="pdlg-head">
							<span>{editing.name ?? editing.email}: models they may choose</span>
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
								{selectedList.length} of {every.length} models allowed. Everything
								allowed is the same as no limit at all.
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
											return (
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
		</>
	);
}
