import { useEffect, useRef, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import { WindowFrame } from "../components/WindowFrame";
import { Button, Dot, Tag } from "../components/primitives";
import { usePasskeyHandoff } from "../usePasskeyHandoff";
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
	readGatewayStore,
	replaceToken,
	switchGateway,
	updateGateway,
	useGatewayStore,
	type Gateway,
} from "../gateways";

function dotTone(gateway: Gateway): string {
	if (gateway.state === "connected") return "ok";
	if (gateway.state === "connecting") return "run";
	if (gateway.state === "offline" || gateway.state === "unauthorized") return "err";
	return "idle";
}

type FieldError = { field: "name" | "address"; message: string } | null;

function SingleOriginGateways({ touchTargets = false }: { touchTargets?: boolean | undefined }) {
	const store = useGatewayStore();
	const gateway = activeGateway(store);
	return (
		<WindowFrame
			title="Gateways"
			scoped={false}
			className={touchTargets ? "touch-targets" : ""}
		>
			<div className="gw-window" data-testid="gateways">
				<aside className="gw-list">
					<div className="grp" style={{ padding: "8px 10px 6px" }}>
						Gateway
					</div>
					{gateway !== undefined ? (
						<button
							type="button"
							className="gw-row on"
							data-testid={`gateway-row-${gateway.id}`}
						>
							<Dot tone="ok" />
							<div style={{ minWidth: 0 }}>
								<div className="nm">{gateway.name}</div>
								<div className="addr">{gateway.address}</div>
							</div>
							<span className="gw-row-tags">
								<Tag tone="ok">active</Tag>
							</span>
						</button>
					) : null}
				</aside>
				<section className="detail">
					{gateway !== undefined ? (
						<>
							<header className="dhead">
								<div style={{ minWidth: 0 }}>
									<div className="ttl">{gateway.name}</div>
									<div className="gw-path">{gateway.address}</div>
								</div>
								<div className="spacer" />
								<Tag tone="ok">active</Tag>
							</header>
							<div className="pane-b">
								<div className="gw-fields">
									<div className="frow">
										<span className="field-label">Address</span>
										<span className="mono" dir="ltr">
											{gateway.address}
										</span>
									</div>
									<div className="frow">
										<span className="field-label">Signed in</span>
										<span
											className="mono"
											style={{ color: "var(--fg-dim)", fontSize: 12.5 }}
										>
											{gateway.email ?? "—"}
										</span>
									</div>
								</div>
							</div>
						</>
					) : null}
				</section>
			</div>
		</WindowFrame>
	);
}

