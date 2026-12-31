import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { DoorReport, ProviderInfo, RemotePreview, RemoteStatus } from "../bridge";
import { addGateway, connectInput, passkeyConnectInput } from "../gateways";
import { ProviderLoginDialog } from "../components/ProviderLoginDialog";
import { WindowFrame } from "../components/WindowFrame";
import { Button, Tag } from "../components/primitives";
import {
	allowlistUpdates,
	allowedChoicesFromSelection,
	completeHostname,
	defaultModelKey,
	linkTokenFromLocation,
	nextStep,
	preferredDefaultKey,
	skipStep,
	tunnelLine,
	type OnboardingStep,
} from "../onboardingData";
import {
	parseInstallSettingsState,
	parseProviderAllowlist,
	parseProviderCatalog,
	providerStatusText,
} from "../providerData";
import { useOnboardingProviderFlow } from "../useOnboardingProviderFlow";
import { usePasskeyHandoff } from "../usePasskeyHandoff";

const WORKSPACE = "personal";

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

function OptionalTag() {
	return <Tag tone="mute">optional</Tag>;
}

export function Onboarding({
	compact = false,
	touchTargets = false,
	initialStep,
}: {
	compact?: boolean | undefined;
	touchTargets?: boolean | undefined;
	initialStep?: OnboardingStep | undefined;
}) {
	const frame = (content: React.ReactNode) =>
		compact ? (
			<div className="compact compact-onboarding" data-testid="compact-onboarding">
				{content}
			</div>
		) : (
			<WindowFrame
				title="acornd"
				scoped={false}
				className={touchTargets ? "touch-targets" : ""}
			>
				{content}
			</WindowFrame>
		);
	// The web host is already connected to the gateway that served it: the session gate
	// handles claim/sign-in, so onboarding starts at the optional remote step (D10).
	const [step, setStep] = useState<OnboardingStep>(
		() => initialStep ?? (desktopBridge().kind === "web" ? "remote" : "connect"),
	);
	useEffect(() => {
		if (initialStep !== undefined) setStep(initialStep);
	}, [initialStep]);
	const [address, setAddress] = useState("");
	const [secret, setSecret] = useState("");
	const [claimCode, setClaimCode] = useState(() =>
		linkTokenFromLocation(window.location.search, window.location.hash),
	);
	const [finished, setFinished] = useState(false);
	const [finishing, setFinishing] = useState(false);
	const [finishError, setFinishError] = useState<string | null>(null);
	const finishingRef = useRef(false);
	const signalledRef = useRef(false);

	const finishOnboarding = useCallback(async (): Promise<void> => {
		if (finishingRef.current) return;
		finishingRef.current = true;
		setFinishing(true);
		setFinishError(null);
		try {
			if (!signalledRef.current) {
				await desktopBridge().onboardingDone();
				signalledRef.current = true;
			}
			try {
				await desktopBridge().closeWindow();
			} catch (caught) {
				setFinishError(errorSentence(caught));
			}
			setFinished(true);
		} catch (caught) {
			setFinishError(errorSentence(caught));
			setFinished(true);
		} finally {
			finishingRef.current = false;
			setFinishing(false);
		}
	}, []);

	const retryClose = useCallback(async (): Promise<void> => {
		if (finishingRef.current) return;
		finishingRef.current = true;
		setFinishing(true);
		setFinishError(null);
		try {
			if (!signalledRef.current) {
				await desktopBridge().onboardingDone();
				signalledRef.current = true;
			}
			await desktopBridge().closeWindow();
		} catch (caught) {
			setFinishError(errorSentence(caught));
		} finally {
			finishingRef.current = false;
			setFinishing(false);
		}
	}, []);

	if (finished) {
		return frame(
			<div className="ob-page">
				<div className="ob">
					<Brand />
					<h1>Connected</h1>
					{finishError !== null ? (
						<div className="ob-err" role="alert" data-testid="onboarding-finish-error">
							{finishError}
						</div>
					) : null}
					<div className="ob-foot">
						<span className="spacer" />
						<Button
							variant="primary"
							onClick={() => void retryClose()}
							disabled={finishing}
							data-testid="onboarding-done"
						>
							Done
						</Button>
					</div>
				</div>
			</div>,
		);
	}

	const advance = (from: OnboardingStep): void => {
		const next = nextStep(from);
		setStep(next);
	};

	const skip = (from: OnboardingStep): void => {
		const next = skipStep(from);
		if (next === "finish") {
			void finishOnboarding();
			return;
		}
		setStep(next);
	};

	return frame(
		step === "connect" ? (
			<ConnectStep
				address={address}
				onAddress={setAddress}
				secret={secret}
				onSecret={setSecret}
				onClaim={(code) => {
					setClaimCode(code);
					setStep("claim");
				}}
				onFinish={finishOnboarding}
			/>
		) : step === "claim" ? (
			<ClaimStep
				address={address}
				initialCode={claimCode}
				onClaimed={() => setStep("remote")}
				onSignIn={() => {
					setSecret("");
					setStep("connect");
				}}
			/>
		) : step === "remote" ? (
			<RemoteStep onSkip={() => skip("remote")} onContinue={() => advance("remote")} />
		) : step === "provider" ? (
			<ProviderStep onSkip={() => skip("provider")} onContinue={() => advance("provider")} />
		) : (
			<ModelsStep onSkip={finishOnboarding} onFinish={finishOnboarding} />
		),
	);
}

