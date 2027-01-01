import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { errorSentence } from "../bridge";
import { registerBackCloser } from "../backStack";
import { BottomSheet } from "../compact/BottomSheet";
import { ScreenHeader } from "../compact/ScreenHeader";
import { KebabIcon } from "../components/icons";
import { Dot, Tag } from "../components/primitives";
import {
	forgetSavedGateway,
	gatewayHost,
	gatewayLabel,
	normalizeGatewayOrigin,
	openSavedGateway,
	probeMobileGateway,
	updateSavedGateway,
	type SavedGateway,
	type SavedGateways,
} from "../mobileGateway";

const NO_ANSWER = "No answer from this address";

interface Failure {
	origin: string;
	message: string;
}

/** False once the screen or sheet is gone, so a probe that answers late does not navigate. */
function useStillOpen(): () => boolean {
	const openRef = useRef(true);
	useEffect(() => {
		openRef.current = true;
		return () => {
			openRef.current = false;
		};
	}, []);
	return useCallback(() => openRef.current, []);
}

/** `answered` is undefined while a probe is out. "connected" is the gateway the app is on. */
function connection(answered: boolean | undefined, current: boolean, connecting: boolean) {
	if (connecting) return { tone: "run", text: "connecting…" };
	if (answered === undefined) return { tone: "idle", text: "checking…" };
	if (!answered) return { tone: "err", text: "offline" };
	return { tone: "ok", text: current ? "connected" : "online" };
}

function FailureStrip({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
	return (
		<div className="mstrip err" role="alert" data-testid="gateway-switch-error">
			<Dot tone="err" />
			<div className="txt">
				<span dir="auto">{failure.message}</span>
			</div>
			<button type="button" className="mbtn small" onClick={onRetry}>
				Try again
			</button>
		</div>
	);
}

function GatewayDetail({
	gateway,
	current,
	answered,
	connecting,
	failure,
	onCheck,
	onSwitch,
	onSaved,
	onBack,
}: {
	gateway: SavedGateway;
	current: boolean;
	answered: boolean | undefined;
	connecting: boolean;
	failure: Failure | undefined;
	onCheck: () => void;
	onSwitch: () => void;
	/** The list after a save or a forget; `origin` is where this gateway now is, null once gone. */
	onSaved: (next: SavedGateways, origin: string | null) => void;
	onBack: () => void;
}) {
	const [name, setName] = useState(gateway.name);
	const [address, setAddress] = useState(gateway.origin);
	const [note, setNote] = useState<{ error: string } | "saved" | null>(null);
	const [saving, setSaving] = useState(false);
	const [forgetting, setForgetting] = useState(false);
	const stillOpen = useStillOpen();
	const changed = name.trim() !== gateway.name || address.trim() !== gateway.origin;
	const status = connection(answered, current, connecting);

	useEffect(() => registerBackCloser(onBack), [onBack]);

	const save = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		if (saving || !changed) return;
		const parsed = normalizeGatewayOrigin(address);
		if (!parsed.ok) {
			setNote({ error: parsed.error });
			return;
		}
		setSaving(true);
		setNote(null);
		try {
			const answers =
				parsed.origin === gateway.origin || (await probeMobileGateway(parsed.origin));
			if (!stillOpen()) return;
			if (!answers) {
				setNote({ error: NO_ANSWER });
			} else {
				const next = await updateSavedGateway(gateway.origin, parsed.origin, name.trim());
				setName(name.trim());
				setAddress(parsed.origin);
				setNote("saved");
				onSaved(next, parsed.origin);
			}
		} catch (caught) {
			setNote({ error: errorSentence(caught) });
		}
		setSaving(false);
	};

	const forget = async (): Promise<void> => {
		try {
			onSaved(await forgetSavedGateway(gateway.origin), null);
		} catch (caught) {
			setForgetting(false);
			setNote({ error: errorSentence(caught) });
		}
	};

	return (
		<>
			<ScreenHeader title={gatewayLabel(gateway)} onBack={onBack} />
			<div className="mscroll plain" data-testid="gateway-detail">
				<form className="mcard" onSubmit={(event) => void save(event)} noValidate>
					<div className="mfield stack">
						<label className="lab" htmlFor="saved-gateway-name">
							Name
						</label>
						<input
							id="saved-gateway-name"
							className="msheet-input"
							value={name}
							placeholder={gatewayHost(gateway.origin)}
							onChange={(event) => {
								setName(event.target.value);
								setNote(null);
							}}
							autoComplete="off"
						/>
					</div>
					<div className="mfield stack">
						<label className="lab" htmlFor="saved-gateway-address">
							Address
						</label>
						<input
							id="saved-gateway-address"
							className="msheet-input mono"
							dir="ltr"
							inputMode="url"
							value={address}
							onChange={(event) => {
								setAddress(event.target.value);
								setNote(null);
							}}
							autoComplete="off"
							spellCheck={false}
						/>
					</div>
					<div className="mfield">
						<span className="lab">
							{note === "saved" ? <span className="mdim">Saved</span> : null}
							{note !== null && note !== "saved" ? (
								<span
									className="merr"
									role="alert"
									data-testid="gateway-save-error"
								>
									{note.error}
								</span>
							) : null}
						</span>
						<button
							type="submit"
							className="mbtn small primary"
							disabled={saving || !changed}
							data-testid="gateway-save"
						>
							Save
						</button>
					</div>
				</form>
				<div className="mcard">
					<div className="mfield">
						<span className="lab">Connection</span>
						<span className="end">
							<Dot tone={status.tone} />
							<span className="val">{status.text}</span>
							<button
								type="button"
								className="mbtn small"
								disabled={answered === undefined || connecting}
								onClick={onCheck}
								data-testid="gateway-check"
							>
								Check
							</button>
						</span>
					</div>
				</div>
				<div className="mpad">
					<button
						type="button"
						className="mbtn danger wide"
						onClick={() => setForgetting(true)}
						data-testid="gateway-forget"
					>
						Forget gateway
					</button>
				</div>
				{failure !== undefined ? (
					<FailureStrip failure={failure} onRetry={onSwitch} />
				) : null}
			</div>
			{current ? null : (
				<footer className="mfooter">
					{/* One primary at a time: while there are edits to save, Save is the one. */}
					<button
						type="button"
						className={`mbtn wide${changed ? "" : " primary"}`}
						disabled={connecting}
						onClick={onSwitch}
						data-testid="gateway-switch"
					>
						{connecting ? "Connecting…" : "Switch"}
					</button>
				</footer>
			)}
			{forgetting ? (
				<BottomSheet
					testId="gateway-forget-sheet"
					title={`Forget ${gatewayLabel(gateway)}?`}
					onClose={() => setForgetting(false)}
					footer={
						<>
							<span className="spacer" />
							<button
								type="button"
								className="mbtn small"
								onClick={() => setForgetting(false)}
							>
								Cancel
							</button>
							<button
								type="button"
								className="mbtn small danger"
								onClick={() => void forget()}
								data-testid="gateway-forget-confirm"
							>
								Forget
							</button>
						</>
					}
				>
					<div className="mpad">
						<span className="mdim">Removes it from this list.</span>
					</div>
				</BottomSheet>
			) : null}
		</>
	);
}