export function Gateways({ touchTargets = false }: { touchTargets?: boolean | undefined }) {
	const store = useGatewayStore();
	const [multiGateway, setMultiGateway] = useState(true);
	const [addressOnly, setAddressOnly] = useState(false);

	useEffect(() => {
		let alive = true;
		void desktopBridge()
			.capabilities()
			.then(
				(capabilities) => {
					if (!alive) return;
					setMultiGateway(capabilities.multiGateway);
					setAddressOnly(
						desktopBridge().kind === "web" && capabilities.host === "mobile",
					);
				},
				() => undefined,
			);
		return () => {
			alive = false;
		};
	}, []);
	const [selection, setSelection] = useState<string>(() => {
		const initial = readGatewayStore();
		if (hasNewGatewayRequest()) return "new";
		return activeGateway(initial)?.id ?? "new";
	});
	const selectionRef = useRef(selection);
	selectionRef.current = selection;
	useEffect(() => {
		clearNewGatewayRequest();
	}, []);

	const [name, setName] = useState("");
	const [address, setAddress] = useState("");
	const [method, setMethod] = useState<"password" | "token" | "passkey">("password");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [token, setToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const passkey = usePasskeyHandoff((id) => {
		setName("");
		setAddress("");
		setSelection(id);
	});
	const formBusy = busy || passkey.busy;
	const shownError = error ?? passkey.error;
	const cancelPasskey = passkey.cancel;

	const [checking, setChecking] = useState(false);
	const [replacingToken, setReplacingToken] = useState(false);
	const [newToken, setNewToken] = useState("");
	const [tokenBusy, setTokenBusy] = useState(false);
	const [tokenError, setTokenError] = useState<string | null>(null);
	const [draftName, setDraftName] = useState("");
	const [draftAddress, setDraftAddress] = useState("");
	const [fieldError, setFieldError] = useState<FieldError>(null);
	const [forgetting, setForgetting] = useState(false);

	const current =
		selection === "new"
			? null
			: (store.gateways.find((gateway) => gateway.id === selection) ??
				store.gateways[0] ??
				null);

	const currentId = current?.id;
	const currentName = current?.name;
	const currentAddress = current?.address;

	useEffect(() => {
		void cancelPasskey();
		setChecking(false);
		setReplacingToken(false);
		setNewToken("");
		setTokenBusy(false);
		setTokenError(null);
		setFieldError(null);
		setForgetting(false);
	}, [selection, cancelPasskey]);

	useEffect(() => {
		if (selection === "new") return;
		if (store.gateways.some((gateway) => gateway.id === selection)) return;
		const next = activeGateway(store)?.id ?? store.gateways[0]?.id ?? "new";
		setSelection(next);
	}, [selection, store]);

	useEffect(() => {
		setDraftName(currentName ?? "");
		setDraftAddress(currentAddress ?? "");
	}, [currentId, currentName, currentAddress]);

	const connect = async (event: FormEvent) => {
		event.preventDefault();
		if (formBusy) return;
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
			setError(prepared.error);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const result = await addGateway(prepared.input);
			if (!result.ok) {
				setError(result.error);
				setBusy(false);
				return;
			}
			setName("");
			setAddress("");
			setEmail("");
			setPassword("");
			setToken("");
			setBusy(false);
			setSelection(result.id);
		} catch (caught) {
			setError(errorSentence(caught));
			setBusy(false);
		}
	};

	const submitPasskey = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (formBusy) return;
		const prepared = passkeyConnectInput({ name, address });
		if (!prepared.ok) {
			setError(prepared.error);
			return;
		}
		setError(null);
		passkey.clearError();
		await passkey.start(prepared.input);
	};

	const runCheck = async () => {
		if (current === null || checking) return;
		setChecking(true);
		try {
			await checkGateway(current.id);
		} finally {
			setChecking(false);
		}
	};

	const forgetCurrent = async () => {
		if (current === null || forgetting || store.gateways.length <= 1) return;
		const id = current.id;
		setForgetting(true);
		try {
			await forgetGateway(id);
		} finally {
			setForgetting(false);
		}
	};

	const commitName = async () => {
		if (current === null) return;
		const id = current.id;
		const value = draftName.trim();
		if (value === "") {
			setDraftName(current.name);
			setFieldError({ field: "name", message: "Name is required" });
			return;
		}
		if (value === current.name) {
			setDraftName(current.name);
			return;
		}
		setFieldError(null);
		try {
			await updateGateway(id, { name: value });
			if (selectionRef.current !== id) return;
			setDraftName(value);
		} catch (caught) {
			if (selectionRef.current !== id) return;
			const message = errorSentence(caught);
			setFieldError({ field: "name", message });
			const latest = readGatewayStore().gateways.find((gateway) => gateway.id === id);
			setDraftName(latest?.name ?? current.name);
		}
	};

	const commitAddress = async () => {
		if (current === null) return;
		const id = current.id;
		const value = draftAddress.trim();
		if (value === "") {
			setDraftAddress(current.address);
			setFieldError({ field: "address", message: "Address is required" });
			return;
		}
		if (value === current.address) {
			setDraftAddress(current.address);
			return;
		}
		setFieldError(null);
		try {
			await updateGateway(id, { address: value });
			if (selectionRef.current !== id) return;
			setDraftAddress(value);
		} catch (caught) {
			if (selectionRef.current !== id) return;
			const message = errorSentence(caught);
			setFieldError({ field: "address", message });
			const latest = readGatewayStore().gateways.find((gateway) => gateway.id === id);
			setDraftAddress(latest?.address ?? current.address);
		}
	};

	const toggleReplaceToken = () => {
		if (replacingToken) {
			setReplacingToken(false);
			setNewToken("");
			setTokenError(null);
			return;
		}
		setReplacingToken(true);
		setTokenError(null);
	};

	const saveToken = async () => {
		if (current === null || tokenBusy) return;
		const id = current.id;
		const value = newToken.trim();
		if (value === "") return;
		setTokenBusy(true);
		setTokenError(null);
		const result = await replaceToken(id, value);
		if (selectionRef.current !== id) return;
		setTokenBusy(false);
		if (!result.ok) {
			setTokenError(result.error);
			return;
		}
		setNewToken("");
		setReplacingToken(false);
	};

	if (!multiGateway) return <SingleOriginGateways touchTargets={touchTargets} />;

	return (
		<WindowFrame
			title="Gateways"
			scoped={false}
			className={touchTargets ? "touch-targets" : ""}
		>
			<div className="gw-window" data-testid="gateways">
				<aside className="gw-list">
					<div className="grp" style={{ padding: "8px 10px 6px" }}>
						Gateways
					</div>
					{store.gateways.map((gateway) => {
						const isActive = store.activeId === gateway.id;
						const broken =
							gateway.state === "offline" || gateway.state === "unauthorized";
						return (
							<button
								type="button"
								key={gateway.id}
								className={`gw-row${current?.id === gateway.id ? " on" : ""}`}
								onClick={() => setSelection(gateway.id)}
								data-testid={`gateway-row-${gateway.id}`}
							>
								<Dot tone={dotTone(gateway)} />
								<div style={{ minWidth: 0 }}>
									<div className="nm">{gateway.name}</div>
									<div className="addr">{gateway.address}</div>
								</div>
								<span className="gw-row-tags">
									{isActive ? <Tag tone="ok">active</Tag> : null}
									{gateway.state === "connecting" ? (
										<Tag tone="warn">connecting…</Tag>
									) : null}
									{broken ? (
										<Tag tone="warn">{gatewayStateLabel(gateway.state)}</Tag>
									) : null}
								</span>
							</button>
						);
					})}
					<div className="gw-list-foot">
						<Button
							variant="primary"
							style={{ width: "100%" }}
							onClick={() => setSelection("new")}
							data-testid="connect-gateway"
						>
							+ Connect gateway
						</Button>
					</div>
				</aside>

				<section className="detail">
					{current === null ? (
						<>
							<header className="dhead">
								<div>
									<div className="ttl">Connect gateway</div>
								</div>
								<div className="spacer" />
								{store.gateways.length > 0 ? (
									<Button
										className="btn-sm"
										onClick={() =>
											setSelection(
												activeGateway(store)?.id ?? store.gateways[0]!.id,
											)
										}
									>
										Cancel
									</Button>
								) : null}
							</header>
							<div className="pane-b">
								<form
									className="gw-form"
									onSubmit={(event) => {
										if (method === "passkey") {
											void submitPasskey(event);
											return;
										}
										void connect(event);
									}}
									data-testid="gateway-form"
								>
									<label className="gw-field">
										<span className="field-label">Name</span>
										<input
											value={name}
											placeholder="home"
											onChange={(event) => {
												setName(event.target.value);
												passkey.clearError();
											}}
											aria-label="Gateway name"
										/>
									</label>
									<label className="gw-field">
										<span className="field-label">Address</span>
										<input
											className="mono"
											dir="ltr"
											value={address}
											placeholder="https://home.example.ts.net"
											onChange={(event) => {
												setAddress(event.target.value);
												setError(null);
												passkey.clearError();
											}}
											aria-label="Gateway address"
										/>
									</label>
									{addressOnly ? null : (
										<>
											<div className="gw-field">
												<span className="field-label">Sign in with</span>
												<div
													className="row"
													style={{ gap: 6 }}
													role="group"
													aria-label="Sign-in method"
												>
													<Button
														className="btn-sm"
														variant={
															method === "password"
																? "primary"
																: "default"
														}
														aria-pressed={method === "password"}
														disabled={formBusy}
														onClick={() => {
															setMethod("password");
															setError(null);
															passkey.clearError();
														}}
														data-testid="gateway-connect-method-password"
													>
														Email and password
													</Button>
													<Button
														className="btn-sm"
														variant={
															method === "token"
																? "primary"
																: "default"
														}
														aria-pressed={method === "token"}
														disabled={formBusy}
														onClick={() => {
															setMethod("token");
															setError(null);
															passkey.clearError();
														}}
														data-testid="gateway-connect-method-token"
													>
														Install token or setup code
													</Button>
													<Button
														className="btn-sm"
														variant={
															method === "passkey"
																? "primary"
																: "default"
														}
														aria-pressed={method === "passkey"}
														disabled={formBusy}
														onClick={() => {
															setMethod("passkey");
															setError(null);
															passkey.clearError();
														}}
														data-testid="gateway-connect-method-passkey"
													>
														Passkey in browser
													</Button>
												</div>
											</div>
											{method === "passkey" ? (
												<div
													className="dim"
													style={{ fontSize: 12.5 }}
													data-testid="gateway-passkey-note"
												>
													Opens this gateway in your browser to sign in
													with a passkey. Password also works there.
												</div>
											) : method === "password" ? (
												<>
													<label className="gw-field">
														<span className="field-label">Email</span>
														<input
															className="mono"
															type="email"
															dir="ltr"
															value={email}
															placeholder="you@example.com"
															onChange={(event) => {
																setEmail(event.target.value);
																setError(null);
															}}
															autoComplete="username"
															spellCheck={false}
															aria-label="Email"
															data-testid="gateway-connect-email"
														/>
													</label>
													<label className="gw-field">
														<span className="field-label">
															Password
														</span>
														<input
															type="password"
															value={password}
															onChange={(event) => {
																setPassword(event.target.value);
																setError(null);
															}}
															autoComplete="current-password"
															aria-label="Password"
															data-testid="gateway-connect-password"
														/>
													</label>
												</>
											) : (
												<label className="gw-field">
													<span className="field-label">
														Token or setup code
													</span>
													<input
														className="mono"
														dir="ltr"
														type="password"
														value={token}
														placeholder="Paste a token or the setup code"
														onChange={(event) => {
															setToken(event.target.value);
															setError(null);
														}}
														aria-label="Token or setup code"
														data-testid="gateway-connect-secret"
													/>
												</label>
											)}
										</>
									)}
									{passkey.waiting ? (
										<div
											className="row"
											style={{ gap: 6 }}
											data-testid="gateway-passkey-waiting"
										>
											<span className="dim" style={{ fontSize: 12.5 }}>
												Waiting for approval in your browser…
											</span>
											<Button
												className="btn-sm"
												onClick={() => void passkey.cancel()}
												data-testid="gateway-passkey-cancel"
											>
												Cancel
											</Button>
										</div>
									) : null}
									{shownError !== null ? (
										<span
											className="gw-error"
											role="alert"
											data-testid="gateway-connect-error"
										>
											{shownError}
										</span>
									) : null}
									<div className="row" style={{ marginTop: 2 }}>
										<Button
											variant="primary"
											type="submit"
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
										</Button>
									</div>
								</form>
							</div>
						</>
					) : (
						<>
							<header className="dhead">
								<div style={{ minWidth: 0 }}>
									<div className="ttl">{current.name}</div>
									<div className="gw-path">{current.address}</div>
								</div>
								<div className="spacer" />
								{store.activeId === current.id ? <Tag tone="ok">active</Tag> : null}
								{current.state === "connecting" ||
								current.state === "offline" ||
								current.state === "unauthorized" ? (
									<Tag tone="warn">{gatewayStateLabel(current.state)}</Tag>
								) : null}
								{store.activeId !== current.id ? (
									<Button
										variant="primary"
										className="btn-sm"
										onClick={() => switchGateway(current.id)}
										data-testid="gateway-switch"
									>
										Switch
									</Button>
								) : null}
							</header>

							<div className="pane-b">
								<div className="gw-fields">
									<div className="frow">
										<span className="field-label">Name</span>
										<input
											className="gw-input"
											value={draftName}
											onChange={(event) => {
												setDraftName(event.target.value);
												setFieldError(null);
											}}
											onBlur={() => {
												void commitName();
											}}
											onKeyDown={(event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													event.currentTarget.blur();
												} else if (event.key === "Escape") {
													event.preventDefault();
													setDraftName(current.name);
													setFieldError(null);
												}
											}}
											aria-label="Gateway name input"
										/>
										{fieldError?.field === "name" ? (
											<span
												className="gw-error"
												role="alert"
												data-testid="gateway-field-error"
											>
												{fieldError.message}
											</span>
										) : null}
									</div>
									<div className="frow">
										<span className="field-label">Address</span>
										<input
											className="gw-input mono"
											dir="ltr"
											value={draftAddress}
											onChange={(event) => {
												setDraftAddress(event.target.value);
												setFieldError(null);
											}}
											onBlur={() => {
												void commitAddress();
											}}
											onKeyDown={(event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													event.currentTarget.blur();
												} else if (event.key === "Escape") {
													event.preventDefault();
													setDraftAddress(current.address);
													setFieldError(null);
												}
											}}
											aria-label="Gateway address input"
										/>
										<Button
											className="btn-sm"
											onClick={() => void runCheck()}
											disabled={checking}
											data-testid="gateway-check"
										>
											{checking ? "Checking…" : "Check"}
										</Button>
										{fieldError?.field === "address" ? (
											<span
												className="gw-error"
												role="alert"
												data-testid="gateway-field-error"
											>
												{fieldError.message}
											</span>
										) : null}
									</div>
									{addressOnly ? null : (
										<>
											<div className="frow">
												<span className="field-label">Token</span>
												<Tag tone="ok">stored in Keychain</Tag>
												<Button
													className="btn-sm"
													onClick={toggleReplaceToken}
													disabled={tokenBusy}
													data-testid="gateway-replace-token"
												>
													Replace token…
												</Button>
											</div>
											{replacingToken ? (
												<div className="frow">
													<span className="field-label">New token</span>
													<input
														className="gw-input mono"
														dir="ltr"
														type="password"
														value={newToken}
														placeholder="Paste a token"
														onChange={(event) => {
															setNewToken(event.target.value);
															setTokenError(null);
														}}
														onKeyDown={(event) => {
															if (event.key === "Enter") {
																event.preventDefault();
																void saveToken();
															}
														}}
														disabled={tokenBusy}
														aria-label="New gateway token"
													/>
													<Button
														className="btn-sm"
														disabled={
															tokenBusy || newToken.trim() === ""
														}
														onClick={() => void saveToken()}
														data-testid="gateway-save-token"
													>
														Save token
													</Button>
													{tokenError !== null ? (
														<span
															className="gw-error"
															role="alert"
															data-testid="gateway-token-error"
														>
															{tokenError}
														</span>
													) : null}
												</div>
											) : null}
										</>
									)}
									<div className="frow">
										<span className="field-label">Signed in</span>
										<span
											className="mono"
											style={{ color: "var(--fg-dim)", fontSize: 12.5 }}
										>
											{current.email ?? "—"}
										</span>
										{current.state === "connecting" ||
										current.state === "offline" ||
										current.state === "unauthorized" ? (
											<Tag tone="warn">
												{gatewayStateLabel(current.state)}
											</Tag>
										) : (
											<Tag tone="ok">ok</Tag>
										)}
									</div>
								</div>

								{addressOnly ? null : (
									<div className="gw-danger">
										<Button
											className="danger-outline"
											onClick={() => void forgetCurrent()}
											disabled={store.gateways.length <= 1 || forgetting}
											data-testid="gateway-forget"
										>
											Forget gateway
										</Button>
										<span className="gw-danger-line">
											Removes the address and token from this Mac.
										</span>
									</div>
								)}
							</div>
						</>
					)}
				</section>
			</div>
		</WindowFrame>
	);
}
