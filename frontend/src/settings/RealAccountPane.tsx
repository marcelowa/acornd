import { useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import { Button } from "../components/primitives";
import { SessionSection } from "./SessionSection";

function passwordLength(value: string): number {
	return Array.from(value).length;
}

export function RealAccountPane() {
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState<string | null>(null);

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

	return (
		<>
			<div className="pane-h">
				<div className="h">Account</div>
			</div>
			<div className="pane-b">
				<div className="stack">
					<SessionSection />
					<form
						className="card"
						onSubmit={(event) => void submit(event)}
						noValidate
						data-testid="account-password-form"
					>
						<h3 className="card-h">Change password</h3>
						<div className="frow">
							<label className="field-label" htmlFor="account-new-password">
								New password
							</label>
							<input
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
							<input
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
							12 to 256 characters. A passphrase works, and no symbols are required.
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
				</div>
			</div>
		</>
	);
}
