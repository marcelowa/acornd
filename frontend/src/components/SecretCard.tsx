import { useId, useState } from "react";
import type { SecretAnswerInput, SecretRemoveInput } from "../bridge";
import { restartLabel } from "../lib/restartLabel";
import type { AnsweredSecret } from "../pendingSecrets";
import type { WireSecretEvent } from "../wire";
import { Button, Dot, Tag } from "./primitives";
import { SecretInput } from "./SecretInput";

export interface SecretCardActions {
	substitutes?: boolean | undefined;
	/** Only the install's admin may save a secret for every workspace. */
	admin?: boolean | undefined;
	onAnswer: (requestId: string, input: SecretAnswerInput | SecretRemoveInput) => Promise<void>;
	onCancel: (requestId: string) => Promise<void>;
	/**
	 * Typed, unsaved values by request id. In memory only, so a card that is taken off screen (the
	 * phone's session list, another session) comes back as it was left.
	 */
	typed?: Map<string, string> | undefined;
}

const LOCATIONS = ["headers", "query", "body"] as const;

/** Keeps password managers and keyboards from filling or rewriting a secret's metadata. */
const noFill = {
	autoComplete: "off",
	autoCapitalize: "off",
	autoCorrect: "off",
	spellCheck: false,
	"data-1p-ignore": "true",
	"data-bwignore": "true",
	"data-lpignore": "true",
	"data-form-type": "other",
} as const;

const OUTCOMES: Record<AnsweredSecret["outcome"], string> = {
	saved: "Saved",
	cancelled: "Cancelled",
	active: "Active",
	used: "Used",
	unused: "Not used",
	removed: "Removed",
	kept: "Kept",
};

const IDLE: readonly AnsweredSecret["outcome"][] = ["cancelled", "unused", "kept"];

/** What stays of an answered request. */
export function SecretAnswered({
	name,
	outcome,
	oneTime = false,
}: {
	name: string;
	outcome: AnsweredSecret["outcome"];
	oneTime?: boolean | undefined;
}) {
	return (
		<div className="tool secret-card" data-testid="secret-answered" dir="ltr">
			<div className="tool-head">
				<Dot tone={IDLE.includes(outcome) ? "idle" : "ok"} />
				<span className="cmd">secret</span>
				<span className="args">{name}</span>
				<span className="spacer" />
				{oneTime ? <Tag>one-time</Tag> : null}
				<span className="secret-card-outcome">{OUTCOMES[outcome]}</span>
			</div>
		</div>
	);
}

/** The request's card: a value to type, or a removal to confirm. */
export function SecretCard(props: SecretCardActions & { request: WireSecretEvent }) {
	return props.request.action === "remove" ? (
		<SecretRemoveCard {...props} />
	) : (
		<SecretSetCard {...props} />
	);
}

/**
 * The agent asked to remove a stored secret. Nothing is deleted until a person presses Remove
 * here.
 */