function ConnectStep({
	address,
	onAddress,
	secret,
	onSecret,
	onClaim,
	onFinish,
}: {
	address: string;
	onAddress: (value: string) => void;
	secret: string;
	onSecret: (value: string) => void;
	onClaim: (code: string) => void;
	onFinish: () => Promise<void>;
}) {
	const [method, setMethod] = useState<"password" | "token" | "passkey">("password");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [formBusy, setFormBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const passkey = usePasskeyHandoff(() => {
		void onFinish();
	});
	const busy = formBusy || passkey.busy;
	const shownError = error ?? passkey.error;

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		if (method === "passkey") {
			const prepared = passkeyConnectInput({ name: "", address });
			if (!prepared.ok) {
				setError(prepared.error);
				return;
			}
			setError(null);
			passkey.clearError();
			await passkey.start(prepared.input);
			return;
		}
		const prepared = connectInput({
			name: "",
			address,
			method,
			email,
			password,
			token: secret,
			addressOnly: false,
		});
		if (!prepared.ok) {
			setError(prepared.error);
			return;
		}
		setFormBusy(true);
		setError(null);
		try {
			const info = await desktopBridge().probeGateway(prepared.input.address);
			if (info.setup) {
				setFormBusy(false);
				onClaim(method === "token" ? secret.trim() : "");
				return;
			}
			const result = await addGateway(prepared.input);
			if (!result.ok) {
				setError(result.error);
				return;
			}
			await onFinish();
		} catch (caught) {
			setError(errorSentence(caught));
		} finally {
			setFormBusy(false);
		}
	};

	return (
		<div className="ob-page">
			<form className="ob" onSubmit={(event) => void submit(event)} noValidate>
				<Brand />
				<h1>Connect to an install</h1>
				<div className="ob-field">
					<label htmlFor="onboarding-address">Install address</label>
					<input
						id="onboarding-address"
						className="ob-input mono"
						dir="ltr"
						value={address}
						placeholder="https://coding.tailed76ef.ts.net"
						onChange={(event) => {
							onAddress(event.target.value);
							setError(null);
							passkey.clearError();
						}}
						autoFocus={address === ""}
						autoComplete="off"
						spellCheck={false}
						disabled={busy}
						data-testid="onboarding-address"
					/>
				</div>
				<div className="ob-alt" role="group" aria-label="Sign-in method">
					<button
						type="button"
						className="ob-toggle"
						aria-pressed={method === "password"}
						disabled={busy}
						onClick={() => {
							setMethod("password");
							setError(null);
							passkey.clearError();
						}}
						data-testid="onboarding-connect-method-password"
					>
						Email and password
					</button>
					<button
						type="button"
						className="ob-toggle"
						aria-pressed={method === "token"}
						disabled={busy}
						onClick={() => {
							setMethod("token");
							setError(null);
							passkey.clearError();
						}}
						data-testid="onboarding-connect-method-token"
					>
						Install token or setup code
					</button>
					<button
						type="button"
						className="ob-toggle"
						aria-pressed={method === "passkey"}
						disabled={busy}
						onClick={() => {
							setMethod("passkey");
							setError(null);
							passkey.clearError();
						}}
						data-testid="onboarding-connect-method-passkey"
					>
						Passkey in browser
					</button>
				</div>
				{method === "passkey" ? (
					<div className="ob-meta" data-testid="onboarding-passkey-note">
						Opens this gateway in your browser to sign in with a passkey. Password also
						works there.
					</div>
				) : method === "password" ? (
					<>
						<div className="ob-field">
							<label htmlFor="onboarding-email">Email</label>
							<input
								id="onboarding-email"
								className="ob-input"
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
								disabled={busy}
								data-testid="onboarding-email"
							/>
						</div>
						<div className="ob-field">
							<label htmlFor="onboarding-password">Password</label>
							<input
								id="onboarding-password"
								className="ob-input"
								type="password"
								value={password}
								onChange={(event) => {
									setPassword(event.target.value);
									setError(null);
								}}
								autoComplete="current-password"
								disabled={busy}
								data-testid="onboarding-password"
							/>
						</div>
					</>
				) : (
					<div className="ob-field">
						<label htmlFor="onboarding-secret">Token or setup code</label>
						<input
							id="onboarding-secret"
							className="ob-input mono"
							type="password"
							dir="ltr"
							value={secret}
							placeholder="Paste a token or the setup code"
							onChange={(event) => {
								onSecret(event.target.value);
								setError(null);
							}}
							autoComplete="off"
							spellCheck={false}
							disabled={busy}
							data-testid="onboarding-secret"
						/>
					</div>
				)}
				{passkey.waiting ? (
					<div className="ob-meta" data-testid="onboarding-passkey-waiting">
						Waiting for approval in your browser…
					</div>
				) : null}
				{shownError !== null ? (
					<div className="ob-err" role="alert" data-testid="onboarding-connect-error">
						{shownError}
					</div>
				) : null}
				<div className="ob-foot" style={{ marginTop: 0 }}>
					{passkey.waiting ? (
						<button
							type="button"
							className="ob-toggle"
							onClick={() => void passkey.cancel()}
							data-testid="onboarding-passkey-cancel"
						>
							Cancel browser sign-in
						</button>
					) : null}
					<span className="spacer" />
					<Button
						variant="primary"
						type="submit"
						className="ob-btn"
						disabled={busy}
						data-testid="onboarding-connect-submit"
					>
						{method === "passkey"
							? passkey.waiting
								? "Waiting for browser…"
								: passkey.busy
									? "Opening browser…"
									: "Continue in browser"
							: busy
								? "Connecting…"
								: method === "password"
									? "Sign in"
									: "Connect"}
					</Button>
				</div>
			</form>
		</div>
	);
}

