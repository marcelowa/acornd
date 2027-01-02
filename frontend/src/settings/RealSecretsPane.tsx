import { useUiMocks } from "../uiMocks";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { registerBackCloser } from "../backStack";
import { desktopBridge, errorSentence } from "../bridge";
import type { SecretMeta, SecretWrite } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { SecretInput } from "../components/SecretInput";
import { restartLabel } from "../lib/restartLabel";
import { stepUpSnapshot } from "../stepUp";
import {
	normaliseSecretNameInput,
	secretCount,
	secretDeliveryTag,
	secretLocations,
	secretLocationsLabel,
	splitSecretHosts,
	validSecretName,
} from "./settingsData";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { SettingsCard, SettingsCards } from "./SettingsCard";
import { loadSecrets, settingsKeys, type SecretsResource } from "./loaders";
import { usePaneResource } from "./usePaneResource";

type Editor =
	| { kind: "create"; scope: "workspace" | "global" }
	| { kind: "override"; secret: SecretMeta }
	// Proposed (mocks only): one form for value and settings.
	| {
			kind: "edit";
			scope: "global" | "workspace";
			secret: SecretMeta;
			overriddenHere: boolean;
			canNarrow: boolean;
	  }
	| { kind: "rotate"; scope: "global" | "workspace"; secret: SecretMeta };

function scopeLabelOf(secret: SecretMeta): string {
	if (secret.scope !== "") return secret.scope;
	if (secret.source !== undefined && secret.source !== "") return secret.source;
	return "—";
}

function eventKey(secret: SecretMeta, fallbackScope: string): string {
	return `${secret.source ?? secret.scope ?? fallbackScope}:${secret.name}`;
}

