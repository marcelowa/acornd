import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { desktopBridge } from "../bridge";
import { usePasskeysAvailable } from "../usePasskeysAvailable";
import {
	cancelStepUp,
	stepUpSnapshot,
	submitStepUp,
	submitStepUpPasskey,
	subscribeStepUp,
} from "../stepUp";
import { Button } from "./primitives";

export function StepUpDialog() {
	const state = useSyncExternalStore(subscribeStepUp, stepUpSnapshot);
	const passkeysAvailable = usePasskeysAvailable();
	const [password, setPassword] = useState("");
	const [compact, setCompact] = useState(() => desktopBridge().layoutMode() === "compact");
	const [touch, setTouch] = useState(false);
	const input = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!state.open) return;
		setPassword("");
		let alive = true;
		setCompact(desktopBridge().layoutMode() === "compact");
		void desktopBridge()
			.inputCapabilities()
			.then(
				(value) => {
					if (alive) setTouch(value.touch || value.pointer === "coarse");
				},
				() => undefined,
			);
		return () => {
			alive = false;
		};
	}, [state.open]);

	useEffect(() => {
		if (state.open) input.current?.focus();
	}, [state.open]);

	useEffect(() => {
		if (!state.open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			if (!state.busy) cancelStepUp();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [state.open, state.busy]);

	if (!state.open) return null;
	const showPasskey = state.passkey && passkeysAvailable;

	const cancel = (): void => {
		if (state.busy) return;
		cancelStepUp();
	};

	return (
		<>
			<div className="scrim pdlg-scrim" onClick={cancel} />
			<div
				className={`pdlg stepup-dlg${compact ? " pdlg-sheet" : ""}${touch ? " stepup-touch" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-labelledby="step-up-title"
				data-testid="step-up-dialog"
			>
				<div className="pdlg-head">
					<span id="step-up-title">Confirm it&apos;s you</span>
				</div>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (password !== "" && !state.busy) void submitStepUp(password);
					}}
					noValidate
				>
					<div className="pdlg-body">
						<div className="dim">
							{showPasskey
								? "This action needs a recent sign-in. Enter your password or use a passkey."
								: "This action needs a recent sign-in. Enter your password to continue."}
						</div>
						<div className="ob-field">
							<label htmlFor="step-up-password">Password</label>
							<input
								ref={input}
								id="step-up-password"
								className="gw-input"
								type="password"
								value={password}
								onChange={(event) => setPassword(event.target.value)}
								autoComplete="current-password"
								disabled={state.busy}
								data-testid="step-up-password"
							/>
						</div>
						{showPasskey ? (
							<Button
								type="button"
								className="stepup-passkey"
								disabled={state.busy}
								onClick={() => void submitStepUpPasskey()}
								data-testid="step-up-passkey"
							>
								{state.busy ? "Waiting for passkey…" : "Use a passkey instead"}
							</Button>
						) : null}
						{state.error !== undefined ? (
							<div
								className="ob-err"
								role="alert"
								dir="auto"
								data-testid="step-up-error"
							>
								{state.error}
							</div>
						) : null}
					</div>
					<div className="pdlg-foot">
						<Button
							type="button"
							onClick={cancel}
							disabled={state.busy}
							data-testid="step-up-cancel"
						>
							Cancel
						</Button>
						<Button
							variant="primary"
							type="submit"
							disabled={state.busy || password === ""}
							data-testid="step-up-submit"
						>
							{state.busy ? "Confirming…" : "Confirm"}
						</Button>
					</div>
				</form>
			</div>
		</>
	);
}
