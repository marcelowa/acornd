import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SessionInfo } from "../bridge";
import { Button } from "../components/primitives";

type GateState = "busy" | "setup" | "signin" | "app";
type LinkPage = "invite" | "reset";
type GatePage = "setup" | LinkPage | "console";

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
	return "console";
}

function tokenFromLocation(): string {
	const rawHash = window.location.hash.replace(/^#/, "");
	let token = "";
	if (rawHash.trim() !== "") {
		try {
			token = decodeURIComponent(rawHash);
		} catch {
			token = rawHash;
		}
	}
	if (token.trim() === "") {
		token = new URLSearchParams(window.location.search).get("code") ?? "";
	}
	return token.trim();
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

export function WebSessionGate({ children }: { children: ReactNode }): ReactNode {
	const page = gatePageOf(window.location.pathname);
	const [session, setSession] = useState<SessionInfo | undefined>(undefined);
	const [failure, setFailure] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState(false);
	const [claimCode, setClaimCode] = useState(() => (page === "setup" ? tokenFromLocation() : ""));
	const [linkToken, setLinkToken] = useState(() =>
		page === "invite" || page === "reset" ? tokenFromLocation() : "",
	);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");
	const [linkPassword, setLinkPassword] = useState("");
	const [secret, setSecret] = useState("");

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
				setBusy(false);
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
		setBusy(true);
		setFailure(undefined);
		try {
			const info = await desktopBridge().claimGateway(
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
			setBusy(false);
		}
	};

	const redeem = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setFailure(undefined);
		try {
			const next = await desktopBridge().redeemLink(linkToken.trim(), linkPassword);
			clearTokenFromAddress(true);
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusy(false);
		}
	};

	const signIn = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setFailure(undefined);
		try {
			const next = await desktopBridge().signIn(secret.trim());
			setSession(next);
		} catch (caught) {
			setFailure(errorSentence(caught));
		} finally {
			setBusy(false);
		}
	};

	if (page === "invite" || page === "reset") {
		const inviting = page === "invite";
		return (
			<div className="ob-page" data-testid="web-session-gate">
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
							: inviting
								? "Join"
								: "Reset password"}
					</Button>
				</form>
			</div>
		);
	}

	const state = gateStateOf(session);

	if (state === "app") return children;
	if (state === "busy") {
		return (
			<div className="ob-page" data-testid="web-session-loading">
				<div className="ob">
					<Brand />
					<h1>One moment</h1>
					<div className="ob-meta">Checking who this browser is.</div>
				</div>
			</div>
		);
	}
	if (state === "setup") {
		return (
			<div className="ob-page" data-testid="web-session-gate">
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
						{busy ? "Claiming…" : "Claim"}
					</Button>
				</form>
			</div>
		);
	}
	return (
		<div className="ob-page" data-testid="web-session-gate">
			<form className="ob" onSubmit={(event) => void signIn(event)} noValidate>
				<Brand />
				<h1>Sign in</h1>
				<div className="ob-meta">This browser is not signed in yet.</div>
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
						autoComplete="current-password"
						spellCheck={false}
						disabled={busy}
						data-testid="web-sign-in-secret"
					/>
				</div>
				<div className="ob-meta">
					<code>acornd token</code> prints the install token.
				</div>
				{failure !== undefined ? (
					<div className="ob-err" role="alert" data-testid="web-session-error" dir="auto">
						{failure}
					</div>
				) : null}
				<Button
					variant="primary"
					type="submit"
					className="ob-btn"
					disabled={busy}
					data-testid="web-sign-in-submit"
				>
					{busy ? "Signing in…" : "Sign in"}
				</Button>
			</form>
		</div>
	);
}
