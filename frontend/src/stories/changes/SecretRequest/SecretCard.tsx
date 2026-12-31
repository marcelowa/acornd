import { useState } from "react";
import { Button, Dot, Tag } from "../../../components/primitives";
import { SecretInput } from "../../../components/SecretInput";

export interface SecretCardRequest {
	requestId: string;
	name: string;
	description: string;
	hosts: string[];
	/** Set once the request is answered; the card is then one line. */
	outcome?: "saved" | "cancelled" | undefined;
}

const LOCATIONS = ["headers", "query", "body"] as const;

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

/** Proposed: the secret request as a transcript card, in the shape of a tool block. */
export function SecretCard({
	request,
	admin,
	optionsOpen = false,
}: {
	request: SecretCardRequest;
	admin: boolean;
	optionsOpen?: boolean | undefined;
}) {
	const [outcome, setOutcome] = useState(request.outcome);
	const [value, setValue] = useState("");
	const [description, setDescription] = useState(request.description);
	const [hosts, setHosts] = useState(request.hosts.join(", "));
	const [scope, setScope] = useState<"workspace" | "global">("workspace");
	const [substitution, setSubstitution] = useState({ headers: true, query: false, body: false });
	const [placeholder, setPlaceholder] = useState("");
	const [format, setFormat] = useState("");
	const id = `secret-card-${request.requestId}`;

	if (outcome !== undefined) {
		return (
			<div className="tool secret-card" data-testid={id}>
				<div className="tool-head">
					<Dot tone={outcome === "saved" ? "ok" : "idle"} />
					<span className="cmd">secret</span>
					<span className="args">{request.name}</span>
					<span className="spacer" />
					<span className="secret-card-outcome">
						{outcome === "saved" ? "Saved" : "Cancelled"}
					</span>
				</div>
			</div>
		);
	}

	const valid = value !== "" && description.trim() !== "" && hosts.trim() !== "";
	return (
		<form
			className={`tool live secret-card${request.name.length > 24 ? " long-name" : ""}`}
			data-testid={id}
			aria-label={`Set ${request.name}`}
			onSubmit={(event) => {
				event.preventDefault();
				setOutcome("saved");
			}}
			noValidate
		>
			<div className="tool-head">
				<Dot tone="warn" />
				<span className="cmd">secret</span>
				<span className="args">{request.name}</span>
				<span className="spacer" />
				<Tag tone="warn">Needs a secret</Tag>
			</div>
			<div className="secret-card-body">
				<div className="secret-field">
					<label htmlFor={`${id}-value`}>value for {request.name}</label>
					<div className="secret-card-entry">
						<SecretInput
							id={`${id}-value`}
							value={value}
							placeholder="the value is never shown again"
							aria-label={`Value for ${request.name}`}
							data-testid={`${id}-value`}
							onChange={(event) => setValue(event.target.value)}
						/>
						<Button type="submit" variant="primary" disabled={!valid}>
							Save secret
						</Button>
					</div>
				</div>
				<div className="secret-field">
					<label htmlFor={`${id}-description`}>what it is for</label>
					<textarea
						{...noFill}
						id={`${id}-description`}
						className="gw-input secret-card-area"
						rows={1}
						value={description}
						onChange={(event) => setDescription(event.target.value)}
					/>
				</div>
				<div className="secret-field">
					<label htmlFor={`${id}-hosts`}>allowed hosts (required)</label>
					<textarea
						{...noFill}
						id={`${id}-hosts`}
						className="gw-input mono secret-card-area"
						rows={1}
						value={hosts}
						onChange={(event) => setHosts(event.target.value)}
					/>
				</div>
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
									{option === "workspace" ? "This workspace" : "Every workspace"}
								</button>
							))}
						</div>
					) : (
						<span className="secret-card-fixed">This workspace</span>
					)}
					{scope === "global" ? (
						<p className="secret-note">Every workspace will be able to use it.</p>
					) : null}
				</div>
				<p className="secret-note">
					The value stays on the host and is substituted only for these hosts and
					locations.
				</p>
				<details className="secret-card-options" open={optionsOpen}>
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
								placeholder={`$MSB_${request.name}`}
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
								onChange={(event) => setFormat(event.target.value)}
							/>
						</div>
					</div>
				</details>
				{substitution.query || substitution.body ? (
					<p className="secret-note secret-card-warn">
						Query and body values can appear in upstream logs, browser history, or
						caches.
					</p>
				) : null}
				<div className="secret-card-foot">
					<Button type="button" onClick={() => setOutcome("cancelled")}>
						Cancel request
					</Button>
				</div>
			</div>
		</form>
	);
}
