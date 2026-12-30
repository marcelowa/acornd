import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type {
	DesktopHandoffInfo,
	DesktopHandoffStatus,
	InputCapabilities,
	LayoutMode,
	SessionInfo,
} from "../bridge";
import { defaultInputCapabilities } from "../capabilities";
import { desktopHandoffRequestFromFragment, linkTokenFromLocation } from "../onboardingData";
import { usePasskeysAvailable } from "../usePasskeysAvailable";
import { Button } from "../components/primitives";

type GateState = "busy" | "setup" | "signin" | "app";
type LinkPage = "invite" | "reset";
type GatePage = "setup" | LinkPage | "desktop" | "console";

function gateStateOf(session: SessionInfo | undefined): GateState {
	if (session === undefined) return "busy";
	if (session.setup) return "setup";
	if (!session.signedIn) return "signin";
	return "app";
}

function gatePageOf(pathname: string): GatePage {
	const path = pathname.replace(/\/+$/, "") || "/";
	if (path === "/setup" || path.startsWith("/setup/")) return "setup";
	if (path === "/invite" || path.startsWith("/invite/")) return "invite";
	if (path === "/reset" || path.startsWith("/reset/")) return "reset";
	if (path === "/desktop/connect" || path.startsWith("/desktop/connect/")) return "desktop";
	return "console";
}

function clearTokenFromAddress(goHome: boolean): void {
	if (goHome) {
		window.history.replaceState({}, "", "/");
		return;
	}
	const url = new URL(window.location.href);
	url.searchParams.delete("code");
	url.hash = "";
	const search = url.searchParams.toString();
	window.history.replaceState({}, "", `${url.pathname}${search === "" ? "" : `?${search}`}`);
}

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

function GateFrame({
	layout,
	touch,
	testId,
	children,
}: {
	layout: LayoutMode;
	touch: boolean;
	testId: string;
	children: ReactNode;
}) {
	// In a mobile app that keeps the gateway list (ADR 0048), signing in here is not the only way
	// on: switching to a gateway you are signed out of must not strand you on it.
	const openList = desktopBridge().gateways.openList;
	useEffect(() => {
		if (openList === undefined) return;
		let disposed = false;
		let dispose: (() => void) | undefined;
		void desktopBridge()
			.onBack(() => void openList())
			.then(
				(cleanup) => {
					if (disposed) cleanup();
					else dispose = cleanup;
				},
				() => undefined,
			);
		return () => {
			disposed = true;
			dispose?.();
		};
	}, [openList]);
	const page = (
		<div className={`ob-page${touch ? " touch-targets" : ""}`} data-testid={testId}>
			{openList === undefined ? (
				children
			) : (
				// The page lays its children out in a row, so the link needs a column of its own.
				<div className="ob">
					{children}
					<div className="ob-alt">
						<button type="button" className="ob-toggle" onClick={() => void openList()}>
							Gateways
						</button>
					</div>
				</div>
			)}
		</div>
	);
	return layout === "compact" ? <div className="compact compact-onboarding">{page}</div> : page;
}

function passkeySetupOptions(
	password: string,
	passkeyName: string,
): { password?: string; passkeyName?: string } {
	const name = passkeyName.trim();
	return {
		...(password === "" ? {} : { password }),
		...(name === "" ? {} : { passkeyName: name }),
	};
}