export function RealSecretsPane({
	gatewayId,
	workspace,
	onCount,
}: {
	gatewayId: string | undefined;
	workspace: string;
	onCount: (value: string | undefined) => void;
}) {
	const mocks = useUiMocks();
	const resource = usePaneResource<SecretsResource>(
		settingsKeys.secrets(gatewayId, workspace),
		() => loadSecrets(workspace),
	);
	const [editor, setEditor] = useState<Editor | undefined>(undefined);
	const [confirming, setConfirming] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const data = resource.data;
	// Proposed: every engine that has secrets substitutes them; one that cannot has none.
	const noSandbox = mocks.plainSecrets === true && data !== null && data.substitutes !== true;
	const substitutes = mocks.plainSecrets === true || data?.substitutes === true;

	useEffect(() => {
		if (data === null) return;
		onCount(noSandbox ? undefined : String(secretCount(data.secrets)));
	}, [data, noSandbox, onCount]);

	const remove = async (scope: string, name: string): Promise<void> => {
		if (busy !== null) return;
		setBusy(`delete:${name}`);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			await desktopBridge().deleteSecret(
				workspace,
				scope === "global" || scope === "install" ? "global" : "workspace",
				name,
			);
			if (!resource.isCurrent(generation)) return;
			await resource.refresh(false);
			if (!resource.isCurrent(generation)) return;
			setConfirming(undefined);
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setBusy(null);
		}
	};

	const done = async (generation: number): Promise<void> => {
		if (!resource.isCurrent(generation)) return;
		await resource.refresh(false);
		if (!resource.isCurrent(generation)) return;
		setEditor(undefined);
	};

	if (data === null) {
		return (
			<>
				<div className="pane-h">
					<div className="h">Secrets</div>
				</div>
				<div className="pane-b">
					{resource.error !== null ? (
						<PaneErrorStrip
							testId="secrets-error"
							message={resource.error}
							retryTestId="secrets-retry"
							onRetry={() => void resource.refresh(true)}
						/>
					) : null}
					{resource.loading ? <PaneLoading testId="secrets-loading" /> : null}
				</div>
			</>
		);
	}

	const secrets = data.secrets;
	const effective = secrets.effective;
	const global = secrets.global;
	const overriddenNames = new Set(
		secrets.own.filter((secret) => secret.overrides === true).map((secret) => secret.name),
	);

	const renderActions = (
		secret: SecretMeta,
		key: string,
		actionScope: "workspace" | "global",
		prefix: string,
		showOverride: boolean,
	) => {
		if (confirming === key) {
			return (
				<>
					<span style={{ color: "var(--err)", fontSize: 12 }}>Forget {secret.name}?</span>
					{secret.restartKind === undefined ? null : (
						<>
							<Tag tone="warn">restart required</Tag>
							<span className="dim" style={{ fontSize: 11 }}>
								{restartLabel(secret.restartKind)}
							</span>
						</>
					)}
					<Button
						className="btn-sm"
						disabled={busy !== null}
						onClick={() => void remove(actionScope, secret.name)}
						data-testid={`${prefix}-delete-confirm-${secret.name}`}
					>
						Forget
					</Button>
					<Button
						className="btn-sm"
						disabled={busy !== null}
						onClick={() => setConfirming(undefined)}
						data-testid={`${prefix}-delete-cancel-${secret.name}`}
					>
						Keep
					</Button>
				</>
			);
		}
		return (
			<>
				{showOverride ? (
					<Button
						className="btn-sm"
						disabled={busy !== null}
						onClick={() => {
							setEditor({ kind: "override", secret });
							setConfirming(undefined);
						}}
						data-testid={`${prefix}-override-${secret.name}`}
					>
						Override here
					</Button>
				) : null}
				<Button
					className="btn-sm"
					disabled={busy !== null}
					onClick={() => {
						setEditor({ kind: "rotate", scope: actionScope, secret });
						setConfirming(undefined);
					}}
					data-testid={`${prefix}-rotate-${secret.name}`}
				>
					Replace value
				</Button>
				<Button
					className="btn-sm"
					disabled={busy !== null}
					onClick={() => {
						setConfirming(key);
						setEditor(undefined);
					}}
					data-testid={`${prefix}-delete-${secret.name}`}
				>
					Forget
				</Button>
			</>
		);
	};

	const renderCard = (secret: SecretMeta, note: string, rowScope: "workspace" | "global") => {
		const key = eventKey(secret, rowScope);
		const actionScope =
			rowScope === "global" ? "global" : secret.source === "global" ? "global" : "workspace";
		const prefix = rowScope === "global" ? "secret-global" : "secret";
		const showOverride =
			(rowScope === "workspace" && secret.source === "global") ||
			(rowScope === "global" && !overriddenNames.has(secret.name));
		const delivery = secretDeliveryTag(substitutes);
		const sandbox = secret.allowEnv ? "value may enter a container" : "kept out of containers";
		return (
			<SettingsCard
				key={key}
				data-testid={`${prefix}-row-${secret.name}`}
				data-name={secret.name}
				title={<span className="mono">{secret.name}</span>}
				tags={
					<>
						<Tag>{scopeLabelOf(secret)}</Tag>
						<Tag tone={delivery === "substitute" ? "warn" : "mute"}>{delivery}</Tag>
					</>
				}
				facts={[
					[
						"Value",
						<span key="mask" className="mono" aria-label="Value hidden">
							••••••••
						</span>,
					],
					["Hosts", (secret.hosts ?? []).join(", ") || "no allowed hosts"],
					["Locations", secretLocationsLabel(secret, substitutes)],
					["Rotated", secret.rotatedAt || "—"],
				]}
				actions={renderActions(secret, key, actionScope, prefix, showOverride)}
			>
				{secret.description !== "" ? (
					<div className="set-card-note">{secret.description}</div>
				) : null}
				<div className="set-card-note">
					{sandbox} · {note}
				</div>
			</SettingsCard>
		);
	};

	const renderGroup = (
		list: SecretMeta[],
		noteFor: (secret: SecretMeta) => string,
		scope: "workspace" | "global",
	) => {
		if (list.length === 0) {
			return (
				<div className="dim" style={{ fontSize: 13, marginBottom: 10 }}>
					{scope === "workspace" ? "No secrets here yet." : "No global secrets."}
				</div>
			);
		}
		if (mocks.SecretGroup !== undefined) {
			return (
				<mocks.SecretGroup
					secrets={list}
					scope={scope}
					substitutes={substitutes}
					busy={busy !== null}
					workspace={workspace}
					overriddenNames={overriddenNames}
					onEdit={(secret, actionScope) =>
						setEditor({
							kind: "edit",
							scope: actionScope,
							secret,
							overriddenHere:
								actionScope === "global" && overriddenNames.has(secret.name),
							canNarrow:
								actionScope === "global" &&
								!noSandbox &&
								!overriddenNames.has(secret.name),
						})
					}
					onForget={(actionScope, name) => void remove(actionScope, name)}
				/>
			);
		}
		return (
			<SettingsCards
				testId={scope === "workspace" ? "secrets-cards" : "secrets-global-cards"}
			>
				{list.map((secret) => renderCard(secret, noteFor(secret), scope))}
			</SettingsCards>
		);
	};

	return (
		<>
			<div className="pane-h">
				<div className="h">Secrets</div>
			</div>
			<div className="pane-b">
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="secrets-error"
						message={resource.error}
						retryTestId="secrets-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="secrets-action-error"
						message={actionError}
						dismissTestId="secrets-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}

				<h3 className="card-h">This workspace</h3>
				{mocks.plainSecrets ? null : (
					<div className="dim" style={{ fontSize: 12, marginBottom: 10 }}>
						What {workspace}'s commands may use. A value set here replaces a global
						entry with the same name.
					</div>
				)}
				{noSandbox ? (
					<div className="dim" style={{ fontSize: 13, marginBottom: 18 }}>
						Secrets need a sandbox.
					</div>
				) : (
					<>
						{renderGroup(
							effective,
							(secret) =>
								secret.source === "global"
									? "inherited from global"
									: secret.overrides === true
										? "replaces the global value"
										: "this workspace",
							"workspace",
						)}
						<div style={{ marginBottom: 18 }}>
							<Button
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => {
									setEditor({ kind: "create", scope: "workspace" });
									setConfirming(undefined);
								}}
								data-testid="secret-add"
							>
								Add to this workspace
							</Button>
						</div>
					</>
				)}

				<h3 className="card-h">Global</h3>
				{mocks.plainSecrets ? null : (
					<div className="dim" style={{ fontSize: 12, marginBottom: 10 }}>
						Every workspace may use these. A workspace value with the same name wins
						there.
					</div>
				)}
				{renderGroup(
					global,
					(secret) =>
						overriddenNames.has(secret.name) ? "replaced in this workspace" : "global",
					"global",
				)}
				<div>
					<Button
						className="btn-sm"
						disabled={busy !== null}
						onClick={() => {
							setEditor({ kind: "create", scope: "global" });
							setConfirming(undefined);
						}}
						data-testid="secret-add-global"
					>
						Add global secret
					</Button>
				</div>

				{editor !== undefined ? (
					<SecretEditor
						key={
							editor.kind === "create"
								? `create:${editor.scope}`
								: editor.kind === "override"
									? `override:${editor.secret.name}`
									: `${editor.kind}:${editor.scope}:${editor.secret.name}`
						}
						editor={editor}
						workspace={workspace}
						substitutes={substitutes}
						busy={busy !== null}
						failure={actionError}
						onCancel={() => {
							setEditor(undefined);
							setActionError(null);
						}}
						onSubmit={async (run) => {
							if (busy !== null) return;
							setBusy("save");
							setActionError(null);
							const generation = resource.currentGeneration();
							try {
								await run();
								await done(generation);
							} catch (caught) {
								if (!resource.isCurrent(generation)) return;
								setActionError(errorSentence(caught));
							} finally {
								if (resource.isCurrent(generation)) setBusy(null);
							}
						}}
					/>
				) : null}
			</div>
		</>
	);
}