function SecretRemoveCard({
	request,
	admin = true,
	onAnswer,
	onCancel,
}: SecretCardActions & { request: WireSecretEvent }) {
	const name = request.name ?? "a secret";
	const global = request.scope === "global";
	const reveals = request.revealsGlobal === true;
	const blocked = global && !admin;
	const restart = request.restartKind;
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | undefined>(undefined);

	const run = async (action: () => Promise<void>): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setFailure(undefined);
		try {
			await action();
		} catch (error) {
			setFailure(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section
			className={`tool live secret-card${name.length > 24 ? " long-name" : ""}`}
			data-testid="secret-remove-card"
			data-secret-request={request.requestId}
			aria-label={`Remove ${name}?`}
			dir="ltr"
		>
			<div className="tool-head">
				<Dot tone="warn" />
				<span className="cmd">secret</span>
				<span className="args">{name}</span>
				<span className="spacer" />
				{restart === undefined ? null : <Tag tone="warn">restart required</Tag>}
			</div>
			<div className="secret-card-body">
				<span className="secret-card-text">Remove {name}?</span>
				<p className="secret-note">
					{global
						? "Global value · every workspace"
						: reveals
							? "This workspace's value · the global value will apply here again"
							: "This workspace's value"}
				</p>
				{reveals ? null : (
					<p className="secret-error">Commands will lose access to this secret.</p>
				)}
				{restart === undefined ? null : (
					<p className="secret-note">{restartLabel(restart)}</p>
				)}
				{blocked ? (
					<p className="secret-note">Only the admin can remove a global secret.</p>
				) : null}
				{failure === undefined ? null : (
					<p className="secret-error" role="alert">
						{failure}
					</p>
				)}
				<div className="secret-card-foot">
					<Button
						type="button"
						disabled={busy}
						onClick={() => void run(() => onCancel(request.requestId))}
					>
						Keep
					</Button>
					<Button
						type="button"
						className="danger-outline"
						disabled={busy || blocked}
						onClick={() =>
							void run(() => onAnswer(request.requestId, { action: "remove" }))
						}
					>
						Remove
					</Button>
				</div>
			</div>
		</section>
	);
}

/**
 * The agent asked for a secret, and this card in the transcript is where it is answered. It is the
 * only place the value is typed: it posts to the gateway, which writes the vault. A value typed
 * into the composer instead would be in the transcript.
 */
function SecretSetCard({
	request,
	substitutes = false,
	admin = true,
	onAnswer,
	onCancel,
	typed,
}: SecretCardActions & { request: WireSecretEvent }) {
	const id = useId();
	const name = request.name ?? "a secret";
	const existing = request.existing === true;
	// Never stored, so it has no scope to choose.
	const oneTime = request.oneTime === true;
	const defaultPlaceholder = `$ACORND_${request.name ?? "NAME"}`;
	const [description, setDescription] = useState(request.description ?? "");
	const [value, setValue] = useState(() => typed?.get(request.requestId) ?? "");
	const [hosts, setHosts] = useState((request.hosts ?? []).join(", "));
	const [scope, setScope] = useState<"workspace" | "global">("workspace");
	const [substitution, setSubstitution] = useState(
		request.substitution ?? { headers: true, query: false, body: false },
	);
	const [placeholder, setPlaceholder] = useState(substitutes ? (request.placeholder ?? "") : "");
	const [format, setFormat] = useState(substitutes ? (request.format ?? "") : "");
	// Open when the agent suggests something a person should look at before saving.
	const [optionsOpen, setOptionsOpen] = useState(
		() =>
			!substitution.headers ||
			substitution.query ||
			substitution.body ||
			(placeholder !== "" && placeholder !== defaultPlaceholder) ||
			format !== "",
	);
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string | undefined>(undefined);

	const hostList = hosts
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) => host !== "");
	const noLocation = substitutes && !LOCATIONS.some((location) => substitution[location]);
	const valid =
		(value !== "" || existing) &&
		description.trim() !== "" &&
		!noLocation &&
		(!substitutes || hostList.length > 0);

	const fail = (error: unknown): void => {
		setFailure(error instanceof Error ? error.message : String(error));
	};
	const answer = async (): Promise<void> => {
		if (!valid || saving) return;
		setSaving(true);
		setFailure(undefined);
		try {
			await onAnswer(request.requestId, {
				value,
				description: description.trim(),
				hosts: hostList,
				scope,
				// Without the proxy nobody sees the locations, so a suggestion is not saved.
				substitution: substitutes
					? substitution
					: { headers: true, query: false, body: false },
				...(substitutes ? { placeholder, format: format.trim() } : {}),
			});
		} catch (error) {
			fail(error);
		} finally {
			setSaving(false);
		}
	};
	const cancel = async (): Promise<void> => {
		try {
			await onCancel(request.requestId);
		} catch (error) {
			fail(error);
		}
	};

	return (
		<form
			className={`tool live secret-card${name.length > 24 ? " long-name" : ""}`}
			data-testid="secret-request-card"
			data-secret-request={request.requestId}
			aria-label={`Set ${name}`}
			data-one-time={oneTime ? "true" : undefined}
			dir="ltr"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void answer();
			}}
		>
			<div className="tool-head">
				<Dot tone="warn" />
				<span className="cmd">secret</span>
				<span className="args">{name}</span>
				<span className="spacer" />
				{oneTime ? <Tag tone="warn">one-time</Tag> : null}
				<Tag tone="warn">Needs a secret</Tag>
			</div>
			<div className="secret-card-body">
				<div className="secret-field">
					<label htmlFor={`${id}-value`}>value for {name}</label>
					<div className="secret-card-entry">
						<SecretInput
							id={`${id}-value`}
							value={value}
							placeholder={existing ? "blank keeps the stored value" : undefined}
							aria-label="Secret value"
							data-testid="secret-request-value"
							onChange={(event) => {
								setValue(event.target.value);
								typed?.set(request.requestId, event.target.value);
							}}
						/>
						<Button type="submit" variant="primary" disabled={!valid || saving}>
							{oneTime
								? saving
									? "Sending…"
									: "Use once"
								: saving
									? "Saving…"
									: "Save secret"}
						</Button>
					</div>
				</div>
				{(request.description ?? "") === "" ? (
					<div className="secret-field">
						<label htmlFor={`${id}-description`}>what it is for</label>
						<input
							{...noFill}
							id={`${id}-description`}
							className="gw-input"
							value={description}
							data-testid="secret-request-description"
							onChange={(event) => setDescription(event.target.value)}
						/>
					</div>
				) : (
					<div className="secret-field">
						<span className="secret-label">what it is for</span>
						<span
							className="secret-card-text"
							dir="auto"
							data-testid="secret-request-description"
						>
							{description}
						</span>
					</div>
				)}
				<div className="secret-field">
					<label htmlFor={`${id}-hosts`}>
						allowed hosts{substitutes ? " (required)" : ""}
					</label>
					<textarea
						{...noFill}
						id={`${id}-hosts`}
						className="gw-input mono secret-card-area"
						rows={1}
						value={hosts}
						data-testid="secret-request-hosts"
						onChange={(event) => setHosts(event.target.value)}
						onKeyDown={(event) => {
							if (event.key !== "Enter") return;
							event.preventDefault();
							void answer();
						}}
					/>
					{substitutes && hostList.length === 0 ? (
						<p className="secret-note">
							A secret with no hosts cannot be used on this engine.
						</p>
					) : null}
				</div>
				{substitutes ? null : (
					<div className="secret-field">
						<span className="secret-label">destination</span>
						<span className="secret-card-text" data-testid="secret-request-destination">
							sandbox environment
						</span>
						<p className="secret-note">Commands can read this value.</p>
					</div>
				)}
				{oneTime ? null : (
					<div className="secret-field">
						<span className="secret-label">where</span>
						{admin ? (
							<div className="secret-scope" role="group" aria-label="Secret scope">
								{(["workspace", "global"] as const).map((option) => (
									<button
										type="button"
										key={option}
										className={`btn btn-sm${scope === option ? " on" : ""}`}
										aria-pressed={scope === option}
										onClick={() => setScope(option)}
									>
										{option === "workspace"
											? "This workspace"
											: "Every workspace"}
									</button>
								))}
							</div>
						) : (
							<span className="secret-card-text">This workspace</span>
						)}
						{scope === "global" ? (
							<p className="secret-note">Every workspace will be able to use it.</p>
						) : null}
					</div>
				)}
				{substitutes ? (
					<details
						className="secret-card-options"
						open={optionsOpen || noLocation}
						onToggle={(event) => setOptionsOpen(event.currentTarget.open)}
					>
						<summary>Options</summary>
						<div className="secret-card-option-fields">
							<div className="secret-field">
								<span className="secret-label">substitute in</span>
								<div
									className="secret-card-checks"
									role="group"
									aria-label="Substitution locations"
								>
									{LOCATIONS.map((location) => (
										<label key={location}>
											<input
												type="checkbox"
												checked={substitution[location]}
												data-testid={`secret-request-sub-${location}`}
												onChange={(event) =>
													setSubstitution((current) => ({
														...current,
														[location]: event.target.checked,
													}))
												}
											/>
											{location}
										</label>
									))}
								</div>
							</div>
							<div className="secret-field">
								<label htmlFor={`${id}-placeholder`}>placeholder</label>
								<input
									{...noFill}
									id={`${id}-placeholder`}
									className="gw-input mono"
									value={placeholder}
									placeholder={defaultPlaceholder}
									data-testid="secret-request-placeholder"
									onChange={(event) => setPlaceholder(event.target.value)}
								/>
							</div>
							<div className="secret-field">
								<label htmlFor={`${id}-format`}>format hint</label>
								<input
									{...noFill}
									id={`${id}-format`}
									className="gw-input"
									value={format}
									data-testid="secret-request-format"
									onChange={(event) => setFormat(event.target.value)}
								/>
							</div>
						</div>
					</details>
				) : null}
				{noLocation ? <p className="secret-note">Choose at least one location.</p> : null}
				{substitutes && (substitution.query || substitution.body) ? (
					<p
						className="secret-note secret-card-warn"
						data-testid="secret-query-body-warning"
					>
						Query and body values can appear in upstream logs, browser history, or
						caches.
					</p>
				) : null}
				{failure === undefined ? null : (
					<p className="secret-error" role="alert">
						{failure}
					</p>
				)}
				<div className="secret-card-foot">
					<Button type="button" onClick={() => void cancel()}>
						Cancel request
					</Button>
				</div>
			</div>
		</form>
	);
}