/** Asks only for an address: the gateway's own page signs the person in once the app is on it. */
function ConnectGatewaySheet({ onClose }: { onClose: () => void }) {
	const [name, setName] = useState("");
	const [address, setAddress] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const stillOpen = useStillOpen();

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
			const answers = await probeMobileGateway(parsed.origin);
			if (!stillOpen()) return;
			if (answers) {
				// The webview moves to the gateway; the button stays busy until it does.
				await openSavedGateway(parsed.origin, name.trim());
				return;
			}
			setError(NO_ANSWER);
		} catch (caught) {
			setError(errorSentence(caught));
		}
		setBusy(false);
	};

	return (
		<BottomSheet testId="gateway-connect-sheet" title="Connect gateway" onClose={onClose}>
			<form className="msheet-form" onSubmit={(event) => void submit(event)} noValidate>
				<div className="msheet-field">
					<label htmlFor="connect-gateway-address">Address</label>
					<input
						id="connect-gateway-address"
						className="msheet-input mono"
						dir="ltr"
						inputMode="url"
						value={address}
						onChange={(event) => {
							setAddress(event.target.value);
							setError(null);
						}}
						autoComplete="off"
						spellCheck={false}
					/>
				</div>
				<div className="msheet-field">
					<label htmlFor="connect-gateway-name">Name</label>
					<input
						id="connect-gateway-name"
						className="msheet-input"
						value={name}
						placeholder="Optional"
						onChange={(event) => setName(event.target.value)}
						autoComplete="off"
					/>
				</div>
				{error !== null ? (
					<div className="merr" role="alert" data-testid="gateway-connect-error">
						{error}
					</div>
				) : null}
				<div className="msheet-actions" style={{ padding: "8px 0 0" }}>
					<span className="spacer" />
					<button type="button" className="mbtn small" onClick={onClose}>
						Cancel
					</button>
					<button
						type="submit"
						className="mbtn small primary"
						disabled={busy}
						data-testid="gateway-connect-submit"
					>
						{busy ? "Connecting…" : "Connect"}
					</button>
				</div>
			</form>
		</BottomSheet>
	);
}