interface EditorInitial {
	name: string;
	description: string;
	hosts: string;
	substitution: { headers: boolean; query: boolean; body: boolean };
	placeholder: string;
	format: string;
	allowEnv: boolean;
}

function initialFor(editor: Editor): EditorInitial {
	if (editor.kind !== "create") {
		const secret = editor.secret;
		return {
			name: secret.name,
			description: secret.description,
			hosts: (secret.hosts ?? []).join(", "),
			substitution: {
				headers: secret.substitution?.headers === true,
				query: secret.substitution?.query === true,
				body: secret.substitution?.body === true,
			},
			placeholder: secret.placeholder ?? "",
			format: secret.format ?? "",
			allowEnv: secret.allowEnv,
		};
	}
	return {
		name: "",
		description: "",
		hosts: "",
		substitution: { headers: true, query: false, body: false },
		placeholder: "",
		format: "",
		allowEnv: true,
	};
}

function SecretEditor({
	editor,
	workspace,
	substitutes,
	busy,
	failure,
	onCancel,
	onSubmit,
}: {
	editor: Editor;
	workspace: string;
	substitutes: boolean;
	busy: boolean;
	failure: string | null;
	onCancel: () => void;
	onSubmit: (run: () => Promise<void>) => Promise<void>;
}) {
	const mocks = useUiMocks();
	const rotating = editor.kind === "rotate";
	const overriding = editor.kind === "override";
	const source = editor.kind === "override" ? "workspace" : editor.scope;
	const editing = editor.kind === "edit";
	// A global secret can also be saved as this workspace's own, which needs a value of its own.
	const canNarrow = editor.kind === "edit" && editor.canNarrow;
	const [onlyHere, setOnlyHere] = useState(false);
	const narrowing = canNarrow && onlyHere;
	const initial = initialFor(editor);
	const [name, setName] = useState(initial.name);
	const [description, setDescription] = useState(initial.description);
	const [value, setValue] = useState("");
	const [hosts, setHosts] = useState(initial.hosts);
	const [substitution, setSubstitution] = useState(initial.substitution);
	const [placeholder, setPlaceholder] = useState(initial.placeholder);
	const [format, setFormat] = useState(initial.format);
	const [allowEnv, setAllowEnv] = useState(initial.allowEnv);

	const locations = secretLocations(substitution);
	const validName = rotating || overriding || editing || validSecretName(name);
	const hostsList = splitSecretHosts(hosts);
	const valid =
		(value !== "" || (editing && !narrowing)) &&
		(rotating ||
			(description.trim() !== "" &&
				validName &&
				locations.length > 0 &&
				(!substitutes || hostsList.length > 0)));

	const submit = (event: FormEvent): void => {
		event.preventDefault();
		if (!valid || busy) return;
		const scope =
			editor.kind === "rotate" ? editor.scope : source === "global" ? "global" : "workspace";
		if (editor.kind === "rotate") {
			void onSubmit(async () => {
				await desktopBridge().rotateSecret(workspace, scope, editor.secret.name, value);
			});
			return;
		}
		const body: SecretWrite = {
			name: overriding ? editor.secret.name : name,
			description: description.trim(),
			...(value === "" ? {} : { value }),
			hosts: hostsList,
			substitution,
			...(substitutes ? { placeholder, format: format.trim() } : {}),
			allowEnv,
		};
		void onSubmit(async () => {
			await desktopBridge().putSecret(workspace, narrowing ? "workspace" : scope, body);
		});
	};

	const appliesTo =
		editor.kind !== "edit"
			? ""
			: editor.scope === "workspace"
				? `Only ${workspace}`
				: editor.overriddenHere
					? "Workspaces without their own value"
					: "All workspaces";
	const title = editing
		? `Edit ${editor.secret.name}`
		: rotating
			? `Replace ${editor.secret.name}`
			: overriding
				? `Override ${editor.secret.name} here`
				: editor.kind === "create" && editor.scope === "global"
					? "Add a global secret"
					: "Add a secret to this workspace";
	const intro = rotating
		? "The name, description, hosts, locations, placeholder and format stay; only the value changes."
		: overriding
			? `This value replaces the global ${editor.secret.name} for ${workspace} only.`
			: editor.kind === "create" && editor.scope === "global"
				? "Every workspace may use it. Keep it specific: a global value is available everywhere."
				: `Only ${workspace} may use it.`;
	const delivery = substitutes
		? "A secret with no hosts cannot be delivered on this engine."
		: "This engine puts the value in the sandbox environment, where a command can read it.";

	return (
		<SecretDialog title={title} busy={busy} onClose={onCancel}>
			<form
				onSubmit={submit}
				noValidate
				data-testid={rotating ? `secret-rotate-form-${editor.secret.name}` : "secret-form"}
			>
				<div className="pdlg-body">
					{mocks.plainSecrets && (editor.kind === "create" || editing) ? null : (
						<div className="dim" style={{ fontSize: 12 }}>
							{intro}
						</div>
					)}
					{editing ? (
						<div className="frow">
							<span className="field-label">applies to</span>
							{canNarrow ? (
								<div className="seg" role="group" aria-label="Applies to">
									<button
										type="button"
										className={onlyHere ? "" : "on"}
										aria-pressed={!onlyHere}
										onClick={() => setOnlyHere(false)}
									>
										All workspaces
									</button>
									<button
										type="button"
										className={onlyHere ? "on" : ""}
										aria-pressed={onlyHere}
										onClick={() => setOnlyHere(true)}
										data-testid="secret-only-here"
									>
										Only {workspace}
									</button>
								</div>
							) : (
								<span data-testid="secret-applies-to">{appliesTo}</span>
							)}
						</div>
					) : null}
					{rotating ? null : (
						<>
							{editing ? null : (
								<div className="frow">
									<label className="field-label" htmlFor="secret-name-input">
										name
									</label>
									<div style={{ flex: 1 }}>
										<input
											id="secret-name-input"
											className="gw-input mono"
											value={name}
											disabled={busy || overriding}
											placeholder="GITHUB_TOKEN"
											autoComplete="off"
											autoCapitalize="off"
											autoCorrect="off"
											spellCheck={false}
											data-1p-ignore="true"
											data-bwignore="true"
											data-lpignore="true"
											data-form-type="other"
											aria-label="Secret name"
											onChange={(event) =>
												setName(
													normaliseSecretNameInput(event.target.value),
												)
											}
											data-testid="secret-name"
										/>
										{mocks.plainSecrets ? null : (
											<div
												className="dim"
												style={{ fontSize: 11, marginTop: 4 }}
											>
												Uppercase letters, digits, and underscores.
											</div>
										)}
									</div>
								</div>
							)}
							<div className="frow">
								<label className="field-label" htmlFor="secret-description-input">
									description
								</label>
								<input
									id="secret-description-input"
									className="gw-input"
									value={description}
									placeholder="What is it for?"
									autoComplete="off"
									aria-label="Secret description"
									onChange={(event) => setDescription(event.target.value)}
									disabled={busy || overriding}
									data-testid="secret-description"
								/>
							</div>
						</>
					)}
					<div className="frow">
						<label className="field-label" htmlFor="secret-value-input">
							{rotating ? "new value" : "value"}
						</label>
						<SecretInput
							id="secret-value-input"
							inputSize="sm"
							dir="ltr"
							value={value}
							placeholder={
								editing ? (narrowing ? "Required" : "Unchanged") : undefined
							}
							aria-label="Secret value"
							onChange={(event) => setValue(event.target.value)}
							disabled={busy}
							data-testid={rotating ? "secret-rotate-input" : "secret-value"}
						/>
					</div>
					{rotating ? null : (
						<>
							<div className="frow">
								<label className="field-label" htmlFor="secret-hosts-input">
									{substitutes ? "allowed hosts (required)" : "allowed hosts"}
								</label>
								<div style={{ flex: 1 }}>
									<input
										id="secret-hosts-input"
										className="gw-input mono"
										value={hosts}
										placeholder="api.github.com, *.example.org"
										autoComplete="off"
										autoCapitalize="off"
										autoCorrect="off"
										spellCheck={false}
										aria-label="Allowed hosts"
										onChange={(event) => setHosts(event.target.value)}
										disabled={busy}
										data-testid="secret-hosts"
									/>
									{mocks.plainSecrets ? null : (
										<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
											Comma-separated. No scheme or path; a leading * is a
											wildcard.
											{substitutes && hostsList.length === 0
												? " This engine needs at least one host to deliver the value."
												: ""}
										</div>
									)}
								</div>
							</div>
							<div className="frow">
								<span className="field-label">substitute in</span>
								<div style={{ flex: 1 }}>
									<div
										className="row"
										style={{ gap: 12 }}
										role="group"
										aria-label="Substitution locations"
									>
										{(["headers", "query", "body"] as const).map((location) => (
											<label
												key={location}
												className="row"
												style={{ gap: 5 }}
											>
												<input
													type="checkbox"
													checked={substitution[location]}
													onChange={(event) =>
														setSubstitution((current) => ({
															...current,
															[location]: event.target.checked,
														}))
													}
													disabled={busy}
													data-testid={`secret-sub-${location}`}
												/>
												<span>{location}</span>
											</label>
										))}
									</div>
									{substitution.query || substitution.body ? (
										<p
											className="secret-note"
											style={{ color: "var(--warn)", marginTop: 4 }}
											data-testid="secret-query-body-warning"
										>
											Query and body values can appear in upstream logs,
											browser history, or caches.
										</p>
									) : null}
								</div>
							</div>
							{substitutes ? (
								<>
									<div className="frow">
										<label
											className="field-label"
											htmlFor="secret-placeholder-input"
										>
											placeholder
										</label>
										<div style={{ flex: 1 }}>
											<input
												id="secret-placeholder-input"
												className="gw-input mono"
												value={placeholder}
												placeholder={
													name === ""
														? "$ACORND_<NAME>"
														: `$ACORND_${name}`
												}
												autoComplete="off"
												autoCapitalize="off"
												autoCorrect="off"
												spellCheck={false}
												aria-label="Placeholder"
												onChange={(event) =>
													setPlaceholder(event.target.value)
												}
												disabled={busy}
												data-testid="secret-placeholder"
											/>
											{mocks.plainSecrets ? null : (
												<div
													className="dim"
													style={{ fontSize: 11, marginTop: 4 }}
												>
													Empty uses{" "}
													{name === ""
														? "$ACORND_<NAME>"
														: `$ACORND_${name}`}
													.
												</div>
											)}
										</div>
									</div>
									<div className="frow">
										<label
											className="field-label"
											htmlFor="secret-format-input"
										>
											format hint
										</label>
										<div style={{ flex: 1 }}>
											<input
												id="secret-format-input"
												className="gw-input"
												value={format}
												placeholder="9-digit ID number"
												autoComplete="off"
												autoCapitalize="off"
												autoCorrect="off"
												aria-label="Format hint"
												onChange={(event) => setFormat(event.target.value)}
												disabled={busy}
												data-testid="secret-format"
											/>
										</div>
									</div>
								</>
							) : null}
							{mocks.plainSecrets ? null : (
								<div className="frow">
									<span className="field-label">sandbox value</span>
									<div style={{ flex: 1 }}>
										<div
											className="seg"
											role="group"
											aria-label="Value in a container sandbox"
										>
											<button
												type="button"
												className={allowEnv ? "on" : ""}
												aria-pressed={allowEnv}
												onClick={() => setAllowEnv(true)}
												disabled={busy}
												data-testid="secret-allow-env"
											>
												may enter
											</button>
											<button
												type="button"
												className={!allowEnv ? "on" : ""}
												aria-pressed={!allowEnv}
												onClick={() => setAllowEnv(false)}
												disabled={busy}
												data-testid="secret-keep-env"
											>
												keep out
											</button>
										</div>
									</div>
								</div>
							)}
						</>
					)}
					{mocks.plainSecrets ? null : (
						<div className="dim" style={{ fontSize: 11, marginTop: 10 }}>
							{delivery}
						</div>
					)}
					{failure !== null ? (
						<div
							role="alert"
							style={{ color: "var(--err)", fontSize: 12, marginTop: 8 }}
							data-testid="secret-editor-error"
						>
							{failure}
						</div>
					) : null}
				</div>
				<div className="pdlg-foot">
					<Button
						className="btn-sm"
						onClick={onCancel}
						disabled={busy}
						data-testid={
							rotating
								? `secret-rotate-cancel-${editor.secret.name}`
								: "secret-cancel"
						}
					>
						Cancel
					</Button>
					<Button
						variant="primary"
						className="btn-sm"
						type="submit"
						disabled={!valid || busy}
						data-testid={
							rotating ? `secret-rotate-save-${editor.secret.name}` : "secret-save"
						}
					>
						{busy
							? "Saving…"
							: rotating
								? "Rotate value"
								: overriding
									? "Override here"
									: "Save"}
					</Button>
				</div>
			</form>
		</SecretDialog>
	);
}

