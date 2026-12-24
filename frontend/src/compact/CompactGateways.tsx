import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorSentence } from "../bridge";
import { Dot, Tag } from "../components/primitives";
import {
	activeGateway,
	addGateway,
	checkGateway,
	connectInput,
	passkeyConnectInput,
	clearNewGatewayRequest,
	forgetGateway,
	gatewayStateLabel,
	hasNewGatewayRequest,
	switchGateway,
	replaceToken,
	useGatewayStore,
} from "../gateways";
import { BottomSheet } from "./BottomSheet";
import { usePasskeyHandoff } from "../usePasskeyHandoff";

function toneOf(state: string): string {
	if (state === "connected") return "ok";
	if (state === "connecting") return "run";
	if (state === "offline" || state === "unauthorized") return "err";
	return "idle";
}

export function CompactGateways({
	multiGateway,
	addressOnly = false,
}: {
	multiGateway: boolean;
	addressOnly?: boolean;
}) {
	const store = useGatewayStore();
	const [selectedId, setSelectedId] = useState<string | null>(() =>
		hasNewGatewayRequest() ? "new" : (activeGateway(store)?.id ?? null),
	);
	const [connectOpen, setConnectOpen] = useState(() => hasNewGatewayRequest());
	const [name, setName] = useState("");
	const [address, setAddress] = useState("");
	const [method, setMethod] = useState<"password" | "token" | "passkey">("password");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [token, setToken] = useState("");
	const [connectError, setConnectError] = useState<string | null>(null);
	const [connecting, setConnecting] = useState(false);
	const [checking, setChecking] = useState(false);
	const [replacing, setReplacing] = useState(false);
	const [newToken, setNewToken] = useState("");
	const [tokenError, setTokenError] = useState<string | null>(null);
	const [tokenBusy, setTokenBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [forgetting, setForgetting] = useState(false);
	const requestRef = useRef(0);
	const passkey = usePasskeyHandoff((id) => {
		setName("");
		setAddress("");
		setSelectedId(id);
		setConnectOpen(false);
	});
	const formBusy = connecting || passkey.busy;
	const shownError = connectError ?? passkey.error;

	useEffect(() => {
		clearNewGatewayRequest();
	}, []);

	useEffect(() => {
		if (selectedId !== null && store.gateways.some((gateway) => gateway.id === selectedId)) {
			return;
		}
		if (selectedId === "new") return;
		setSelectedId(activeGateway(store)?.id ?? store.gateways[0]?.id ?? null);
	}, [selectedId, store]);

	const current =
		selectedId === null ? undefined : store.gateways.find((item) => item.id === selectedId);

	const resetDetail = (): void => {
		setReplacing(false);
		setNewToken("");
		setTokenError(null);
		setActionError(null);
	};

	const submitConnect = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (formBusy) return;
		if (method === "passkey") {
			const prepared = passkeyConnectInput({ name, address });
			if (!prepared.ok) {
				setConnectError(prepared.error);
				return;
			}
			setConnectError(null);
			passkey.clearError();
			await passkey.start(prepared.input);
			return;
		}
		const prepared = connectInput({
			name,
			address,
			method,
			email,
			password,
			token,
			addressOnly,
		});
		if (!prepared.ok) {
			setConnectError(prepared.error);
			return;
		}
		setConnecting(true);
		setConnectError(null);
		try {
			const result = await addGateway(prepared.input);
			if (!result.ok) {
				setConnectError(result.error);
				return;
			}
			setName("");
			setAddress("");
			setEmail("");
			setPassword("");
			setToken("");
			setSelectedId(result.id);
			setConnectOpen(false);
		} catch (caught) {
			setConnectError(errorSentence(caught));
		} finally {
			setConnecting(false);
		}
	};

	const check = async (id: string): Promise<void> => {
		if (checking) return;
		setChecking(true);
		setActionError(null);
		try {
			await checkGateway(id);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			setChecking(false);
		}
	};

	const saveToken = async (id: string): Promise<void> => {
		if (tokenBusy) return;
		setTokenBusy(true);
		setTokenError(null);
		const request = ++requestRef.current;
		try {
			const result = await replaceToken(id, newToken);
			if (request !== requestRef.current) return;
			if (!result.ok) {
				setTokenError(result.error);
				return;
			}
			setReplacing(false);
			setNewToken("");
		} catch (caught) {
			if (request !== requestRef.current) return;
			setTokenError(errorSentence(caught));
		} finally {
			if (request === requestRef.current) setTokenBusy(false);
		}
	};

	const forget = async (id: string): Promise<void> => {
		if (forgetting || store.gateways.length <= 1) return;
		setForgetting(true);
		setActionError(null);
		try {
			await forgetGateway(id);
			setSelectedId(null);
		} catch (caught) {
			setActionError(errorSentence(caught));
		} finally {
			setForgetting(false);
		}
	};

	return (
		<>
			<div className="mscroll plain compact-gateways" data-testid="gateways">
				<div className="mpad" style={{ paddingTop: 4 }}>
					<div className="msearch" style={{ height: 36 }}>
						<span>Saved gateways</span>
					</div>
				</div>
				<div style={{ padding: "4px 6px 0" }}>
					{store.gateways.map((gateway) => (
						<button
							type="button"
							key={gateway.id}
							className={`msrow${selectedId === gateway.id ? " sel" : ""}`}
							onClick={() => {
								setSelectedId(gateway.id);
								resetDetail();
							}}
							data-testid={`gateway-row-${gateway.id}`}
						>
							<span className="st">
								<span className="nm">{gateway.name}</span>
								<span className="sub">{gateway.address}</span>
							</span>
							{gateway.state === "connected" ? (
								<Tag tone="ok">active</Tag>
							) : (
								<Tag
									tone={
										gateway.state === "offline" ||
										gateway.state === "unauthorized"
											? "warn"
											: "mute"
									}
								>
									{gatewayStateLabel(gateway.state) || "saved"}
								</Tag>
							)}
						</button>
					))}
				</div>
				{actionError !== null ? (
					<div className="mstrip err" role="alert" data-testid="gateway-action-error">
						<span className="dot err" />
						<div className="txt">
							<span>{actionError}</span>
						</div>
						<button
							type="button"
							className="mbtn small"
							onClick={() => setActionError(null)}
						>
							Dismiss
						</button>
					</div>
				) : null}
				{current !== undefined ? (
					<div className="mcard compact" style={{ marginTop: 10 }}>
						<div className="mcard-h">{current.name}</div>
						<div className="mfield stack">
							<span className="lab">Address</span>
							<span className="val" data-testid="gateway-detail-address">
								{current.address}
							</span>
						</div>
						<div className="mfield">
							<span className="lab">Signed in</span>
							<span className="val">{current.email ?? "—"}</span>
						</div>
						{multiGateway && !addressOnly ? (
							<>
								<div className="mfield">
									<span className="lab">Token</span>
									<span className="end">
										<span className="val">stored</span>
										<button
											type="button"
											className="mbtn small"
											onClick={() => {
												setReplacing((value) => !value);
												setNewToken("");
												setTokenError(null);
											}}
											data-testid="gateway-replace-token"
										>
											Replace token…
										</button>
									</span>
								</div>
								{replacing ? (
									<div className="mfield col">
										<input
											className="minput-box mono"
											type="password"
											placeholder="New token"
											aria-label="New token"
											value={newToken}
											onChange={(event) => setNewToken(event.target.value)}
											data-testid="gateway-new-token"
										/>
										<div className="rowline" style={{ gap: 6 }}>
											<button
												type="button"
												className="mbtn small primary"
												disabled={tokenBusy || newToken.trim() === ""}
												onClick={() => void saveToken(current.id)}
												data-testid="gateway-save-token"
											>
												Save token
											</button>
											<button
												type="button"
												className="mbtn small"
												onClick={() => setReplacing(false)}
											>
												Cancel
											</button>
										</div>
										{tokenError !== null ? (
											<span
												className="merr"
												role="alert"
												data-testid="gateway-token-error"
											>
												{tokenError}
											</span>
										) : null}
									</div>
								) : null}
							</>
						) : null}
						<div className="mfield">
							<span className="lab">Connection</span>
							<span className="end">
								<Dot tone={toneOf(current.state)} />
								<span className="val">
									{gatewayStateLabel(current.state) || "saved"}
								</span>
								{multiGateway ? (
									<button
										type="button"
										className="mbtn small"
										disabled={checking}
										onClick={() => void check(current.id)}
										data-testid="gateway-check"
									>
										{checking ? "Checking…" : "Check"}
									</button>
								) : null}
							</span>
						</div>
						{multiGateway && current.id !== store.activeId ? (
							<div className="mfield">
								<button
									type="button"
									className="mbtn small primary"
									onClick={() => {
										clearNewGatewayRequest();
										switchGateway(current.id);
									}}
									data-testid="gateway-switch"
								>
									Switch
								</button>
							</div>
						) : null}
						{multiGateway && !addressOnly ? (
							<div className="mfield">
								<button
									type="button"
									className="mbtn small danger"
									disabled={forgetting || store.gateways.length <= 1}
									onClick={() => void forget(current.id)}
									data-testid="gateway-forget"
								>
									Forget gateway
								</button>
							</div>
						) : null}
					</div>
				) : null}
				<div className="mclear" />
			</div>
			<footer className="mfooter">
				{multiGateway ? (
					<button
						type="button"
						className="mbtn primary wide"
						onClick={() => {
							setConnectOpen(true);
							setConnectError(null);
							passkey.clearError();
						}}
						data-testid="connect-gateway"
					>
						Connect gateway…
					</button>
				) : null}
			</footer>
			{connectOpen ? (
				<BottomSheet
					testId="gateway-connect-sheet"
					title="Connect gateway"
					onClose={() => {
						void passkey.cancel();
						setConnectOpen(false);
						setConnectError(null);
					}}
				>
					<form
						className="msheet-form"
						onSubmit={(event) => void submitConnect(event)}
						noValidate
						data-testid="gateway-form"
					>
						<div className="msheet-field">
							<label htmlFor="gateway-name">Name</label>
							<input
								id="gateway-name"
								className="msheet-input"
								aria-label="Gateway name"
								value={name}
								onChange={(event) => {
									setName(event.target.value);
									passkey.clearError();
								}}
								autoComplete="off"
							/>
						</div>
						<div className="msheet-field">
							<label htmlFor="gateway-address">Address</label>
							<input
								id="gateway-address"
								className="msheet-input mono"
								aria-label="Gateway address"
								dir="ltr"
								value={address}
								onChange={(event) => {
									setAddress(event.target.value);
									setConnectError(null);
									passkey.clearError();
								}}
								autoComplete="off"
								spellCheck={false}
							/>
						</div>
						{addressOnly ? null : (
							<>
								<div className="msheet-field">
									<span className="field-label">Sign in with</span>
									<div
										className="row"
										style={{ gap: 6 }}
										role="group"
										aria-label="Sign-in method"
									>
										<button
											type="button"
											className={`mbtn small${method === "password" ? " primary" : ""}`}
											aria-pressed={method === "password"}
											disabled={formBusy}
											onClick={() => {
												setMethod("password");
												setConnectError(null);
												passkey.clearError();
											}}
											data-testid="gateway-connect-method-password"
										>
											Email and password
										</button>
										<button
											type="button"
											className={`mbtn small${method === "token" ? " primary" : ""}`}
											aria-pressed={method === "token"}
											disabled={formBusy}
											onClick={() => {
												setMethod("token");
												setConnectError(null);
												passkey.clearError();
											}}
											data-testid="gateway-connect-method-token"
										>
											Install token or setup code
										</button>
										<button
											type="button"
											className={`mbtn small${method === "passkey" ? " primary" : ""}`}
											aria-pressed={method === "passkey"}
											disabled={formBusy}
											onClick={() => {
												setMethod("passkey");
												setConnectError(null);
												passkey.clearError();
											}}
											data-testid="gateway-connect-method-passkey"
										>
											Passkey in browser
										</button>
									</div>
								</div>
								{method === "passkey" ? (
									<div className="dim" data-testid="gateway-passkey-note">
										Opens this gateway in your browser to sign in with a
										passkey. Password also works there.
									</div>
								) : method === "password" ? (
									<>
										<div className="msheet-field">
											<label htmlFor="gateway-email">Email</label>
											<input
												id="gateway-email"
												className="msheet-input mono"
												type="email"
												aria-label="Email"
												dir="ltr"
												value={email}
												onChange={(event) => {
													setEmail(event.target.value);
													setConnectError(null);
												}}
												autoComplete="username"
												spellCheck={false}
												data-testid="gateway-connect-email"
											/>
										</div>
										<div className="msheet-field">
											<label htmlFor="gateway-password">Password</label>
											<input
												id="gateway-password"
												className="msheet-input"
												type="password"
												aria-label="Password"
												value={password}
												onChange={(event) => {
													setPassword(event.target.value);
													setConnectError(null);
												}}
												autoComplete="current-password"
												data-testid="gateway-connect-password"
											/>
										</div>
									</>
								) : (
									<div className="msheet-field">
										<label htmlFor="gateway-token">Token or setup code</label>
										<input
											id="gateway-token"
											className="msheet-input mono"
											type="password"
											aria-label="Token or setup code"
											dir="ltr"
											value={token}
											onChange={(event) => {
												setToken(event.target.value);
												setConnectError(null);
											}}
											autoComplete="off"
											data-testid="gateway-connect-secret"
										/>
									</div>
								)}
							</>
						)}
						{passkey.waiting ? (
							<div className="rowline" data-testid="gateway-passkey-waiting">
								<span className="dim" style={{ fontSize: 12.5 }}>
									Waiting for approval in your browser…
								</span>
								<button
									type="button"
									className="mbtn small"
									onClick={() => void passkey.cancel()}
									data-testid="gateway-passkey-cancel"
								>
									Cancel browser sign-in
								</button>
							</div>
						) : null}
						{shownError !== null ? (
							<div className="merr" role="alert" data-testid="gateway-connect-error">
								{shownError}
							</div>
						) : null}
						<div className="msheet-actions" style={{ padding: "8px 0 0" }}>
							<span className="spacer" />
							<button
								type="button"
								className="mbtn small"
								onClick={() => {
									void passkey.cancel();
									setConnectOpen(false);
									setConnectError(null);
								}}
							>
								Cancel
							</button>
							<button
								type="submit"
								className="mbtn small primary"
								disabled={formBusy}
								data-testid="gateway-connect-submit"
							>
								{method === "passkey"
									? passkey.waiting
										? "Waiting for browser…"
										: passkey.busy
											? "Opening browser…"
											: "Continue in browser"
									: formBusy
										? "Connecting…"
										: !addressOnly && method === "password"
											? "Sign in"
											: "Connect"}
							</button>
						</div>
					</form>
				</BottomSheet>
			) : null}
		</>
	);
}