function ClaimStep({
	address,
	initialCode,
	onClaimed,
	onSignIn,
}: {
	address: string;
	initialCode: string;
	onClaimed: () => void;
	onSignIn: () => void;
}) {
	const [code, setCode] = useState(
		() => initialCode || linkTokenFromLocation(window.location.search, window.location.hash),
	);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await desktopBridge().claimGateway(
				address.trim(),
				code.trim(),
				email.trim(),
				name.trim(),
				password,
			);
			if (
				window.location.hash !== "" ||
				new URLSearchParams(window.location.search).has("code")
			) {
				const url = new URL(window.location.href);
				url.hash = "";
				url.searchParams.delete("code");
				const search = url.searchParams.toString();
				window.history.replaceState(
					{},
					"",
					`${url.pathname}${search === "" ? "" : `?${search}`}`,
				);
			}
			setBusy(false);
			onClaimed();
		} catch (caught) {
			setError(errorSentence(caught));
			setBusy(false);
		}
	};

	return (
		<div className="ob-page">
			<form className="ob" onSubmit={(event) => void submit(event)} noValidate>
				<Brand />
				<h1>Claim this install</h1>
				<div className="ob-field">
					<label htmlFor="onboarding-claim-code">Setup code</label>
					<input
						id="onboarding-claim-code"
						className="ob-input mono"
						dir="ltr"
						value={code}
						onChange={(event) => {
							setCode(event.target.value);
							setError(null);
						}}
						autoFocus={initialCode === ""}
						autoComplete="off"
						spellCheck={false}
						disabled={busy}
						data-testid="onboarding-claim-code"
					/>
				</div>
				<div className="ob-field">
					<label htmlFor="onboarding-claim-email">Admin email</label>
					<input
						id="onboarding-claim-email"
						className="ob-input"
						type="email"
						dir="ltr"
						value={email}
						onChange={(event) => {
							setEmail(event.target.value);
							setError(null);
						}}
						autoFocus={initialCode !== ""}
						autoComplete="off"
						spellCheck={false}
						disabled={busy}
						data-testid="onboarding-claim-email"
					/>
				</div>
				<div className="ob-field">
					<label htmlFor="onboarding-claim-name">Name</label>
					<input
						id="onboarding-claim-name"
						className="ob-input"
						value={name}
						onChange={(event) => {
							setName(event.target.value);
							setError(null);
						}}
						autoComplete="off"
						disabled={busy}
						data-testid="onboarding-claim-name"
					/>
				</div>
				<div className="ob-field">
					<label htmlFor="onboarding-claim-password">Password</label>
					<input
						id="onboarding-claim-password"
						className="ob-input"
						type="password"
						value={password}
						onChange={(event) => {
							setPassword(event.target.value);
							setError(null);
						}}
						autoComplete="new-password"
						disabled={busy}
						data-testid="onboarding-claim-password"
					/>
				</div>
				{error !== null ? (
					<div className="ob-err" role="alert" data-testid="onboarding-claim-error">
						{error}
					</div>
				) : null}
				<Button
					variant="primary"
					type="submit"
					className="ob-btn"
					disabled={busy}
					data-testid="onboarding-claim-submit"
				>
					{busy ? "Claiming…" : "Claim"}
				</Button>
				<div className="ob-foot">
					<Button
						variant="ghost"
						onClick={onSignIn}
						disabled={busy}
						data-testid="onboarding-sign-in"
					>
						Sign in instead
					</Button>
				</div>
			</form>
		</div>
	);
}