export function SecretDialog({
	title,
	busy,
	onClose,
	children,
}: {
	title: string;
	busy: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	const dialog = useRef<HTMLDivElement>(null);
	const close = useRef(onClose);
	close.current = busy ? () => undefined : onClose;

	useEffect(() => {
		dialog.current?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus();
		const onKey = (event: KeyboardEvent): void => {
			// A step-up dialog opened by the save sits on top and takes Escape first.
			if (event.key !== "Escape" || stepUpSnapshot().open) return;
			event.preventDefault();
			event.stopPropagation();
			close.current();
		};
		window.addEventListener("keydown", onKey, true);
		const unregister = registerBackCloser(() => close.current());
		return () => {
			window.removeEventListener("keydown", onKey, true);
			unregister();
		};
	}, []);

	return (
		<>
			<div className="scrim pdlg-scrim" onClick={() => close.current()} />
			<div
				ref={dialog}
				className="pdlg set-form-dlg"
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-testid="secret-dialog"
			>
				<div className="pdlg-head">
					<span>{title}</span>
					<button
						type="button"
						className="hact"
						style={{ marginLeft: "auto" }}
						onClick={() => close.current()}
						aria-label="Close"
					>
						×
					</button>
				</div>
				{children}
			</div>
		</>
	);
}
