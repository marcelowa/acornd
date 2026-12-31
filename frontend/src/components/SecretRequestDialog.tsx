import { useCallback, useEffect, useState } from "react";
import type { SecretAnswerInput } from "../bridge";
import type { WireSecretEvent } from "../wire";
import { Button, Tag } from "./primitives";
import { SecretInput } from "./SecretInput";

export interface SecretRequestDialogProps {
	request?: WireSecretEvent | undefined;
	substitutes?: boolean;
	/** Only the install's admin may save a secret for every workspace. */
	admin?: boolean;
	/** Where this card stands when a conversation has more than one request waiting. */
	position?: { index: number; count: number; onNext: () => void } | undefined;
	onAnswer: (requestId: string, input: SecretAnswerInput) => Promise<void>;
	onCancel: (requestId: string) => Promise<void>;
}

/**
 * The open conversation's waiting requests, one card at a time. The card stays on the request
 * being typed into until it is answered, cancelled or passed over with Next.
 */
export function SecretRequestQueue({
	requests,
	...card
}: Omit<SecretRequestDialogProps, "request" | "position"> & {
	requests: readonly WireSecretEvent[];
}) {
	const [shown, setShown] = useState<string | undefined>(undefined);
	const index = Math.max(
		0,
		requests.findIndex((item) => item.requestId === shown),
	);
	const request = requests[index];
	useEffect(() => {
		setShown(request?.requestId);
	}, [request?.requestId]);
	const onNext = (): void => {
		setShown(requests[(index + 1) % requests.length]?.requestId);
	};
	return (
		<SecretRequestDialog
			{...card}
			request={request}
			position={requests.length > 1 ? { index, count: requests.length, onNext } : undefined}
		/>
	);
}

/**
 * The agent asked for a secret. The card is the only place the value is typed: it posts to
 * the gateway, which writes the vault, and the tool waiting on the other side learns only
 * whether it was set. A value typed into the composer instead would be in the transcript.
 */
export function SecretRequestDialog({
	request,
	substitutes = false,
	admin = true,
	position,
	onAnswer,
	onCancel,
}: SecretRequestDialogProps) {
	if (request === undefined) return null;
	return (
		<SecretRequestCard
			key={request.requestId}
			request={request}
			substitutes={substitutes}
			admin={admin}
			position={position}
			onAnswer={onAnswer}
			onCancel={onCancel}
		/>
	);
}