/** The saved gateways of the mobile app (ADR 0048): tap one to switch, open one to edit it. */
export function MobileGateways({
	saved,
	onSaved,
	onLeave,
	activeDownRef,
}: {
	saved: SavedGateways;
	onSaved: (next: SavedGateways) => void;
	onLeave: () => void;
	activeDownRef?: RefObject<boolean> | undefined;
}) {
	const [answers, setAnswers] = useState<Record<string, boolean | undefined>>({});
	const [connecting, setConnecting] = useState<string | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const stillOpen = useStillOpen();
	const closeDetail = useCallback(() => setSelected(null), []);

	const check = useCallback(async (origin: string): Promise<boolean> => {
		// A new probe outdates an earlier "no answer" about the same gateway.
		setFailure((earlier) => (earlier?.origin === origin ? null : earlier));
		setAnswers((known) => ({ ...known, [origin]: undefined }));
		const answered = await probeMobileGateway(origin);
		setAnswers((known) => ({ ...known, [origin]: answered }));
		return answered;
	}, []);

	useEffect(() => {
		for (const gateway of saved.gateways) void check(gateway.origin);
	}, [saved.gateways, check]);

	const switchTo = async (origin: string): Promise<void> => {
		if (connecting !== null) return;
		setFailure(null);
		setConnecting(origin);
		try {
			const answered = await check(origin);
			if (!stillOpen()) return;
			if (answered) {
				// The webview moves to the gateway; the row says "connecting…" until it does.
				await openSavedGateway(origin);
				return;
			}
			setFailure({ origin, message: `No answer from ${gatewayHost(origin)}` });
		} catch (caught) {
			setFailure({ origin, message: errorSentence(caught) });
		}
		setConnecting(null);
	};

	useEffect(() => {
		if (activeDownRef === undefined) return;
		activeDownRef.current = saved.active !== null && answers[saved.active] === false;
	}, [activeDownRef, saved.active, answers]);

	const detail = saved.gateways.find((gateway) => gateway.origin === selected);

	return (
		<div className="compact" data-testid="mobile-gateways">
			<div className="compact-screen">
				{detail !== undefined ? (
					<GatewayDetail
						gateway={detail}
						current={detail.origin === saved.active}
						answered={answers[detail.origin]}
						connecting={connecting === detail.origin}
						failure={failure?.origin === detail.origin ? failure : undefined}
						onCheck={() => void check(detail.origin)}
						onSwitch={() => void switchTo(detail.origin)}
						onSaved={(next, origin) => {
							setSelected(origin);
							onSaved(next);
						}}
						onBack={closeDetail}
					/>
				) : (
					<>
						<ScreenHeader title="Gateways" onBack={onLeave} />
						<div className="mscroll plain">
							<div className="mgateways">
								{saved.gateways.map((gateway) => {
									const host = gatewayHost(gateway.origin);
									const current = gateway.origin === saved.active;
									const status = connection(
										answers[gateway.origin],
										current,
										connecting === gateway.origin,
									);
									return (
										<div key={gateway.origin}>
											<div className="msrow-wrap">
												<button
													type="button"
													className={`msrow${current ? " sel" : ""}`}
													aria-current={current ? "true" : undefined}
													onClick={() => {
														if (current) onLeave();
														else void switchTo(gateway.origin);
													}}
													data-testid={`saved-gateway-${host}`}
												>
													<span className="st">
														<span className="nm">
															{gatewayLabel(gateway)}
														</span>
														<span className="sub">
															<Dot tone={status.tone} />
															{gateway.name === ""
																? status.text
																: `${status.text} · ${host}`}
														</span>
													</span>
													{current ? <Tag tone="ok">active</Tag> : null}
												</button>
												<button
													type="button"
													className="msrow-more"
													aria-label={`Edit ${gatewayLabel(gateway)}`}
													onClick={() => setSelected(gateway.origin)}
													data-testid={`edit-gateway-${host}`}
												>
													<KebabIcon />
												</button>
											</div>
											{failure?.origin === gateway.origin ? (
												<FailureStrip
													failure={failure}
													onRetry={() => void switchTo(gateway.origin)}
												/>
											) : null}
										</div>
									);
								})}
							</div>
						</div>
						<footer className="mfooter">
							<button
								type="button"
								className="mbtn primary wide"
								onClick={() => setAdding(true)}
								data-testid="connect-gateway"
							>
								Connect gateway…
							</button>
						</footer>
					</>
				)}
			</div>
			{adding ? <ConnectGatewaySheet onClose={() => setAdding(false)} /> : null}
		</div>
	);
}