function remoteStepVerb(step: { created: boolean; moved?: boolean | undefined }): string {
	if (step.created) return "created";
	if (step.moved === true) return "pointed";
	return "kept";
}

function RemoteStep({ onSkip, onContinue }: { onSkip: () => void; onContinue: () => void }) {
	const [status, setStatus] = useState<RemoteStatus | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [token, setToken] = useState("");
	const [preview, setPreview] = useState<RemotePreview | undefined>(undefined);
	const [zone, setZone] = useState("");
	const [hostname, setHostname] = useState("");
	const [previewBusy, setPreviewBusy] = useState(false);
	const [applyBusy, setApplyBusy] = useState(false);
	const [checking, setChecking] = useState(false);
	const [enabling, setEnabling] = useState(false);
	const [restarting, setRestarting] = useState(false);
	const [restarted, setRestarted] = useState(false);
	const [checkReport, setCheckReport] = useState<DoorReport | undefined>(undefined);

	useEffect(() => {
		let alive = true;
		void desktopBridge()
			.remoteStatus()
			.then(
				(next) => {
					if (alive) setStatus(next);
				},
				(caught: unknown) => {
					if (alive) setError(errorSentence(caught));
				},
			)
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, []);

	useEffect(() => {
		if (preview === undefined) return;
		const names = preview.zones.map((item) => item.name);
		setZone((current) => {
			if (current !== "" && names.includes(current)) return current;
			return names.length === 1 ? (names[0] ?? "") : "";
		});
	}, [preview]);

	const zoneNames = preview?.zones.map((item) => item.name) ?? [];
	const target = completeHostname(hostname, zone);
	const configured = status?.configured === true;
	const needsOpening = configured && status?.restartRequired === true && !restarted;
	const tunnel = tunnelLine(status?.tunnel, status?.tunnelDetail);

	const checkToken = async (): Promise<void> => {
		if (previewBusy) return;
		const value = token.trim();
		if (value === "") {
			setError("Cloudflare API token is required");
			return;
		}
		setPreviewBusy(true);
		setError(null);
		try {
			const answer = await desktopBridge().remotePreview(value);
			setPreview(answer);
		} catch (caught) {
			setError(errorSentence(caught));
		} finally {
			setPreviewBusy(false);
		}
	};

	const applyDoor = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (applyBusy) return;
		if (target === "" || zone.trim() === "") {
			setError("a hostname and the zone it belongs to are both needed");
			return;
		}
		if (token.trim() === "") {
			setError("Cloudflare API token is required");
			return;
		}
		setApplyBusy(true);
		setError(null);
		try {
			const answer = await desktopBridge().remoteApply(target, zone.trim(), token.trim());
			setStatus(answer);
			setRestarting(false);
			setRestarted(false);
			setCheckReport(undefined);
		} catch (caught) {
			setError(errorSentence(caught));
		} finally {
			setApplyBusy(false);
		}
	};

	const checkDoor = useCallback(async (): Promise<void> => {
		if (checking) return;
		setChecking(true);
		setError(null);
		try {
			setCheckReport(await desktopBridge().remoteCheck());
		} catch (caught) {
			setCheckReport({
				ok: false,
				status: 0,
				detail: errorSentence(caught),
			});
		} finally {
			setChecking(false);
		}
	}, [checking]);

	const enableDoor = async (): Promise<void> => {
		if (enabling) return;
		setEnabling(true);
		setError(null);
		try {
			const answer = await desktopBridge().remoteEnable();
			setRestarted(true);
			if (answer.restarting) {
				setRestarting(true);
			} else {
				setRestarting(false);
				setStatus((current) =>
					current === undefined
						? current
						: { ...current, restartRequired: false, tunnel: "connected" },
				);
			}
		} catch (caught) {
			setError(errorSentence(caught));
		} finally {
			setEnabling(false);
		}
	};

	const busy = previewBusy || applyBusy || checking || enabling;

	return (
		<div className="ob-page">
			<div className="ob">
				<Brand />
				<div className="ob-head">
					<h1>Remote access</h1>
					<OptionalTag />
				</div>
				{error !== null ? (
					<div className="ob-err" role="alert" data-testid="onboarding-remote-error">
						{error}
					</div>
				) : null}
				{loading && status === undefined ? (
					<div className="ob-meta" data-testid="onboarding-remote-loading">
						Loading…
					</div>
				) : null}
				{!configured ? (
					<form
						className="ob-stack"
						onSubmit={(event) => void applyDoor(event)}
						noValidate
					>
						<div className="ob-step">
							<div className="ob-step-h">
								<span className="ob-num">1</span>
								<span>Connect your Cloudflare account</span>
							</div>
							<div className="ob-meta">
								The token needs Account · Cloudflare Tunnel · Edit and Zone · DNS ·
								Edit for the zone you pick. It is used for the apply and never
								stored.
							</div>
							<div className="ob-field">
								<label htmlFor="onboarding-remote-token">API token</label>
								<input
									id="onboarding-remote-token"
									className="ob-input mono"
									dir="ltr"
									type="password"
									value={token}
									placeholder="Paste the API token"
									onChange={(event) => {
										setToken(event.target.value);
										setError(null);
									}}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											void checkToken();
										}
									}}
									autoComplete="off"
									spellCheck={false}
									disabled={busy}
									data-testid="onboarding-remote-token"
								/>
							</div>
							<div className="ob-foot">
								<Button
									onClick={() => void checkToken()}
									disabled={busy || token.trim() === ""}
									data-testid="onboarding-remote-preview"
								>
									{previewBusy ? "Checking…" : "Check the token"}
								</Button>
							</div>
						</div>
						<div className="ob-step">
							<div className="ob-step-h">
								<span className="ob-num">2</span>
								<span>Choose the address</span>
							</div>
							<div className="ob-field">
								<label htmlFor="onboarding-remote-zone">Zone</label>
								<select
									id="onboarding-remote-zone"
									className="ob-select mono"
									dir="ltr"
									value={zone}
									onChange={(event) => {
										setZone(event.target.value);
										setError(null);
									}}
									disabled={busy || preview === undefined}
									data-testid="onboarding-remote-zone"
								>
									<option value="">
										{preview === undefined
											? "Check the token first"
											: "Choose the zone"}
									</option>
									{zoneNames.map((name) => (
										<option key={name} value={name}>
											{name}
										</option>
									))}
								</select>
							</div>
							<div className="ob-field">
								<label htmlFor="onboarding-remote-hostname">Hostname</label>
								<input
									id="onboarding-remote-hostname"
									className="ob-input mono"
									dir="ltr"
									value={hostname}
									placeholder={zone === "" ? "console" : `console.${zone}`}
									onChange={(event) => {
										setHostname(event.target.value);
										setError(null);
									}}
									autoComplete="off"
									spellCheck={false}
									disabled={busy || zone === ""}
									data-testid="onboarding-remote-hostname"
								/>
								{target !== "" ? (
									<span
										className="ob-meta"
										data-testid="onboarding-remote-answer"
									>
										Answers at {target}
									</span>
								) : null}
							</div>
						</div>
						<div className="ob-foot">
							<Button variant="ghost" onClick={onSkip} disabled={enabling}>
								Skip
							</Button>
							<span className="spacer" />
							<Button
								variant="primary"
								type="submit"
								disabled={
									busy ||
									zone.trim() === "" ||
									target === "" ||
									token.trim() === ""
								}
								data-testid="onboarding-remote-apply"
							>
								{applyBusy ? "Making it…" : "Make the tunnel"}
							</Button>
						</div>
					</form>
				) : (
					<div className="ob-stack">
						<div className="ob-head">
							<Tag tone={restarting ? "warn" : "ok"}>
								{restarting ? "restarting" : "connected"}
							</Tag>
						</div>
						<div className="ob-kv">
							<span className="k">hostname</span>
							<span className="v" data-testid="onboarding-remote-status-hostname">
								{status.hostname ?? "—"}
							</span>
						</div>
						<div className="ob-kv">
							<span className="k">tunnel</span>
							<span className="v" data-testid="onboarding-remote-tunnel">
								{tunnel === "" ? "not running" : tunnel}
							</span>
						</div>
						{status.steps !== undefined && status.steps.length > 0 ? (
							<div className="ob-step-list" data-testid="onboarding-remote-steps">
								{status.steps.map((item) => (
									<div key={item.name}>
										{item.name === "manual step" ? (
											item.detail
										) : item.name === "access cleanup" ? (
											"removed old Cloudflare Access resources"
										) : (
											<>
												<b>{item.name}</b> {remoteStepVerb(item)}
												{item.detail !== undefined && item.detail !== ""
													? ` · ${item.detail}`
													: ""}
											</>
										)}
									</div>
								))}
							</div>
						) : null}
						{needsOpening ? (
							<div className="ob-meta">
								The console restarts once to start the tunnel and listen on loopback
								only.
							</div>
						) : (
							<>
								<div className="ob-meta">
									The console serves the tunnel
									{tunnel === "" ? "." : `, and ${tunnel}.`}
								</div>
								{status.hostname !== undefined && status.hostname !== "" ? (
									<a
										href={`https://${status.hostname}`}
										target="_blank"
										rel="noreferrer"
										onClick={(event) => {
											event.preventDefault();
											void desktopBridge().openUrl(
												`https://${status.hostname}`,
											);
										}}
										data-testid="onboarding-remote-open-hostname"
									>
										Open {status.hostname}
									</a>
								) : null}
							</>
						)}
						<div className="ob-foot">
							<Button
								onClick={() => void checkDoor()}
								disabled={busy || !configured}
								data-testid="onboarding-remote-check"
							>
								{checking ? "Checking…" : "Check the tunnel"}
							</Button>
							{needsOpening ? (
								<Button
									variant="primary"
									onClick={() => void enableDoor()}
									disabled={busy || restarting || restarted}
									data-testid="onboarding-remote-enable"
								>
									{restarting ? "Restarting…" : "Turn it on"}
								</Button>
							) : null}
							{restarting ? (
								<span
									className="ob-state"
									data-testid="onboarding-remote-restarting"
								>
									Restarting…
								</span>
							) : null}
						</div>
						{checkReport !== undefined ? (
							<div className="ob-meta" data-testid="onboarding-remote-check-result">
								{checkReport.ok ? "✅ " : "❌ "}
								{checkReport.detail}
								{" · "}
								status {checkReport.status} ·{" "}
								{checkReport.ok ? "answers as acornd" : "not acornd"}
							</div>
						) : null}
						<div className="ob-foot">
							<Button variant="ghost" onClick={onSkip} disabled={enabling}>
								Skip
							</Button>
							<span className="spacer" />
							<Button
								variant="primary"
								onClick={onContinue}
								disabled={enabling}
								data-testid="onboarding-remote-continue"
							>
								Continue
							</Button>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

function ProviderStep({ onSkip, onContinue }: { onSkip: () => void; onContinue: () => void }) {
	const flow = useOnboardingProviderFlow();
	const [pending, setPending] = useState<ProviderInfo | null>(null);

	const closeDialog = (): void => {
		setPending(null);
		flow.closeLogin();
	};

	return (
		<div className="ob-page">
			<div className="ob">
				<Brand />
				<div className="ob-head">
					<h1>Connect a provider</h1>
					<OptionalTag />
				</div>
				{flow.error !== null ? (
					<div className="ob-stack">
						<div
							className="ob-err"
							role="alert"
							data-testid="onboarding-provider-error"
						>
							{flow.error}
						</div>
						<Button
							className="btn-sm"
							onClick={() => void flow.reload(true)}
							data-testid="onboarding-provider-retry"
						>
							Retry
						</Button>
					</div>
				) : null}
				{flow.authStreamError !== null ? (
					<div
						className="ob-err"
						role="alert"
						data-testid="onboarding-provider-stream-error"
					>
						{flow.authStreamError}
					</div>
				) : null}
				{flow.actionError !== null ? (
					<div
						className="ob-err"
						role="alert"
						data-testid="onboarding-provider-action-error"
					>
						{flow.actionError}
					</div>
				) : null}
				{flow.loading && flow.providers.length === 0 ? (
					<div className="ob-meta" data-testid="onboarding-provider-loading">
						Loading…
					</div>
				) : flow.providers.length === 0 && flow.error === null ? (
					<div className="ob-empty" data-testid="onboarding-provider-empty">
						No providers
					</div>
				) : (
					<div className="ob-providers">
						{flow.providers.map((provider) => (
							<div className="ob-prov" key={provider.id}>
								<span className="nm">{provider.name}</span>
								<span className="meta">{providerStatusText(provider)}</span>
								<span className="spacer" />
								{!provider.authenticated && provider.authTypes.length > 0 ? (
									<Button
										className="btn-sm"
										onClick={() => {
											if (provider.authTypes.length === 1) {
												const method = provider.authTypes[0];
												if (method !== undefined) {
													void flow
														.startLogin(provider, method)
														.catch(() => setPending(provider));
													return;
												}
											}
											setPending(provider);
										}}
										data-testid={`onboarding-provider-connect-${provider.id}`}
									>
										Connect
									</Button>
								) : provider.authenticated ? (
									<Tag tone="ok">connected</Tag>
								) : null}
							</div>
						))}
					</div>
				)}
				<div className="ob-foot">
					<Button variant="ghost" onClick={onSkip}>
						Skip
					</Button>
					<span className="spacer" />
					<Button
						variant="primary"
						onClick={onContinue}
						data-testid="onboarding-provider-continue"
					>
						Continue
					</Button>
				</div>
			</div>
			{pending !== null || flow.authFlow !== undefined ? (
				<ProviderLoginDialog
					pending={pending}
					settings={flow}
					onClose={closeDialog}
					onRetry={() => {
						const provider = flow.authFlow?.provider ?? pending;
						flow.closeLogin();
						setPending(provider);
					}}
				/>
			) : null}
		</div>
	);
}

function ModelsStep({
	onSkip,
	onFinish,
}: {
	onSkip: () => Promise<void>;
	onFinish: () => Promise<void>;
}) {
	const [providers, setProviders] = useState<ProviderInfo[]>([]);
	const [selected, setSelected] = useState<Record<string, string[]>>({});
	const [initial, setInitial] = useState<Record<string, string[]>>({});
	const [defaultKey, setDefaultKey] = useState("");
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyAction, setBusyAction] = useState<"done" | "skip" | null>(null);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		setLoadError(null);
		void Promise.all([
			desktopBridge().providerCatalog(WORKSPACE),
			desktopBridge().providerAllowlist(),
			desktopBridge().loadWorkspace(WORKSPACE),
		])
			.then(([catalogRaw, allowlistRaw, stateRaw]) => {
				if (!alive) return;
				const catalog = parseProviderCatalog(catalogRaw);
				const allowlist = parseProviderAllowlist(allowlistRaw);
				const state = parseInstallSettingsState(stateRaw);
				const authenticated = catalog.filter((provider) => provider.authenticated);
				const start: Record<string, string[]> = {};
				for (const provider of authenticated) {
					const allowed = new Set(allowlist[provider.id] ?? []);
					start[provider.id] = provider.models
						.filter((model) => allowed.has(model.id))
						.map((model) => model.id);
				}
				const choices = allowedChoicesFromSelection(authenticated, start);
				const preferred = preferredDefaultKey({
					installDefaultsModel: state.installDefaults.model,
					defaultModel: state.defaultModel,
				});
				setProviders(authenticated);
				setSelected(start);
				setInitial(start);
				setDefaultKey(defaultModelKey(choices, preferred));
				setLoading(false);
			})
			.catch((caught: unknown) => {
				if (!alive) return;
				setLoadError(errorSentence(caught));
				setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, []);

	const choices = allowedChoicesFromSelection(providers, selected);
	const allowedSignature = choices.map((choice) => choice.key).join("\u0000");

	useEffect(() => {
		const keys = allowedSignature === "" ? [] : allowedSignature.split("\u0000");
		setDefaultKey((current) =>
			current !== "" && keys.includes(current) ? current : (keys[0] ?? ""),
		);
	}, [allowedSignature]);

	const toggle = (provider: ProviderInfo, modelId: string): void => {
		setSelected((current) => {
			const next = new Set(current[provider.id] ?? []);
			if (next.has(modelId)) next.delete(modelId);
			else next.add(modelId);
			return {
				...current,
				[provider.id]: provider.models
					.filter((model) => next.has(model.id))
					.map((model) => model.id),
			};
		});
		setActionError(null);
	};

	const allowAll = (): void => {
		const next: Record<string, string[]> = {};
		for (const provider of providers) {
			next[provider.id] = provider.models.map((model) => model.id);
		}
		setSelected(next);
		setActionError(null);
	};

	const done = async (): Promise<void> => {
		if (busyAction !== null) return;
		setBusyAction("done");
		setActionError(null);
		try {
			const updates = allowlistUpdates(providers, initial, selected);
			for (const update of updates) {
				await desktopBridge().setProviderAllowlist(update.provider, update.models);
			}
			if (defaultKey !== "") {
				const slash = defaultKey.indexOf("/");
				if (slash > 0 && slash < defaultKey.length - 1) {
					await desktopBridge().setInstallDefaultModel(
						defaultKey.slice(0, slash),
						defaultKey.slice(slash + 1),
					);
				}
			}
			setBusyAction(null);
			await onFinish();
		} catch (caught) {
			setActionError(errorSentence(caught));
			setBusyAction(null);
		}
	};

	const skip = async (): Promise<void> => {
		if (busyAction !== null) return;
		setBusyAction("skip");
		setActionError(null);
		await onSkip();
		setBusyAction(null);
	};

	const busy = busyAction !== null;

	return (
		<div className="ob-page">
			<div className="ob">
				<Brand />
				<div className="ob-head">
					<h1>Allow models</h1>
					<OptionalTag />
					<span className="spacer" />
					<Button
						className="btn-sm"
						onClick={allowAll}
						disabled={busy || providers.length === 0}
						data-testid="onboarding-allow-all"
					>
						Allow all
					</Button>
				</div>
				{loadError !== null ? (
					<div className="ob-err" role="alert" data-testid="onboarding-models-error">
						{loadError}
					</div>
				) : null}
				{actionError !== null ? (
					<div
						className="ob-err"
						role="alert"
						data-testid="onboarding-models-action-error"
					>
						{actionError}
					</div>
				) : null}
				{loading ? (
					<div className="ob-meta" data-testid="onboarding-models-loading">
						Loading…
					</div>
				) : providers.length === 0 && loadError === null ? (
					<div className="ob-empty" data-testid="onboarding-models-empty">
						No providers connected
					</div>
				) : (
					<div className="ob-models">
						{providers.map((provider) => (
							<div className="ob-model-group" key={provider.id}>
								<div className="ob-model-h">{provider.name}</div>
								{provider.models.length === 0 ? (
									<div className="ob-meta">No models</div>
								) : (
									provider.models.map((model) => {
										const checked = (selected[provider.id] ?? []).includes(
											model.id,
										);
										return (
											<div className="ob-model" key={model.id}>
												<span className="nm">{model.name}</span>
												<span className="spacer" />
												<button
													type="button"
													className={`tgl${checked ? " on" : ""}`}
													aria-label={`Allow ${model.name}`}
													aria-pressed={checked}
													onClick={() => toggle(provider, model.id)}
													disabled={busy}
													data-testid={`onboarding-allow-${provider.id}-${model.id}`}
												>
													<i />
												</button>
											</div>
										);
									})
								)}
							</div>
						))}
					</div>
				)}
				<div className="ob-models-field">
					<label htmlFor="onboarding-default-model">Default model</label>
					<select
						id="onboarding-default-model"
						className="ob-select mono"
						aria-label="Default model"
						value={defaultKey}
						disabled={choices.length === 0 || busy}
						onChange={(event) => setDefaultKey(event.target.value)}
						data-testid="onboarding-default-model"
					>
						{choices.length === 0 ? (
							<option value="">No allowed models</option>
						) : (
							choices.map((choice) => (
								<option key={choice.key} value={choice.key}>
									{choice.provider} / {choice.modelId}
								</option>
							))
						)}
					</select>
				</div>
				<div className="ob-foot">
					<Button
						variant="ghost"
						onClick={() => void skip()}
						disabled={busy}
						data-testid="onboarding-models-skip"
					>
						{busyAction === "skip" ? "Finishing…" : "Skip"}
					</Button>
					<span className="spacer" />
					<Button
						variant="primary"
						onClick={() => void done()}
						disabled={busy}
						data-testid="onboarding-models-done"
					>
						{busyAction === "done" ? "Saving…" : "Done"}
					</Button>
				</div>
			</div>
		</div>
	);
}