function PasskeySetupFields({
	prefix,
	available,
	checked,
	name,
	disabled,
	onCheckedChange,
	onNameChange,
}: {
	prefix: string;
	available: boolean;
	checked: boolean;
	name: string;
	disabled: boolean;
	onCheckedChange: (checked: boolean) => void;
	onNameChange: (name: string) => void;
}): ReactNode {
	if (!available) return null;
	return (
		<>
			<label className="ob-check">
				<input
					type="checkbox"
					checked={checked}
					onChange={(event) => onCheckedChange(event.target.checked)}
					disabled={disabled}
					data-testid={`${prefix}-passkey`}
				/>
				<span>Add a passkey</span>
			</label>
			<div className="ob-meta">
				Use a passkey on this device. It needs HTTPS or localhost.
			</div>
			{checked ? (
				<div className="ob-field">
					<label htmlFor={`${prefix}-passkey-name`}>Passkey name</label>
					<input
						id={`${prefix}-passkey-name`}
						className="ob-input"
						value={name}
						placeholder="This laptop"
						onChange={(event) => onNameChange(event.target.value)}
						autoComplete="off"
						disabled={disabled}
						data-testid={`${prefix}-passkey-name`}
					/>
				</div>
			) : null}
		</>
	);
}

function DesktopHandoffPanel({ requestId, email }: { requestId: string | null; email: string }) {
	const [info, setInfo] = useState<DesktopHandoffInfo | undefined>(undefined);
	const [outcome, setOutcome] = useState<DesktopHandoffStatus | undefined>(undefined);
	const [failure, setFailure] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState<"approve" | "cancel" | null>(null);

	useEffect(() => {
		if (requestId === null) {
			setFailure(
				"This desktop sign-in link is missing its request. Start again from the desktop app.",
			);
			return;
		}
		let alive = true;
		void desktopBridge()
			.desktopHandoffInfo(requestId)
			.then(
				(next) => {
					if (!alive) return;
					setInfo(next);
					if (next.status !== "pending") setOutcome(next.status);
				},
				(caught: unknown) => {
					if (alive) setFailure(errorSentence(caught));
				},
			);
		return () => {
			alive = false;
		};
	}, [requestId]);

	const decide = async (decision: "approve" | "cancel"): Promise<void> => {
		if (busy !== null || requestId === null) return;
		setBusy(decision);
		setFailure(undefined);
		try {
			const result = await desktopBridge().desktopHandoffDecision(requestId, decision);
			setOutcome(result.status);
			window.history.replaceState(
				{},
				"",
				`${window.location.pathname}${window.location.search}`,
			);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusy(null);
		}
	};

	return (
		<div className="ob">
			<Brand />
			<h1>Connect desktop app</h1>
			{outcome === "approved" ? (
				<div className="ob-meta" role="status" data-testid="desktop-handoff-result">
					Approved. Return to the desktop app to finish signing in. You can close this
					tab.
				</div>
			) : outcome === "cancelled" ? (
				<div className="ob-meta" role="status" data-testid="desktop-handoff-result">
					Cancelled. No desktop session was created.
				</div>
			) : (
				<>
					{failure !== undefined ? (
						<div
							className="ob-err"
							role="alert"
							data-testid="desktop-handoff-error"
							dir="auto"
						>
							{failure}
						</div>
					) : null}
					{info !== undefined ? (
						<>
							<div className="ob-meta">
								Gateway{" "}
								<span className="mono" data-testid="desktop-handoff-gateway">
									{window.location.host}
								</span>
							</div>
							<div className="ob-meta">
								Desktop app{" "}
								<strong data-testid="desktop-handoff-device">{info.label}</strong>
							</div>
							<div className="ob-meta">
								Signed in as{" "}
								<span data-testid="desktop-handoff-account">{email}</span>.
							</div>
							<div className="ob-meta">
								Approve only if you started this sign-in from that desktop app. The
								request expires in a few minutes.
							</div>
							<div className="ob-foot" style={{ marginTop: 0 }}>
								<Button
									type="button"
									onClick={() => void decide("cancel")}
									disabled={busy !== null}
									data-testid="desktop-handoff-cancel"
								>
									{busy === "cancel" ? "Cancelling…" : "Cancel"}
								</Button>
								<span className="spacer" />
								<Button
									variant="primary"
									type="button"
									onClick={() => void decide("approve")}
									disabled={busy !== null}
									data-testid="desktop-handoff-approve"
								>
									{busy === "approve" ? "Approving…" : "Approve"}
								</Button>
							</div>
						</>
					) : failure === undefined ? (
						<div className="ob-meta">Checking this sign-in request…</div>
					) : null}
				</>
			)}
		</div>
	);
}

