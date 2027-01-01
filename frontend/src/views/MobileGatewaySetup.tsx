import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { errorSentence } from "../bridge";
import { closeTopCloser } from "../backStack";
import {
	gatewayHost,
	gatewayLabel,
	gatewayStartUrl,
	normalizeGatewayOrigin,
	openSavedGateway,
	probeMobileGateway,
	readSavedGateways,
	type SavedGateway,
	type SavedGateways,
} from "../mobileGateway";
import { installFocusedFieldVisibility } from "../lib/keyboard";
import { useThemePreference } from "../preferences";
import { Button } from "../components/primitives";
import { listenNativeBack } from "../tauriNative";
import { MobileGateways } from "./MobileGateways";

type StartupPhase =
	| { kind: "checking" }
	| { kind: "setup" }
	| { kind: "opening"; label: string }
	| { kind: "unreachable"; gateway: SavedGateway; firstConnect: boolean }
	| { kind: "list" };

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

function activeOf(saved: SavedGateways): SavedGateway | undefined {
	return saved.gateways.find((gateway) => gateway.origin === saved.active);
}

function openGatewayUrl(url: string): void {
	window.location.replace(url);
}

/** Bundled mobile start page: opens the active gateway when it answers and probes a newly entered
 * one before saving it, otherwise shows a local loading or error state. It also shows the saved
 * gateways, on its own or when a gateway page asks for them with `#gateways` (ADR 0048).
 * Navigation and the saved-list read stay out of the Android page-load callback so the main thread
 * never waits on a native plugin call. */
export function MobileGatewaySetup({
	navigate = openGatewayUrl,
}: { navigate?: ((url: string) => void) | undefined } = {}) {
	useThemePreference();
	const [phase, setPhase] = useState<StartupPhase>({ kind: "checking" });
	const [saved, setSaved] = useState<SavedGateways>({ gateways: [], active: null });
	const [address, setAddress] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const navigateRef = useRef(navigate);
	navigateRef.current = navigate;
	/** The gateway whose page asked for the list: that page is one history entry back. */
	const askedByRef = useRef<string | null>(null);
	/** Set by the list when its check of the active gateway got no answer. */
	const activeDownRef = useRef(false);

	/** Probe a saved gateway, then go to it: its start page, unless `go` says otherwise. */
	const openSaved = useCallback(
		async (gateway: SavedGateway, go?: () => void, signal?: AbortSignal): Promise<void> => {
			setPhase({ kind: "opening", label: gatewayLabel(gateway) });
			const reachable = await probeMobileGateway(gateway.origin, undefined, signal);
			if (signal?.aborted === true) return;
			if (!reachable) setPhase({ kind: "unreachable", gateway, firstConnect: false });
			else if (go !== undefined) go();
			else navigateRef.current(gatewayStartUrl(gateway.origin));
		},
		[],
	);

	const openFirst = async (origin: string): Promise<void> => {
		const reachable = await probeMobileGateway(origin);
		if (!reachable) {
			setBusy(false);
			setPhase({
				kind: "unreachable",
				gateway: { origin, name: "" },
				firstConnect: true,
			});
			return;
		}
		try {
			await openSavedGateway(origin);
		} catch (caught) {
			setBusy(false);
			setPhase({ kind: "setup" });
			setError(errorSentence(caught));
		}
	};

	const leaveList = (): void => {
		const active = activeOf(saved);
		if (active === undefined) return;
		// Going back returns to the screen the person left, not to the start of that gateway.
		const goBack = askedByRef.current === active.origin && window.history.length > 1;
		// A probe first would put "Connecting to…" between Back and that screen. It is only worth
		// it for a gateway the list found down: going back there loads a browser error page.
		if (goBack && !activeDownRef.current) window.history.back();
		else void openSaved(active, goBack ? () => window.history.back() : undefined);
	};

	const nativeBackRef = useRef(() => {});
	nativeBackRef.current = () => {
		if (!closeTopCloser() && phase.kind === "list") leaveList();
	};

	// The Connect sheet's fields must stay above the keyboard here as they do in the console.
	useEffect(() => installFocusedFieldVisibility(), []);

	useEffect(() => {
		let disposed = false;
		let dispose: (() => void) | undefined;
		void listenNativeBack(() => nativeBackRef.current()).then(
			(cleanup) => {
				if (disposed) cleanup();
				else dispose = cleanup;
			},
			// A browser preview has no native back.
			() => undefined,
		);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, []);

	useEffect(() => {
		let alive = true;
		const controller = new AbortController();
		void (async () => {
			let list: SavedGateways;
			try {
				list = await readSavedGateways();
			} catch (caught) {
				if (!alive) return;
				console.error("acornd: could not read the saved gateways", caught);
				setError(`Could not read the saved gateways: ${errorSentence(caught)}`);
				setPhase({ kind: "setup" });
				return;
			}
			if (!alive) return;
			setSaved(list);
			const active = activeOf(list);
			const asked = window.location.hash === "#gateways";
			if (asked) askedByRef.current = list.active;
			if (list.gateways.length === 0) setPhase({ kind: "setup" });
			else if (asked || active === undefined) setPhase({ kind: "list" });
			else await openSaved(active, undefined, controller.signal);
		})();
		return () => {
			alive = false;
			controller.abort();
		};
	}, [openSaved]);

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
		await openFirst(parsed.origin);
	};

	const retry = (): void => {
		if (phase.kind !== "unreachable") return;
		const { gateway, firstConnect } = phase;
		if (!firstConnect) {
			void openSaved(gateway);
			return;
		}
		setPhase({ kind: "opening", label: gatewayLabel(gateway) });
		void openFirst(gateway.origin);
	};

	/** Off the unreachable screen without forgetting anything. */
	const chooseAnother = (): void => {
		setAddress("");
		setError(null);
		setBusy(false);
		setPhase({ kind: saved.gateways.length > 0 ? "list" : "setup" });
	};

	if (phase.kind === "list") {
		return (
			<MobileGateways
				saved={saved}
				onSaved={(next) => {
					setSaved(next);
					if (next.gateways.length === 0) setPhase({ kind: "setup" });
				}}
				onLeave={leaveList}
				activeDownRef={activeDownRef}
			/>
		);
	}

	if (phase.kind === "checking" || phase.kind === "opening") {
		return (
			<div className="compact compact-onboarding" data-testid="mobile-gateway-opening">
				<div className="ob-page">
					<div className="ob">
						<Brand />
						<h1>Opening acornd</h1>
						<div className="ob-meta">
							{phase.kind === "opening"
								? `Connecting to ${phase.label}…`
								: "Checking this device…"}
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (phase.kind === "unreachable") {
		const { origin } = phase.gateway;
		return (
			<div className="compact compact-onboarding" data-testid="mobile-gateway-unreachable">
				<div className="ob-page">
					<div className="ob">
						<Brand />
						<h1>Can&apos;t reach the gateway</h1>
						<div className="ob-meta">{gatewayHost(origin)}</div>
						<div
							className="ob-err"
							role="alert"
							dir="auto"
							data-testid="mobile-gateway-unreachable-error"
						>
							{`Could not reach ${origin}. Check the connection, then try again.`}
						</div>
						<Button
							variant="primary"
							className="ob-btn"
							onClick={retry}
							data-testid="mobile-gateway-retry"
						>
							Try again
						</Button>
						<Button
							className="ob-btn"
							onClick={chooseAnother}
							data-testid="mobile-gateway-change"
						>
							{saved.gateways.length > 0 ? "Gateways" : "Change gateway"}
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
