import { Fragment, useEffect, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SecretMeta, SecretWrite } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { SecretInput } from "../components/SecretInput";
import { copyText } from "../lib/clipboard";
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
import { loadSecrets, settingsKeys, type SecretsResource } from "./loaders";
import { usePaneResource } from "./usePaneResource";

type Editor =
	| { kind: "create"; scope: "workspace" | "global" }
	| { kind: "override"; secret: SecretMeta }
	| { kind: "rotate"; scope: "global" | "workspace"; secret: SecretMeta };

function scopeLabelOf(secret: SecretMeta): string {
	if (secret.scope !== "") return secret.scope;
	if (secret.source !== undefined && secret.source !== "") return secret.source;
	return "—";
}

function detailOf(secret: SecretMeta): string {
	const hosts =
		(secret.hosts ?? []).length === 0
			? "no allowed hosts"
			: `for ${(secret.hosts ?? []).join(", ")}`;
	const sandbox = secret.allowEnv ? "value may enter a container" : "kept out of containers";
	return `${hosts} · ${sandbox}`;
}

function eventKey(secret: SecretMeta, fallbackScope: string): string {
	return `${secret.source ?? secret.scope ?? fallbackScope}:${secret.name}`;
}

export function RealSecretsPane({
	gatewayId,
	workspace,
	onCount,
	compact = false,
}: {
	gatewayId: string | undefined;
	workspace: string;
	onCount: (value: string | undefined) => void;
	compact?: boolean | undefined;
}) {
	const resource = usePaneResource<SecretsResource>(
		settingsKeys.secrets(gatewayId, workspace),
		() => loadSecrets(workspace),
	);
	const [editor, setEditor] = useState<Editor | undefined>(undefined);
	const [confirming, setConfirming] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const data = resource.data;
	const substitutes = data?.substitutes === true;

	useEffect(() => {
		if (data === null) return;
		onCount(String(secretCount(data.secrets)));
	}, [data, onCount]);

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
				<div className="row secret-actions" style={{ gap: 5, flexWrap: "wrap" }}>
					<span style={{ color: "var(--err)", fontSize: 12 }}>Forget {secret.name}?</span>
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
				</div>
			);
		}
		return (
			<div className="row secret-actions" style={{ gap: 5, flexWrap: "wrap" }}>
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
			</div>
		);
	};

	const renderRow = (
		secret: SecretMeta,
		note: string,
		rowScope: "workspace" | "global",
	): React.ReactNode => {
		const key = eventKey(secret, rowScope);
		const actionScope =
			rowScope === "global" ? "global" : secret.source === "global" ? "global" : "workspace";
		const prefix = rowScope === "global" ? "secret-global" : "secret";
		const showOverride =
			(rowScope === "workspace" && secret.source === "global") ||
			(rowScope === "global" && !overriddenNames.has(secret.name));
		const delivery = secretDeliveryTag(substitutes);
		if (compact) {
			return (
				<article
					key={key}
					className="mcard dense msecret-card"
					data-testid={`${prefix}-row-${secret.name}`}
					data-name={secret.name}
				>
					<div className="msecret-top">
						<div className="info">
							<div className="nm mono">{secret.name}</div>
							{secret.description !== "" ? (
								<div className="mperson-meta">{secret.description}</div>
							) : null}
						</div>
						<Tag>{scopeLabelOf(secret)}</Tag>
						<Tag tone={delivery === "substitute" ? "warn" : "mute"}>{delivery}</Tag>
					</div>
					<div className="msecret-meta">
						<span>{detailOf(secret)}</span>
						<span>· {note}</span>
					</div>
					<div className="msecret-facts">
						<span className="mono msecret-mask" aria-label="Value hidden">
							••••••••
						</span>
						<span className="mperson-meta">
							{secretLocationsLabel(secret, substitutes)}
						</span>
						<span className="mperson-meta">
							{secret.rotatedAt !== "" ? secret.rotatedAt : "—"}
						</span>
						<button
							type="button"
							className="mbtn small"
							onClick={() => {
								void copyText(secret.name);
							}}
							aria-label={`Copy ${secret.name}`}
							data-testid={`${prefix}-copy-${secret.name}`}
						>
							Copy
						</button>
					</div>
					{renderActions(secret, key, actionScope, prefix, showOverride)}
				</article>
			);
		}
		return (
			<Fragment key={key}>
				<tr data-testid={`${prefix}-row-${secret.name}`} data-name={secret.name}>
					<td>
						<div className="mono" style={{ color: "var(--fg)" }}>
							{secret.name}
						</div>
						{secret.description !== "" ? (
							<div className="dim" style={{ fontSize: 11 }}>
								{secret.description}
							</div>
						) : null}
						<div className="dim" style={{ fontSize: 11 }}>
							{detailOf(secret)} · {note}
						</div>
					</td>
					<td>
						<Tag>{scopeLabelOf(secret)}</Tag>
					</td>
					<td>
						<Tag tone={delivery === "substitute" ? "warn" : "mute"}>{delivery}</Tag>
					</td>
					<td className="mono">{secretLocationsLabel(secret, substitutes)}</td>
					<td className="mono">{(secret.hosts ?? []).join(", ") || "—"}</td>
					<td className="mono">
						{secret.rotatedAt === "" ? (
							"—"
						) : secret.rotatedAt.includes("T") ? (
							<>
								<span style={{ display: "block" }}>
									{secret.rotatedAt.slice(0, secret.rotatedAt.indexOf("T"))}
								</span>
								<span style={{ display: "block" }}>
									{secret.rotatedAt.slice(secret.rotatedAt.indexOf("T"))}
								</span>
							</>
						) : (
							secret.rotatedAt
						)}
					</td>
					<td>{renderActions(secret, key, actionScope, prefix, showOverride)}</td>
				</tr>
			</Fragment>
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
		if (compact) {
			return (
				<div
					className="msecret-list"
					data-testid={scope === "workspace" ? "secrets-cards" : "secrets-global-cards"}
				>
					{list.map((secret) => renderRow(secret, noteFor(secret), scope))}
				</div>
			);
		}
		return (
			<div className="card table-card" style={{ padding: 0, marginBottom: 10 }}>
				<table
					className="mtbl"
					data-testid={scope === "workspace" ? "secrets-table" : undefined}
				>
					<thead>
						<tr>
							<th>Name</th>
							<th>Scope</th>
							<th>Delivery</th>
							<th>Locations</th>
							<th>Hosts</th>
							<th>Rotated</th>
							<th style={{ width: 150 }} />
						</tr>
					</thead>
					<tbody>{list.map((secret) => renderRow(secret, noteFor(secret), scope))}</tbody>
				</table>
			</div>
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
				<div className="dim" style={{ fontSize: 12, marginBottom: 10 }}>
					What {workspace}'s commands may use. A value set here replaces a global entry
					with the same name.
				</div>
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

				<h3 className="card-h">Global</h3>
				<div className="dim" style={{ fontSize: 12, marginBottom: 10 }}>
					Every workspace may use these. A workspace value with the same name wins there.
				</div>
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
									: `rotate:${editor.scope}:${editor.secret.name}`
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
	if (editor.kind === "override" || editor.kind === "rotate") {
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
	const rotating = editor.kind === "rotate";
	const overriding = editor.kind === "override";
	const source = editor.kind === "override" ? "workspace" : editor.scope;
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
	const validName = rotating || overriding || validSecretName(name);
	const hostsList = splitSecretHosts(hosts);
	const valid =
		value !== "" &&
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
			value,
			hosts: hostsList,
			substitution,
			...(substitutes ? { placeholder, format: format.trim() } : {}),
			allowEnv,
		};
		void onSubmit(async () => {
			await desktopBridge().putSecret(workspace, scope, body);
		});
	};

	const title = rotating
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
		? "The value stays on the host and is substituted only for the hosts and locations you choose. A secret with no hosts cannot be delivered on this engine."
		: "This engine puts the value in the sandbox environment, where a command can read it.";

	return (
		<form
			className="card"
			style={{ marginTop: 16 }}
			onSubmit={submit}
			noValidate
			data-testid={rotating ? `secret-rotate-form-${editor.secret.name}` : "secret-form"}
		>
			<h3 className="card-h">{title}</h3>
			<div className="dim" style={{ fontSize: 12, marginBottom: 10 }}>
				{intro}
			</div>
			{rotating ? null : (
				<>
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
									setName(normaliseSecretNameInput(event.target.value))
								}
								data-testid="secret-name"
							/>
							<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
								The environment variable a command uses. Uppercase letters, digits,
								and underscores.
							</div>
						</div>
					</div>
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
					placeholder="the value is never shown again"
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
							<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
								Comma-separated. No scheme or path; a leading * is a wildcard.
								{substitutes && hostsList.length === 0
									? " This engine needs at least one host to deliver the value."
									: ""}
							</div>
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
					{substitutes ? (
						<>
							<div className="frow">
								<label className="field-label" htmlFor="secret-placeholder-input">
									placeholder
								</label>
								<div style={{ flex: 1 }}>
									<input
										id="secret-placeholder-input"
										className="gw-input mono"
										value={placeholder}
										placeholder={
											name === "" ? "$ACORND_<NAME>" : `$ACORND_${name}`
										}
										autoComplete="off"
										autoCapitalize="off"
										autoCorrect="off"
										spellCheck={false}
										aria-label="Placeholder"
										onChange={(event) => setPlaceholder(event.target.value)}
										disabled={busy}
										data-testid="secret-placeholder"
									/>
									<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
										Empty uses{" "}
										{name === "" ? "$ACORND_<NAME>" : `$ACORND_${name}`}.
									</div>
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
									<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
										Suggestion only; never enforced.
									</div>
								</div>
							</div>
						</>
					) : null}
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
							<div className="dim" style={{ fontSize: 11, marginTop: 4 }}>
								Only matters on an engine that puts the value in the sandbox; a
								proxy never puts the value in the sandbox.
							</div>
						</div>
					</div>
				</>
			)}
			<div className="dim" style={{ fontSize: 11, marginTop: 10 }}>
				{delivery}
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
			<div className="row" style={{ marginTop: 12 }}>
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
								: "Save secret"}
				</Button>
				<Button
					className="btn-sm"
					onClick={onCancel}
					disabled={busy}
					data-testid={
						rotating ? `secret-rotate-cancel-${editor.secret.name}` : "secret-cancel"
					}
				>
					Cancel
				</Button>
			</div>
		</form>
	);
}