function SecretRequestCard({
	request,
	substitutes,
	admin,
	position,
	onAnswer,
	onCancel,
}: {
	request: WireSecretEvent;
	substitutes: boolean;
	admin: boolean;
	position: SecretRequestDialogProps["position"];
	onAnswer: SecretRequestDialogProps["onAnswer"];
	onCancel: SecretRequestDialogProps["onCancel"];
}) {
	const existing = request.existing === true;
	const [description, setDescription] = useState(request.description ?? "");
	const [value, setValue] = useState("");
	const [hosts, setHosts] = useState((request.hosts ?? []).join(", "));
	const [scope, setScope] = useState<"workspace" | "global">("workspace");
	const [substitution, setSubstitution] = useState(
		request.substitution ?? { headers: true, query: false, body: false },
	);
	const [placeholder, setPlaceholder] = useState(substitutes ? (request.placeholder ?? "") : "");
	const [format, setFormat] = useState(substitutes ? (request.format ?? "") : "");
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string | undefined>(undefined);

	const hostList = hosts
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) => host !== "");
	const locations = (["headers", "query", "body"] as const).filter(
		(location) => substitution[location],
	);
	const valid =
		(value !== "" || existing) &&
		description.trim() !== "" &&
		locations.length > 0 &&
		(!substitutes || hostList.length > 0);
	const destination = substitutes
		? [
				...(hostList.length > 0 ? [hostList.join(", ")] : []),
				...(locations.length > 0 ? [locations.join(", ")] : []),
			].join(" · ")
		: "sandbox environment";
	const defaultPlaceholder = `$MSB_${request.name ?? "NAME"}`;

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
				substitution,
				...(substitutes ? { placeholder, format: format.trim() } : {}),
			});
		} catch (error) {
			setFailure(error instanceof Error ? error.message : String(error));
		} finally {
			setSaving(false);
		}
	};

	const cancel = useCallback(async (): Promise<void> => {
		try {
			await onCancel(request.requestId);
		} catch (error) {
			setFailure(error instanceof Error ? error.message : String(error));
		}
	}, [onCancel, request.requestId]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			void cancel();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [cancel]);

	const engineCopy = substitutes
		? "The value stays on the host and is substituted only for these hosts and locations."
		: "The value enters this sandbox's environment, where a command can read it.";

	return (
		<>
			<div className="scrim" onClick={() => void cancel()} />
			<div
				className="compact-dlg secret-dlg"
				role="dialog"
				aria-modal="true"
				aria-label={`Set ${request.name ?? "a secret"}`}
				data-testid="secret-request-dialog"
			>
				<h2 className="compact-head secret-head">
					<span className="secret-head-title">Set {request.name ?? "a secret"}</span>
					{request.queued === true ? <Tag>queued</Tag> : null}
					{position === undefined ? null : (
						<>
							<span className="secret-head-count">
								{position.index + 1} of {position.count}
							</span>
							<Button type="button" className="btn-sm" onClick={position.onNext}>
								Next
							</Button>
						</>
					)}
				</h2>
				<div className="compact-body">
					<p className="secret-note">
						The agent needs this to run a command. The value goes straight to the vault;
						it will not appear in this conversation or to the model.
					</p>
					<form
						onSubmit={(event) => {
							event.preventDefault();
							void answer();
						}}
						noValidate
					>
						<div className="secret-field">
							<label htmlFor="secret-request-description">what it is for</label>
							<input
								id="secret-request-description"
								className="gw-input"
								value={description}
								placeholder="A read-only token for the release script"
								autoComplete="off"
								autoCapitalize="off"
								autoCorrect="off"
								data-1p-ignore="true"
								data-bwignore="true"
								data-lpignore="true"
								data-form-type="other"
								aria-label="Secret description"
								data-testid="secret-request-description"
								onChange={(event) => setDescription(event.target.value)}
							/>
						</div>
						<div className="secret-field">
							<label htmlFor="secret-request-value">value</label>
							<SecretInput
								id="secret-request-value"
								inputSize="sm"
								value={value}
								placeholder={
									existing
										? "leave blank to keep the stored value"
										: "the value is never shown again"
								}
								aria-label="Secret value"
								data-testid="secret-request-value"
								onChange={(event) => setValue(event.target.value)}
							/>
						</div>
						<div className="secret-field">
							<label htmlFor="secret-request-hosts">
								allowed hosts{substitutes ? " (required)" : ""}
							</label>
							<input
								id="secret-request-hosts"
								className="gw-input"
								value={hosts}
								placeholder="api.github.com, *.example.org"
								autoComplete="off"
								autoCapitalize="off"
								autoCorrect="off"
								spellCheck={false}
								data-1p-ignore="true"
								data-bwignore="true"
								data-lpignore="true"
								data-form-type="other"
								aria-label="Allowed hosts"
								data-testid="secret-request-hosts"
								onChange={(event) => setHosts(event.target.value)}
							/>
						</div>
						<div className="secret-field">
							<span className="secret-label">substitute in</span>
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
											data-testid={`secret-request-sub-${location}`}
										/>
										<span>{location}</span>
									</label>
								))}
							</div>
						</div>
						{substitution.query || substitution.body ? (
							<p
								className="secret-note"
								style={{ color: "var(--warn)" }}
								data-testid="secret-query-body-warning"
							>
								Query and body values can appear in upstream logs, browser history,
								or caches.
							</p>
						) : null}
						<div className="secret-field">
							<span className="secret-label">destination</span>
							<span
								className="mono"
								style={{ fontSize: 12 }}
								data-testid="secret-request-destination"
							>
								{destination}
							</span>
						</div>
						{substitutes ? (
							<>
								<div className="secret-field">
									<label htmlFor="secret-request-placeholder">placeholder</label>
									<input
										id="secret-request-placeholder"
										className="gw-input mono"
										value={placeholder}
										placeholder={defaultPlaceholder}
										autoComplete="off"
										autoCapitalize="off"
										autoCorrect="off"
										spellCheck={false}
										data-1p-ignore="true"
										data-bwignore="true"
										data-lpignore="true"
										data-form-type="other"
										aria-label="Placeholder"
										data-testid="secret-request-placeholder"
										onChange={(event) => setPlaceholder(event.target.value)}
									/>
								</div>
								<div className="secret-field">
									<label htmlFor="secret-request-format">format hint</label>
									<input
										id="secret-request-format"
										className="gw-input"
										value={format}
										placeholder="9-digit ID number"
										autoComplete="off"
										autoCapitalize="off"
										autoCorrect="off"
										data-1p-ignore="true"
										data-bwignore="true"
										data-lpignore="true"
										data-form-type="other"
										aria-label="Format hint"
										data-testid="secret-request-format"
										onChange={(event) => setFormat(event.target.value)}
									/>
								</div>
							</>
						) : null}
						<div className="secret-field">
							<span className="secret-label">where</span>
							<div className="secret-scope" role="group" aria-label="Secret scope">
								<button
									type="button"
									className={`btn btn-sm${scope === "workspace" ? " on" : ""}`}
									aria-pressed={scope === "workspace"}
									onClick={() => setScope("workspace")}
								>
									This workspace
								</button>
								{admin ? (
									<button
										type="button"
										className={`btn btn-sm${scope === "global" ? " on" : ""}`}
										aria-pressed={scope === "global"}
										onClick={() => setScope("global")}
									>
										Every workspace
									</button>
								) : null}
							</div>
							{scope === "global" ? (
								<p className="secret-note">
									Every workspace will be able to use it.
								</p>
							) : null}
						</div>
						<p className="secret-note">
							{engineCopy}
							{substitutes && hostList.length === 0
								? " A secret with no hosts cannot be used on this engine."
								: ""}
							{locations.length === 0 ? " Choose at least one location." : ""}
						</p>
						{failure === undefined ? null : (
							<p className="secret-error" role="alert">
								{failure}
							</p>
						)}
						<div className="secret-foot">
							<Button type="button" onClick={() => void cancel()}>
								Not now
							</Button>
							<Button type="submit" variant="primary" disabled={!valid || saving}>
								{saving ? "Saving…" : "Save secret"}
							</Button>
						</div>
					</form>
				</div>
			</div>
		</>
	);
}
