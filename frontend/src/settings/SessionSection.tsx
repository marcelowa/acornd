import { useCallback, useEffect, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { SessionInfo } from "../bridge";
import { activeGateway, useGatewayStore } from "../gateways";
import { Button } from "../components/primitives";

function whoLine(session: SessionInfo): string {
	if (!session.signedIn) return "This browser is not signed in.";
	if (session.email !== "") return `Signed in as ${session.email}.`;
	if (session.owner !== "")
		return `Signed in with the install token. This install belongs to ${session.owner}.`;
	return "Signed in with the install token.";
}

export function SessionSection() {
	const store = useGatewayStore();
	const gateway = activeGateway(store);
	const web = desktopBridge().kind === "web";
	const address = web
		? typeof window === "undefined"
			? ""
			: window.location.origin
		: (gateway?.address ?? "");
	const gatewayEmail = gateway?.email ?? "";
	const gatewayConnected = gateway?.state === "connected";
	const [session, setSession] = useState<SessionInfo | undefined>(undefined);
	const [failure, setFailure] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setSession(undefined);
		setFailure(undefined);
		if (address === "") return;
		void desktopBridge()
			.probeGateway(address)
			.then(
				(next) => {
					if (cancelled) return;
					if (web) {
						setSession(next);
						return;
					}
					const email = next.email !== "" ? next.email : gatewayEmail;
					setSession({
						...next,
						email,
						signedIn: next.signedIn || gatewayConnected || email !== "",
					});
				},
				(caught: unknown) => {
					if (!cancelled) setFailure(errorSentence(caught));
				},
			);
		return () => {
			cancelled = true;
		};
	}, [address, web, gatewayEmail, gatewayConnected]);

	const signOutNow = useCallback((): void => {
		if (busy) return;
		setBusy(true);
		setFailure(undefined);
		void desktopBridge()
			.signOut()
			.then(
				() => {
					if (desktopBridge().kind === "web") {
						window.dispatchEvent(new Event("acornd:session-changed"));
					} else {
						setSession((current) =>
							current === undefined
								? current
								: { ...current, signedIn: false, email: "" },
						);
					}
					setBusy(false);
				},
				(caught: unknown) => {
					setBusy(false);
					setFailure(errorSentence(caught));
				},
			);
	}, [busy]);

	const line =
		session === undefined
			? failure === undefined
				? "Checking who this browser is…"
				: undefined
			: whoLine(session);

	return (
		<div className="card" data-testid="settings-session">
			<h3 className="card-h">This browser</h3>
			{line === undefined ? null : (
				<div className="dim" style={{ fontSize: 12 }}>
					{line}
				</div>
			)}
			<div className="row" style={{ marginTop: 10 }}>
				<Button
					className="btn-sm"
					disabled={busy || session?.signedIn !== true}
					onClick={signOutNow}
					data-testid="settings-sign-out"
				>
					{busy ? "Signing out…" : "Sign out"}
				</Button>
			</div>
			{failure === undefined ? null : (
				<div
					className="dim"
					role="alert"
					style={{ color: "var(--err)", fontSize: 12, marginTop: 6 }}
					data-testid="settings-session-error"
				>
					{failure}
				</div>
			)}
		</div>
	);
}
