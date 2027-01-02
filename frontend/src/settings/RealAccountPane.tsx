import { useUiMocks } from "../uiMocks";
import { useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { AccountPasskey } from "../bridge";
import { Button } from "../components/primitives";
import { usePasskeyAvailability, passkeyUnavailableSentence } from "../usePasskeysAvailable";
import { SessionSection } from "./SessionSection";

function passwordLength(value: string): number {
	return Array.from(value).length;
}

export function RealAccountPane() {
	const mocks = useUiMocks();
	const PasswordField = mocks.PasswordInput ?? "input";
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState<string | null>(null);
	const passkeyAvailability = usePasskeyAvailability();
	const passkeysAvailable = passkeyAvailability === "available";
	const [passkeys, setPasskeys] = useState<AccountPasskey[] | null>(null);
	const [passkeyBusy, setPasskeyBusy] = useState<string | null>(null);
	const [passkeyError, setPasskeyError] = useState<string | null>(null);
	const [passkeyDone, setPasskeyDone] = useState<string | null>(null);
	const [newPasskeyName, setNewPasskeyName] = useState("");
	const [renameId, setRenameId] = useState<string | null>(null);
	const [renameName, setRenameName] = useState("");

	useEffect(() => {
		if (!passkeysAvailable) return;
		let alive = true;
		setPasskeyError(null);
		void desktopBridge()
			.listPasskeys()
			.then(
				(answer) => {
					if (alive) setPasskeys(answer.passkeys);
				},
				(caught: unknown) => {
					if (alive) setPasskeyError(errorSentence(caught));
				},
			);
		return () => {
			alive = false;
		};
	}, [passkeysAvailable]);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setError(null);
		setDone(null);
		const length = passwordLength(password);
		if (length < 12) {
			setError("password must be at least 12 characters");
			return;
		}
		if (length > 256) {
			setError("password must be at most 256 characters");
			return;
		}
		if (password !== confirm) {
			setError("the two passwords do not match");
			return;
		}
		setBusy(true);
		try {
			await desktopBridge().changePassword(password);
			setPassword("");
			setConfirm("");
			setDone("Password changed.");
		} catch (caught) {
			setError(errorSentence(caught));
		} finally {
			setBusy(false);
		}
	};

	const runPasskey = async (
		key: string,
		action: () => Promise<{ passkeys: AccountPasskey[] }>,
		doneText: string,
	): Promise<void> => {
		if (passkeyBusy !== null) return;
		setPasskeyBusy(key);
		setPasskeyError(null);
		setPasskeyDone(null);
		try {
			const answer = await action();
			setPasskeys(answer.passkeys);
			setPasskeyDone(doneText);
		} catch (caught) {
			setPasskeyError(errorSentence(caught));
		} finally {
			setPasskeyBusy(null);
		}
	};

	const addPasskey = (event: FormEvent): void => {
		event.preventDefault();
		if (passkeyBusy !== null) return;
		const name = newPasskeyName.trim();
		void runPasskey(
			"add",
			async () => {
				const answer = await desktopBridge().addPasskey(name === "" ? undefined : name);
				setNewPasskeyName("");
				return answer;
			},
			"Passkey added.",
		);
	};

	const startRename = (passkey: AccountPasskey): void => {
		setRenameId(passkey.id);
		setRenameName(passkey.name ?? "");
		setPasskeyError(null);
		setPasskeyDone(null);
	};

	const saveRename = (): void => {
		if (renameId === null || passkeyBusy !== null) return;
		const name = renameName.trim();
		if (name === "") {
			setPasskeyError("a passkey needs a name");
			return;
		}
		const id = renameId;
		void runPasskey(
			`rename:${id}`,
			async () => {
				const answer = await desktopBridge().renamePasskey(id, name);
				setRenameId(null);
				setRenameName("");
				return answer;
			},
			"Passkey renamed.",
		);
	};

	const removePasskey = (passkey: AccountPasskey): void => {
		if (passkeyBusy !== null) return;
		void runPasskey(
			`remove:${passkey.id}`,
			() => desktopBridge().removePasskey(passkey.id),
			"Passkey removed.",
		);
	};

	const passkeysLoading = passkeys === null && passkeyError === null;

	return (
		<>
			<div className="pane-h">
				<div className="h">Account</div>
			</div>
			<div className="pane-b">
				<div className="stack">
					<SessionSection />
					<form
						className={`card${mocks.plainAccount ? " account-password-mock" : ""}`}
						onSubmit={(event) => void submit(event)}
						noValidate
						data-testid="account-password-form"
					>
						<h3 className="card-h">Change password</h3>
						<div className="frow">
							<label className="field-label" htmlFor="account-new-password">
								New password
							</label>
							<PasswordField
								id="account-new-password"
								className="gw-input"
								type="password"
								value={password}
								onChange={(event) => {
									setPassword(event.target.value);
									setError(null);
									setDone(null);
								}}
								autoComplete="new-password"
								disabled={busy}
								data-testid="account-new-password"
							/>
						</div>
						<div className="frow">
							<label className="field-label" htmlFor="account-confirm-password">
								Confirm password
							</label>
							<PasswordField
								id="account-confirm-password"
								className="gw-input"
								type="password"
								value={confirm}
								onChange={(event) => {
									setConfirm(event.target.value);
									setError(null);
									setDone(null);
								}}
								autoComplete="new-password"
								disabled={busy}
								data-testid="account-confirm-password"
							/>
						</div>
						<div className="dim">
							12 to 256 characters.
							{mocks.plainAccount
								? null
								: " A passphrase works, and no symbols are required."}
						</div>
						{error !== null ? (
							<div
								role="alert"
								dir="auto"
								className="gw-error account-feedback"
								data-testid="account-error"
							>
								{error}
							</div>
						) : null}
						{done !== null ? (
							<div
								className="gw-strip account-feedback"
								role="status"
								data-testid="account-success"
							>
								<span>{done}</span>
							</div>
						) : null}
						<div className="row account-actions">
							<Button
								variant="primary"
								className="btn-sm"
								type="submit"
								disabled={busy}
								data-testid="account-save"
							>
								{busy ? "Saving…" : "Change password"}
							</Button>
						</div>
					</form>
					{passkeysAvailable ? (
						<div className="card" data-testid="account-passkeys">
							<h3 className="card-h">Passkeys</h3>
							<div className="dim">
								Sign in without a password on this device.
								{mocks.PasskeyList !== undefined
									? null
									: " Passkeys work only on the address where they were registered."}
							</div>
							{passkeyError !== null ? (
								<div
									role="alert"
									dir="auto"
									className="gw-error account-feedback"
									data-testid="account-passkey-error"
								>
									{passkeyError}
								</div>
							) : null}
							{passkeyDone !== null ? (
								<div
									className="gw-strip account-feedback"
									role="status"
									data-testid="account-passkey-success"
								>
									<span>{passkeyDone}</span>
								</div>
							) : null}
							{passkeysLoading ? (
								<div
									className="dim account-feedback"
									data-testid="account-passkeys-loading"
								>
									Loading passkeys…
								</div>
							) : passkeys === null ? null : passkeys.length === 0 ? (
								<div
									className="dim account-feedback"
									data-testid="account-passkeys-empty"
								>
									No passkeys yet.
								</div>
							) : mocks.PasskeyList !== undefined ? (
								<mocks.PasskeyList
									passkeys={passkeys}
									busy={passkeyBusy}
									renameId={renameId}
									renameName={renameName}
									onRenameName={(name) => {
										setRenameName(name);
										setPasskeyError(null);
									}}
									onStartRename={startRename}
									onSaveRename={saveRename}
									onCancelRename={() => {
										setRenameId(null);
										setRenameName("");
									}}
									onRemove={removePasskey}
								/>
							) : (
								<div
									className="card table-card"
									style={{ padding: 0, marginTop: 12 }}
								>
									<table
										className="mtbl account-passkey-table"
										data-testid="account-passkeys-table"
									>
										<thead>
											<tr>
												<th>Name</th>
												<th>Created</th>
												<th>Address</th>
												<th />
											</tr>
										</thead>
										<tbody>
											{passkeys.map((passkey) => {
												const renaming = renameId === passkey.id;
												const rowBusy =
													passkeyBusy === `rename:${passkey.id}` ||
													passkeyBusy === `remove:${passkey.id}`;
												return (
													<tr
														key={passkey.id}
														data-testid={`account-passkey-${passkey.id}`}
													>
														<td>
															{renaming ? (
																<input
																	className="gw-input"
																	aria-label="Passkey name"
																	value={renameName}
																	onChange={(event) => {
																		setRenameName(
																			event.target.value,
																		);
																		setPasskeyError(null);
																	}}
																	onKeyDown={(event) => {
																		if (event.key === "Enter") {
																			event.preventDefault();
																			saveRename();
																		} else if (
																			event.key === "Escape"
																		) {
																			event.preventDefault();
																			setRenameId(null);
																			setRenameName("");
																		}
																	}}
																	disabled={passkeyBusy !== null}
																	autoFocus
																	data-testid={`account-passkey-rename-input-${passkey.id}`}
																/>
															) : (
																<span
																	data-testid={`account-passkey-name-${passkey.id}`}
																>
																	{passkey.name ?? "Passkey"}
																</span>
															)}
														</td>
														<td className="mono">
															{passkey.created || "—"}
														</td>
														<td className="mono">
															{passkey.rp_id || "—"}
														</td>
														<td>
															<div className="row passkey-actions">
																{renaming ? (
																	<>
																		<Button
																			className="btn-sm"
																			type="button"
																			disabled={
																				passkeyBusy !== null
																			}
																			aria-label={`Save passkey name for ${passkey.name ?? "passkey"}`}
																			onClick={saveRename}
																			data-testid={`account-passkey-rename-save-${passkey.id}`}
																		>
																			{rowBusy
																				? "Saving…"
																				: "Save"}
																		</Button>
																		<Button
																			className="btn-sm"
																			type="button"
																			disabled={
																				passkeyBusy !== null
																			}
																			onClick={() => {
																				setRenameId(null);
																				setRenameName("");
																			}}
																			data-testid={`account-passkey-rename-cancel-${passkey.id}`}
																		>
																			Cancel
																		</Button>
																	</>
																) : (
																	<>
																		<Button
																			className="btn-sm"
																			type="button"
																			disabled={
																				passkeyBusy !== null
																			}
																			aria-label={`Rename ${passkey.name ?? "passkey"}`}
																			onClick={() =>
																				startRename(passkey)
																			}
																			data-testid={`account-passkey-rename-${passkey.id}`}
																		>
																			Rename
																		</Button>
																		<Button
																			className="btn-sm"
																			type="button"
																			disabled={
																				passkeyBusy !== null
																			}
																			aria-label={`Remove ${passkey.name ?? "passkey"}`}
																			onClick={() =>
																				removePasskey(
																					passkey,
																				)
																			}
																			data-testid={`account-passkey-remove-${passkey.id}`}
																		>
																			{passkeyBusy ===
																			`remove:${passkey.id}`
																				? "Removing…"
																				: "Remove"}
																		</Button>
																	</>
																)}
															</div>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							)}
							<form
								className={`row account-passkey-add${mocks.PasskeyList === undefined ? "" : " mock-passkey-add"}`}
								onSubmit={addPasskey}
								noValidate
								data-testid="account-passkey-form"
							>
								<input
									className="gw-input"
									aria-label="New passkey name"
									placeholder={
										mocks.PasskeyList === undefined
											? "Passkey name (optional)"
											: "name"
									}
									value={newPasskeyName}
									onChange={(event) => {
										setNewPasskeyName(event.target.value);
										setPasskeyError(null);
										setPasskeyDone(null);
									}}
									disabled={passkeyBusy !== null}
									data-testid="account-passkey-name-input"
								/>
								<Button
									variant="primary"
									className="btn-sm"
									type="submit"
									disabled={passkeyBusy !== null || passkeysLoading}
									data-testid="account-passkey-add"
								>
									{passkeyBusy === "add" ? "Waiting for passkey…" : "Add passkey"}
								</Button>
							</form>
						</div>
					) : passkeyAvailability === "unavailable" ? (
						<div className="card" data-testid="account-passkeys-unavailable">
							<h3 className="card-h">Passkeys</h3>
							<div className="dim">
								{passkeyUnavailableSentence(
									desktopBridge().kind === "tauri",
									"account",
								)}
							</div>
						</div>
					) : null}
				</div>
			</div>
		</>
	);
}