export function WebSessionGate({ children }: { children: ReactNode }): ReactNode {
	const page = gatePageOf(window.location.pathname);
	const [desktopRequestId] = useState<string | null>(() =>
		page === "desktop" ? desktopHandoffRequestFromFragment(window.location.hash) : null,
	);
	const [session, setSession] = useState<SessionInfo | undefined>(undefined);
	const [failure, setFailure] = useState<string | undefined>(undefined);
	const [busyAction, setBusyAction] = useState<string | null>(null);
	const busy = busyAction !== null;
	const passkeysAvailable = usePasskeysAvailable();
	const [usePasskey, setUsePasskey] = useState(false);
	const [passkeyName, setPasskeyName] = useState("");
	const [claimCode, setClaimCode] = useState(() =>
		page === "setup" ? linkTokenFromLocation(window.location.search, window.location.hash) : "",
	);
	const [linkToken, setLinkToken] = useState(() =>
		page === "invite" || page === "reset"
			? linkTokenFromLocation(window.location.search, window.location.hash)
			: "",
	);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");
	const [linkPassword, setLinkPassword] = useState("");
	const [showToken, setShowToken] = useState(false);
	const [secret, setSecret] = useState("");
	const [layout, setLayout] = useState<LayoutMode>(() => desktopBridge().layoutMode());
	const [input, setInput] = useState<InputCapabilities>(() =>
		defaultInputCapabilities(desktopBridge().kind === "web" ? "web" : "desktop"),
	);
	const touch = input.touch || input.pointer === "coarse";

	useEffect(() => {
		let alive = true;
		const bridge = desktopBridge();
		void bridge.inputCapabilities().then(
			(next) => {
				if (alive) setInput(next);
			},
			() => undefined,
		);
		const offLayout = bridge.onLayoutChange((mode) => {
			if (alive) setLayout(mode);
		});
		const offInput = bridge.onInputCapabilitiesChange((next) => {
			if (alive) setInput(next);
		});
		return () => {
			alive = false;
			offLayout();
			offInput();
		};
	}, []);

	const refresh = useCallback(async (): Promise<void> => {
		try {
			const next = await desktopBridge().probeGateway(window.location.origin);
			setSession(next);
			setFailure(undefined);
		} catch (caught) {
			setFailure(errorSentence(caught));
			setSession({
				setup: false,
				email: "",
				signedIn: false,
				verified: false,
			});
		}
	}, []);

	useEffect(() => {
		let alive = true;
		let dispose: (() => void) | undefined;
		void desktopBridge()
			.probeGateway(window.location.origin)
			.then(
				(next) => {
					if (alive) setSession(next);
				},
				(caught: unknown) => {
					if (!alive) return;
					setFailure(errorSentence(caught));
					setSession({
						setup: false,
						email: "",
						signedIn: false,
						verified: false,
					});
				},
			);
		void desktopBridge()
			.onSessionLost(() => {
				if (!alive) return;
				setBusyAction(null);
				setSession({
					setup: false,
					email: "",
					signedIn: false,
					verified: false,
				});
				setFailure("Your session ended. Sign in again.");
			})
			.then(
				(cleanup) => {
					if (!alive) {
						cleanup();
						return;
					}
					dispose = cleanup;
				},
				() => undefined,
			);
		const onChanged = (): void => {
			if (alive) void refresh();
		};
		window.addEventListener("acornd:session-changed", onChanged);
		return () => {
			alive = false;
			dispose?.();
			window.removeEventListener("acornd:session-changed", onChanged);
		};
	}, [refresh]);

	const claim = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusyAction("claim");
		setFailure(undefined);
		try {
			const bridge = desktopBridge();
			const info =
				usePasskey && passkeysAvailable
					? await bridge.claimGatewayPasskey(
							window.location.origin,
							claimCode.trim(),
							email.trim(),
							name.trim(),
							passkeySetupOptions(password, passkeyName),
						)
					: await bridge.claimGateway(
							window.location.origin,
							claimCode.trim(),
							email.trim(),
							name.trim(),
							password,
						);
			clearTokenFromAddress(false);
			let next: SessionInfo;
			try {
				next = await desktopBridge().probeGateway(window.location.origin);
			} catch {
				next = {
					setup: false,
					email: info.email,
					signedIn: true,
					verified: true,
				};
			}
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusyAction(null);
		}
	};

	const redeem = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusyAction("redeem");
		setFailure(undefined);
		try {
			const bridge = desktopBridge();
			const next =
				usePasskey && passkeysAvailable
					? await bridge.redeemLinkPasskey(linkToken.trim(), {
							...(linkPassword === "" ? {} : { password: linkPassword }),
							...(passkeyName.trim() === ""
								? {}
								: { passkeyName: passkeyName.trim() }),
						})
					: await bridge.redeemLink(linkToken.trim(), linkPassword);
			clearTokenFromAddress(true);
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusyAction(null);
		}
	};

	const signInPassword = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusyAction("password");
		setFailure(undefined);
		try {
			const next = await desktopBridge().signInPassword(email.trim(), password);
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusyAction(null);
		}
	};

	const signInPasskey = async (): Promise<void> => {
		if (busy) return;
		setBusyAction("passkey");
		setFailure(undefined);
		try {
			const next = await desktopBridge().signInPasskey();
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusyAction(null);
		}
	};

	const signInToken = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusyAction("token");
		setFailure(undefined);
		try {
			const next = await desktopBridge().signInToken(secret.trim());
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusyAction(null);
		}
	};

	if (page === "invite" || page === "reset") {
		const inviting = page === "invite";
		return (
			<GateFrame layout={layout} touch={touch} testId="web-session-gate">
				<form className="ob" onSubmit={(event) => void redeem(event)} noValidate>
					<Brand />
					<h1>{inviting ? "Accept your invite" : "Reset your password"}</h1>
					<div className="ob-meta">
						{inviting
							? "Set a password to finish joining this install."
							: "Set a new password for your account."}
					</div>
					<div className="ob-field">
						<label htmlFor={`web-${page}-code`}>
							{inviting ? "Invite code" : "Reset code"}
						</label>
						<input
							id={`web-${page}-code`}
							className="ob-input mono"
							dir="ltr"
							value={linkToken}
							placeholder="ABCD-EFGH-JKMN-PQRS"
							onChange={(event) => {
								setLinkToken(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="off"
							spellCheck={false}
							disabled={busy}
							data-testid={`web-${page}-code`}
						/>
					</div>
					<div className="ob-field">
						<label htmlFor={`web-${page}-password`}>Password</label>
						<input
							id={`web-${page}-password`}
							className="ob-input"
							type="password"
							value={linkPassword}
							onChange={(event) => {
								setLinkPassword(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="new-password"
							disabled={busy}
							data-testid={`web-${page}-password`}
						/>
					</div>
					<div className="ob-meta">
						{usePasskey && passkeysAvailable
							? "Optional when you add a passkey. 12 to 256 characters when set."
							: "12 to 256 characters. A passphrase works."}
					</div>
					<PasskeySetupFields
						prefix={`web-${page}`}
						available={passkeysAvailable}
						checked={usePasskey}
						name={passkeyName}
						disabled={busy}
						onCheckedChange={(checked) => {
							setUsePasskey(checked);
							setFailure(undefined);
						}}
						onNameChange={(value) => {
							setPasskeyName(value);
							setFailure(undefined);
						}}
					/>
					{failure !== undefined ? (
						<div
							className="ob-err"
							role="alert"
							data-testid="web-session-error"
							dir="auto"
						>
							{failure}
						</div>
					) : null}
					<Button
						variant="primary"
						type="submit"
						className="ob-btn"
						disabled={busy}
						data-testid={`web-${page}-submit`}
					>
						{busy
							? inviting
								? "Joining…"
								: "Resetting…"
							: usePasskey && passkeysAvailable
								? inviting
									? "Join with passkey"
									: "Reset with passkey"
								: inviting
									? "Join"
									: "Reset password"}
					</Button>
				</form>
			</GateFrame>
		);
	}

	const state = gateStateOf(session);

	if (state === "app") {
		if (page === "desktop") {
			return (
				<GateFrame layout={layout} touch={touch} testId="desktop-handoff">
					<DesktopHandoffPanel
						requestId={desktopRequestId}
						email={session?.email ?? ""}
					/>
				</GateFrame>
			);
		}
		return children;
	}
	if (state === "busy") {
		return (
			<GateFrame layout={layout} touch={touch} testId="web-session-loading">
				<div className="ob">
					<Brand />
					<h1>One moment</h1>
					<div className="ob-meta">Checking who this browser is.</div>
				</div>
			</GateFrame>
		);
	}
	if (state === "setup") {
		return (
			<GateFrame layout={layout} touch={touch} testId="web-session-gate">
				<form className="ob" onSubmit={(event) => void claim(event)} noValidate>
					<Brand />
					<h1>Claim this install</h1>
					<div className="ob-meta">
						Nobody owns this install yet. Add your name and email to become the owner.
					</div>
					<div className="ob-field">
						<label htmlFor="web-claim-code">Setup code</label>
						<input
							id="web-claim-code"
							className="ob-input mono"
							dir="ltr"
							value={claimCode}
							placeholder="ABCD-EFGH-JKMN-PQRS"
							onChange={(event) => {
								setClaimCode(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="off"
							spellCheck={false}
							disabled={busy}
							data-testid="web-claim-code"
						/>
					</div>
					<div className="ob-field">
						<label htmlFor="web-claim-email">Admin email</label>
						<input
							id="web-claim-email"
							className="ob-input"
							type="email"
							dir="ltr"
							value={email}
							placeholder="you@example.com"
							onChange={(event) => {
								setEmail(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="email"
							spellCheck={false}
							disabled={busy}
							data-testid="web-claim-email"
						/>
					</div>
					<div className="ob-field">
						<label htmlFor="web-claim-name">Name</label>
						<input
							id="web-claim-name"
							className="ob-input"
							value={name}
							onChange={(event) => {
								setName(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="name"
							disabled={busy}
							data-testid="web-claim-name"
						/>
					</div>
					<div className="ob-field">
						<label htmlFor="web-claim-password">Password</label>
						<input
							id="web-claim-password"
							className="ob-input"
							type="password"
							value={password}
							onChange={(event) => {
								setPassword(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="new-password"
							disabled={busy}
							data-testid="web-claim-password"
						/>
					</div>
					<div className="ob-meta">
						{usePasskey && passkeysAvailable
							? "Optional when you add a passkey. 12 to 256 characters when set."
							: "12 to 256 characters. A passphrase works."}
					</div>
					<PasskeySetupFields
						prefix="web-claim"
						available={passkeysAvailable}
						checked={usePasskey}
						name={passkeyName}
						disabled={busy}
						onCheckedChange={(checked) => {
							setUsePasskey(checked);
							setFailure(undefined);
						}}
						onNameChange={(value) => {
							setPasskeyName(value);
							setFailure(undefined);
						}}
					/>
					<div className="ob-meta">
						<code>acornd start</code> prints the setup code;{" "}
						<code>acornd setup-code</code> prints it again.
					</div>
					{failure !== undefined ? (
						<div
							className="ob-err"
							role="alert"
							data-testid="web-session-error"
							dir="auto"
						>
							{failure}
						</div>
					) : null}
					<Button
						variant="primary"
						type="submit"
						className="ob-btn"
						disabled={busy}
						data-testid="web-claim-submit"
					>
						{busy
							? "Claiming…"
							: usePasskey && passkeysAvailable
								? "Claim with passkey"
								: "Claim"}
					</Button>
				</form>
			</GateFrame>
		);
	}
	return (
		<GateFrame layout={layout} touch={touch} testId="web-session-gate">
			<div className="ob">
				<Brand />
				<h1>{page === "desktop" ? "Sign in to connect your desktop" : "Sign in"}</h1>
				<div className="ob-meta">
					{page === "desktop"
						? "Sign in with a passkey or password to approve the desktop app."
						: "Sign in with your email and password."}
				</div>
				{failure !== undefined ? (
					<div className="ob-err" role="alert" data-testid="web-session-error" dir="auto">
						{failure}
					</div>
				) : null}
				<form
					className="ob-form"
					onSubmit={(event) => void signInPassword(event)}
					noValidate
				>
					<div className="ob-field">
						<label htmlFor="web-sign-in-email">Email</label>
						<input
							id="web-sign-in-email"
							className="ob-input"
							type="email"
							dir="ltr"
							value={email}
							placeholder="you@example.com"
							onChange={(event) => {
								setEmail(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="username"
							spellCheck={false}
							disabled={busy}
							data-testid="web-sign-in-email"
						/>
					</div>
					<div className="ob-field">
						<label htmlFor="web-sign-in-password">Password</label>
						<input
							id="web-sign-in-password"
							className="ob-input"
							type="password"
							value={password}
							onChange={(event) => {
								setPassword(event.target.value);
								setFailure(undefined);
							}}
							autoComplete="current-password"
							disabled={busy}
							data-testid="web-sign-in-password"
						/>
					</div>
					<Button
						variant="primary"
						type="submit"
						className="ob-btn"
						disabled={busy}
						data-testid="web-sign-in-submit"
					>
						{busyAction === "password" ? "Signing in…" : "Sign in"}
					</Button>
				</form>
				{passkeysAvailable ? (
					<Button
						type="button"
						className="ob-btn"
						disabled={busy}
						onClick={() => void signInPasskey()}
						data-testid="web-sign-in-passkey"
					>
						{busyAction === "passkey" ? "Waiting for passkey…" : "Sign in with passkey"}
					</Button>
				) : null}
				<div className="ob-alt">
					<button
						type="button"
						className="ob-toggle"
						aria-expanded={showToken}
						onClick={() => {
							setShowToken((open) => !open);
							setFailure(undefined);
						}}
						data-testid="web-sign-in-token-toggle"
					>
						{showToken ? "Hide install token" : "Install token"}
					</button>
				</div>
				{showToken ? (
					<form
						className="ob-form ob-token"
						onSubmit={(event) => void signInToken(event)}
						noValidate
					>
						<div className="ob-field">
							<label htmlFor="web-sign-in-secret">Install token</label>
							<input
								id="web-sign-in-secret"
								className="ob-input mono"
								type="password"
								dir="ltr"
								value={secret}
								placeholder="Paste the install token"
								onChange={(event) => {
									setSecret(event.target.value);
									setFailure(undefined);
								}}
								autoComplete="off"
								spellCheck={false}
								disabled={busy}
								data-testid="web-sign-in-secret"
							/>
						</div>
						<div className="ob-meta">
							Break-glass admin sign-in. <code>acornd token</code> prints it.
						</div>
						<Button
							variant="primary"
							type="submit"
							className="ob-btn"
							disabled={busy}
							data-testid="web-sign-in-token-submit"
						>
							{busyAction === "token" ? "Signing in…" : "Sign in with token"}
						</Button>
					</form>
				) : null}
			</div>
		</GateFrame>
	);
}
