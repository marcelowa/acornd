import { useState, type FormEvent } from "react";
import { errorSentence } from "../bridge";
import { addGateway } from "../gateways";
import { normalizeGatewayOrigin } from "../mobileGateway";
import { useThemePreference } from "../preferences";
import { Button } from "../components/primitives";

/** First-run setup on the bundled mobile shell. Saves the https gateway origin, then the Rust
 * shell navigates the main webview to it so the web bridge and browser login take over. */
export function MobileGatewaySetup() {
	useThemePreference();
	const [address, setAddress] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		const parsed = normalizeGatewayOrigin(address);
		if (!parsed.ok) {
			setError(parsed.error);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const result = await addGateway({ name: "", address: parsed.origin, token: "" });
			if (!result.ok) {
				setError(result.error);
				setBusy(false);
			}
		} catch (caught) {
			setError(errorSentence(caught));
			setBusy(false);
		}
	};

	return (
		<div className="compact compact-onboarding" data-testid="mobile-gateway-setup">
			<div className="ob-page">
				<form className="ob" onSubmit={(event) => void submit(event)} noValidate>
					<div className="ob-brand">
						<div className="mark" aria-hidden="true">
							a
						</div>
						<span>acornd</span>
					</div>
					<h1>Connect to an install</h1>
					<div className="ob-field">
						<label htmlFor="mobile-gateway-address">Gateway address</label>
						<input
							id="mobile-gateway-address"
							className="ob-input mono"
							dir="ltr"
							value={address}
							placeholder="https://coding.tailed76ef.ts.net"
							onChange={(event) => {
								setAddress(event.target.value);
								setError(null);
							}}
							autoFocus
							autoComplete="off"
							spellCheck={false}
							disabled={busy}
							data-testid="mobile-gateway-address"
						/>
						{error !== null ? (
							<div className="ob-err" role="alert" data-testid="mobile-gateway-error">
								{error}
							</div>
						) : null}
					</div>
					<Button
						variant="primary"
						type="submit"
						className="ob-btn"
						disabled={busy}
						data-testid="mobile-gateway-submit"
					>
						{busy ? "Opening…" : "Connect"}
					</Button>
				</form>
			</div>
		</div>
	);
}
