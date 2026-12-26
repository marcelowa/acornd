import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorSentence } from "../bridge";
import { addGateway } from "../gateways";
import {
	clearSavedMobileGateway,
	gatewayStartUrl,
	normalizeGatewayOrigin,
	probeMobileGateway,
	readSavedMobileGateway,
} from "../mobileGateway";
import { useThemePreference } from "../preferences";
import { Button } from "../components/primitives";

type StartupPhase =
	| { kind: "checking" }
	| { kind: "setup" }
	| { kind: "opening"; origin: string }
	| { kind: "unreachable"; origin: string; message: string; firstConnect: boolean };

function Brand() {
	return (
		<div className="ob-brand">
			<div className="mark" aria-hidden="true">
				a
			</div>
			<span>acornd</span>
		</div>
	);
}

function hostLabel(origin: string): string {
	return new URL(origin).host;
}

function unreachableMessage(origin: string): string {
	return `Could not reach ${origin}. Check the connection, then try again.`;
}

function openGatewayUrl(url: string): void {
	window.location.replace(url);
}

/** Bundled mobile start page: opens the saved gateway when reachable and probes a newly entered
 * gateway before saving, otherwise shows a local loading or error state with Retry and Change
 * gateway. Navigation and the saved-origin read stay out of the Android page-load callback so the
 * main thread never waits on a native plugin call. */
export function MobileGatewaySetup({
	navigate = openGatewayUrl,
}: { navigate?: ((url: string) => void) | undefined } = {}) {
	useThemePreference();
	const [phase, setPhase] = useState<StartupPhase>({ kind: "checking" });
	const [changing, setChanging] = useState(false);
	const [address, setAddress] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const navigateRef = useRef(navigate);
	navigateRef.current = navigate;

	const openCandidate = async (origin: string, firstConnect: boolean): Promise<void> => {
		const reachable = await probeMobileGateway(origin);
		if (!reachable) {
			setBusy(false);
			setPhase({
				kind: "unreachable",
				origin,
				message: unreachableMessage(origin),
				firstConnect,
			});
			return;
		}
		if (!firstConnect) {
			navigateRef.current(gatewayStartUrl(origin));
			return;
		}
		try {
			const result = await addGateway({ name: "", address: origin, token: "" });
			if (!result.ok) {
				setBusy(false);
				setPhase({ kind: "setup" });
				setError(result.error);
			}
		} catch (caught) {
			setBusy(false);
			setPhase({ kind: "setup" });
			setError(errorSentence(caught));
		}
	};

	useEffect(() => {
		let alive = true;
		const controller = new AbortController();
		void (async () => {
			let saved: string | null = null;
			try {
				saved = await readSavedMobileGateway();
			} catch (caught) {
				if (!alive) return;
				console.error("acornd: could not read the saved gateway", caught);
				setError(`Could not read the saved gateway: ${errorSentence(caught)}`);
				setPhase({ kind: "setup" });
				return;
			}
			if (!alive) return;
			if (saved === null) {
				setPhase({ kind: "setup" });
				return;
			}
			setPhase({ kind: "opening", origin: saved });
			const reachable = await probeMobileGateway(saved, undefined, controller.signal);
			if (!alive) return;
			if (reachable) {
				navigateRef.current(gatewayStartUrl(saved));
				return;
			}
			setPhase({
				kind: "unreachable",
				origin: saved,
				message: unreachableMessage(saved),
				firstConnect: false,
			});
		})();
		return () => {
			alive = false;
			controller.abort();
		};
	}, []);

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
		await openCandidate(parsed.origin, true);
	};

	const retry = (): void => {
		if (phase.kind !== "unreachable") return;
		const { origin, firstConnect } = phase;
		setPhase({ kind: "opening", origin });
		void openCandidate(origin, firstConnect);
	};

	const changeGateway = async (): Promise<void> => {
		if (phase.kind !== "unreachable" || changing) return;
		const { origin, firstConnect } = phase;
		setChanging(true);
		try {
			await clearSavedMobileGateway();
			setAddress("");
			setError(null);
			setBusy(false);
			setPhase({ kind: "setup" });
		} catch (caught) {
			setPhase({
				kind: "unreachable",
				origin,
				message: `Could not forget the saved gateway: ${errorSentence(caught)}`,
				firstConnect,
			});
		} finally {
			setChanging(false);
		}
	};

	if (phase.kind === "checking" || phase.kind === "opening") {
		const host = phase.kind === "opening" ? hostLabel(phase.origin) : null;
		return (
			<div className="compact compact-onboarding" data-testid="mobile-gateway-opening">
				<div className="ob-page">
					<div className="ob">
						<Brand />
						<h1>Opening acornd</h1>
						<div className="ob-meta">
							{host === null ? "Checking this device…" : `Connecting to ${host}…`}
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (phase.kind === "unreachable") {
		return (
			<div className="compact compact-onboarding" data-testid="mobile-gateway-unreachable">
				<div className="ob-page">
					<div className="ob">
						<Brand />
						<h1>Can&apos;t reach the gateway</h1>
						<div className="ob-meta">{hostLabel(phase.origin)}</div>
						<div
							className="ob-err"
							role="alert"
							dir="auto"
							data-testid="mobile-gateway-unreachable-error"
						>
							{phase.message}
						</div>
						<Button
							className="ob-btn"
							disabled={changing}
							onClick={retry}
							data-testid="mobile-gateway-retry"
						>
							Try again
						</Button>
						<Button
							variant="primary"
							className="ob-btn"
							disabled={changing}
							onClick={() => void changeGateway()}
							data-testid="mobile-gateway-change"
						>
							{changing ? "Changing…" : "Change gateway"}
						</Button>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="compact compact-onboarding" data-testid="mobile-gateway-setup">
			<div className="ob-page">
				<form className="ob" onSubmit={(event) => void submit(event)} noValidate>
					<Brand />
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
