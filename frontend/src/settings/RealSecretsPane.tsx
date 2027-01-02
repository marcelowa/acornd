import { useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SecretMeta, SecretsAnswer, SecretWrite } from "../bridge";
import { FormDialog } from "../components/FormDialog";
import { Button } from "../components/primitives";
import { SecretInput } from "../components/SecretInput";
import {
	normaliseSecretNameInput,
	secretCount,
	secretLocations,
	splitSecretHosts,
	validSecretName,
} from "./settingsData";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadSecrets, settingsKeys } from "./loaders";
import { SecretList } from "./SecretList";
import { usePaneResource } from "./usePaneResource";

type Editor =
	| { kind: "create"; scope: "workspace" | "global" }
	| {
			kind: "edit";
			scope: "global" | "workspace";
			secret: SecretMeta;
			replacedHere: boolean;
			/** Whether saving makes this workspace its own copy of a global secret. */
			copy: "never" | "optional" | "required";
	  };

export function RealSecretsPane({
	gatewayId,
	workspace,
	admin,
	onCount,
}: {
	gatewayId: string | undefined;
	workspace: string;
	admin: boolean;
	onCount: (value: string | undefined) => void;
}) {
	const resource = usePaneResource<SecretsAnswer>(
		settingsKeys.secrets(gatewayId, workspace),
		() => loadSecrets(workspace),
	);
	const [editor, setEditor] = useState<Editor | undefined>(undefined);
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const data = resource.data;
	const noSecrets = data?.noSecrets === true;

	useEffect(() => {
		if (data === null) return;
		onCount(data.noSecrets === true ? undefined : String(secretCount(data)));
	}, [data, onCount]);

	const remove = async (scope: "workspace" | "global", name: string): Promise<void> => {
		if (busy !== null) return;
		setBusy(`delete:${name}`);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			await desktopBridge().deleteSecret(workspace, scope, name);
			if (!resource.isCurrent(generation)) return;
			await resource.refresh(false);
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

	const replacedHere = new Set(
		data.own.filter((secret) => secret.overrides === true).map((secret) => secret.name),
	);
	// A global secret can be copied to this workspace only if it has secrets and no copy yet.
	const canCopy = (secret: SecretMeta): boolean => !noSecrets && !replacedHere.has(secret.name);
	const renderList = (list: SecretMeta[], scope: "workspace" | "global") => (
		<SecretList
			secrets={list}
			scope={scope}
			busy={busy !== null}
			workspace={workspace}
			replacedHere={replacedHere}
			canForget={scope === "workspace" || admin}
			canEdit={(secret) => scope === "workspace" || admin || canCopy(secret)}
			onEdit={(secret) =>
				setEditor({
					kind: "edit",
					scope,
					secret,
					replacedHere: scope === "global" && replacedHere.has(secret.name),
					copy:
						scope !== "global" || !canCopy(secret)
							? "never"
							: admin
								? "optional"
								: "required",
				})
			}
			onForget={(name) => void remove(scope, name)}
		/>
	);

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
				{noSecrets ? (
					<div className="dim" style={{ fontSize: 13, marginBottom: 18 }}>
						Secrets need a sandbox.
					</div>
				) : (
					<>
						{renderList(data.own, "workspace")}
						<div style={{ marginBottom: 18 }}>
							<Button
								className="btn-sm"
								disabled={busy !== null}
								onClick={() => setEditor({ kind: "create", scope: "workspace" })}
								data-testid="secret-add"
							>
								Add to this workspace
							</Button>
						</div>
					</>
				)}

				<h3 className="card-h">Global</h3>
				{renderList(data.global, "global")}
				{admin ? (
					<div>
						<Button
							className="btn-sm"
							disabled={busy !== null}
							onClick={() => setEditor({ kind: "create", scope: "global" })}
							data-testid="secret-add-global"
						>
							Add global secret
						</Button>
					</div>
				) : null}

				{editor !== undefined ? (
					<SecretEditor
						key={
							editor.kind === "create"
								? `create:${editor.scope}`
								: `edit:${editor.scope}:${editor.secret.name}`
						}
						editor={editor}
						workspace={workspace}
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
}

function initialFor(editor: Editor): EditorInitial {
	if (editor.kind === "edit") {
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
		};
	}
	return {
		name: "",
		description: "",
		hosts: "",
		substitution: { headers: true, query: false, body: false },
		placeholder: "",
		format: "",
	};
}

function SecretEditor({
	editor,
	workspace,
	busy,
	failure,
	onCancel,
	onSubmit,
}: {
	editor: Editor;
	workspace: string;
	busy: boolean;
	failure: string | null;
	onCancel: () => void;
	onSubmit: (run: () => Promise<void>) => Promise<void>;
}) {
	const editing = editor.kind === "edit";
	const copy = editor.kind === "edit" ? editor.copy : "never";
	const [onlyHere, setOnlyHere] = useState(false);
	// A copy is a new secret, so it needs a value of its own.
	const narrowing = copy === "required" || (copy === "optional" && onlyHere);
	const initial = initialFor(editor);
	const [name, setName] = useState(initial.name);
	const [description, setDescription] = useState(initial.description);
	const [value, setValue] = useState("");
	const [hosts, setHosts] = useState(initial.hosts);
	const [substitution, setSubstitution] = useState(initial.substitution);
	const [placeholder, setPlaceholder] = useState(initial.placeholder);
	const [format, setFormat] = useState(initial.format);

	const hostsList = splitSecretHosts(hosts);
	const valid =
		(value !== "" || (editing && !narrowing)) &&
		description.trim() !== "" &&
		(editing || validSecretName(name)) &&
		secretLocations(substitution).length > 0 &&
		hostsList.length > 0;

	const submit = (event: FormEvent): void => {
		event.preventDefault();
		if (!valid || busy) return;
		const body: SecretWrite = {
			name,
			description: description.trim(),
			...(value === "" ? {} : { value }),
			hosts: hostsList,
			substitution,
			placeholder,
			format: format.trim(),
		};
		void onSubmit(async () => {
			await desktopBridge().putSecret(
				workspace,
				narrowing ? "workspace" : editor.scope,
				body,
			);
		});
	};

	const appliesTo =
		editor.kind !== "edit"
			? ""
			: narrowing || editor.scope === "workspace"
				? `Only ${workspace}`
				: editor.replacedHere
					? "Workspaces without their own value"
					: "All workspaces";
	const title =
		editor.kind === "edit"
			? `Edit ${editor.secret.name}`
			: editor.scope === "global"
				? "Add a global secret"
				: "Add a secret to this workspace";

	return (
		<FormDialog title={title} testId="secret-dialog" busy={busy} onClose={onCancel}>
			<form onSubmit={submit} noValidate data-testid="secret-form">
				<div className="pdlg-body">
					{editing ? (
						<div className="frow">
							<span className="field-label">applies to</span>
							{copy === "optional" ? (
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
					{editing ? null : (
						<div className="frow">
							<label className="field-label" htmlFor="secret-name-input">
								name
							</label>
							<input
								id="secret-name-input"
								className="gw-input mono"
								value={name}
								disabled={busy}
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
									setName(normaliseSecretNameInput(event.target.value))
								}
								data-testid="secret-name"
							/>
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
							disabled={busy}
							data-testid="secret-description"
						/>
					</div>
					<div className="frow">
						<label className="field-label" htmlFor="secret-value-input">
							value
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
							data-testid="secret-value"
						/>
					</div>
					<div className="frow">
						<label className="field-label" htmlFor="secret-hosts-input">
							allowed hosts (required)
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
									<label key={location} className="row" style={{ gap: 5 }}>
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
									Query and body values can appear in upstream logs, browser
									history, or caches.
								</p>
							) : null}
						</div>
					</div>
					<div className="frow">
						<label className="field-label" htmlFor="secret-placeholder-input">
							placeholder
						</label>
						<div style={{ flex: 1 }}>
							<input
								id="secret-placeholder-input"
								className="gw-input mono"
								value={placeholder}
								placeholder={name === "" ? "$ACORND_<NAME>" : `$ACORND_${name}`}
								autoComplete="off"
								autoCapitalize="off"
								autoCorrect="off"
								spellCheck={false}
								aria-label="Placeholder"
								onChange={(event) => setPlaceholder(event.target.value)}
								disabled={busy}
								data-testid="secret-placeholder"
							/>
						</div>
					</div>
					<div className="frow">
						<label className="field-label" htmlFor="secret-format-input">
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
						data-testid="secret-cancel"
					>
						Cancel
					</Button>
					<Button
						variant="primary"
						className="btn-sm"
						type="submit"
						disabled={!valid || busy}
						data-testid="secret-save"
					>
						{busy ? "Saving…" : "Save"}
					</Button>
				</div>
			</form>
		</FormDialog>
	);
}
