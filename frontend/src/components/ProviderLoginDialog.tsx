import { useEffect, useState } from "react";
import { errorSentence } from "../bridge";
import type { ProviderAuthType, ProviderInfo } from "../bridge";
import { methodLabel, type AuthFlow, type AuthNotice } from "../providerData";
import { copyText } from "../lib/clipboard";
import { Button } from "./primitives";

export interface ProviderLoginController {
	authFlow: AuthFlow | undefined;
	authError: string | null;
	startLogin: (provider: ProviderInfo, method: ProviderAuthType) => Promise<void>;
	answerPrompt: (value: string, cancelled?: boolean) => Promise<void>;
	cancelLogin: () => Promise<void>;
	openUrl: (url: string) => Promise<void>;
}

interface Props {
	pending: ProviderInfo | null;
	settings: ProviderLoginController;
	onClose: () => void;
	onRetry?: (() => void) | undefined;
}

function CopyControl({ value, label, testId }: { value: string; label: string; testId: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<Button
			className="btn-sm"
			onClick={() => {
				void copyText(value).then((ok) => {
					if (!ok) return;
					setCopied(true);
					window.setTimeout(() => setCopied(false), 1200);
				});
			}}
			data-testid={testId}
		>
			{copied ? "Copied" : label}
		</Button>
	);
}

function NoticeView({
	notice,
	onOpenUrl,
}: {
	notice: AuthNotice;
	onOpenUrl: (url: string) => void;
}) {
	if (notice.kind === "info") {
		return (
			<div className="pdlg-notice" data-testid="provider-auth-notice-info">
				<span>{notice.message}</span>
				{(notice.links ?? []).map((link) => (
					<div className="row" key={link.url}>
						<span className="pdlg-url">{link.url}</span>
						<CopyControl
							value={link.url}
							label="Copy address"
							testId="provider-copy-url"
						/>
						<Button
							className="btn-sm"
							onClick={() => onOpenUrl(link.url)}
							data-testid={`auth-link-${link.url}`}
						>
							{link.label ?? "Open"}
						</Button>
					</div>
				))}
			</div>
		);
	}
	if (notice.kind === "auth_url") {
		return (
			<div className="pdlg-notice" data-testid="provider-auth-notice-url">
				{notice.instructions !== undefined && notice.instructions !== "" ? (
					<span>{notice.instructions}</span>
				) : null}
				<span className="pdlg-url">{notice.url}</span>
				<div className="row">
					<CopyControl
						value={notice.url}
						label="Copy address"
						testId="provider-copy-url"
					/>
					<Button
						className="btn-sm"
						onClick={() => onOpenUrl(notice.url)}
						data-testid="provider-auth-open-url"
					>
						Open
					</Button>
				</div>
			</div>
		);
	}
	return (
		<div className="pdlg-notice" data-testid="provider-auth-notice-code">
			<span style={{ fontSize: 12 }}>Enter this code where the provider asks:</span>
			<div className="row">
				<span className="pdlg-code" data-testid="provider-auth-user-code">
					{notice.userCode}
				</span>
				<CopyControl
					value={notice.userCode}
					label="Copy code"
					testId="provider-copy-code"
				/>
			</div>
			<span className="pdlg-url">{notice.verificationUri}</span>
			<div className="row">
				<CopyControl
					value={notice.verificationUri}
					label="Copy address"
					testId="provider-copy-url"
				/>
				<Button
					className="btn-sm"
					onClick={() => onOpenUrl(notice.verificationUri)}
					data-testid="provider-auth-open-url"
				>
					Open
				</Button>
			</div>
		</div>
	);
}
export function ProviderLoginDialog({ pending, settings, onClose, onRetry }: Props) {
	const flow = settings.authFlow;
	const provider = flow?.provider ?? pending;
	const [starting, setStarting] = useState<ProviderAuthType | undefined>(undefined);
	const [startError, setStartError] = useState<string | null>(null);
	const [answer, setAnswer] = useState("");
	const prompt = flow?.prompt;

	useEffect(() => {
		setAnswer("");
	}, [prompt?.promptId]);

	useEffect(() => {
		setStarting(undefined);
		setStartError(null);
	}, [pending?.id]);

	const outcome = flow?.outcome;
	const live = flow !== undefined && outcome === undefined;
	const busy = starting !== undefined || flow?.answering === true;

	const close = (): void => {
		onClose();
	};

	const cancelFlow = (): void => {
		const cancelling = settings.cancelLogin();
		onClose();
		void cancelling;
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (busy) return;
			event.preventDefault();
			if (live) cancelFlow();
			else close();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	if (provider === null) return null;

	const pick = async (method: ProviderAuthType): Promise<void> => {
		setStartError(null);
		setStarting(method);
		try {
			await settings.startLogin(provider, method);
			setStarting(undefined);
		} catch (caught) {
			setStarting(undefined);
			setStartError(errorSentence(caught));
		}
	};

	const submit = (): void => {
		if (prompt === undefined || flow?.answering === true) return;
		if (answer === "" && prompt.promptType !== "text") return;
		void settings.answerPrompt(answer, false);
	};

	const submitCancel = (): void => {
		if (flow?.answering === true) return;
		void settings.answerPrompt("", true);
	};

	const waitingOnCode = flow?.notices.some((notice) => notice.kind === "device_code") ?? false;
	const status =
		live && flow !== undefined
			? (flow.progress ??
				(prompt === undefined && !waitingOnCode
					? flow.answered
						? flow.method === "oauth"
							? "Finishing sign-in…"
							: "Saving the key…"
						: `Starting ${methodLabel(flow.method).toLowerCase()}…`
					: undefined))
			: undefined;

	return (
		<>
			<div
				className="scrim pdlg-scrim"
				onClick={() => {
					if (!live) close();
				}}
			/>
			<div
				className="pdlg"
				role="dialog"
				aria-modal="true"
				aria-label={`Connect ${provider.name}`}
				data-testid="provider-login-dialog"
			>
				<div className="pdlg-head">
					<span>Connect {provider.name}</span>
					{flow !== undefined ? (
						<span className="tag mute">{methodLabel(flow.method)}</span>
					) : null}
					{!live ? (
						<button
							type="button"
							className="hact"
							onClick={close}
							aria-label="Close"
							style={{ marginLeft: "auto" }}
						>
							×
						</button>
					) : null}
				</div>
				<div className="pdlg-body">
					<div className="dim" style={{ fontSize: 12 }}>
						{outcome?.ok === true
							? "Connected. Its models are in the picker now."
							: "A key or a sign-in is stored on this install, for every workspace."}
					</div>
					{flow === undefined ? (
						<>
							{starting !== undefined ? (
								<div className="pdlg-status" data-testid="provider-starting">
									Starting {methodLabel(starting).toLowerCase()}…
								</div>
							) : null}
							{startError !== null ? (
								<div
									className="pdlg-error"
									role="alert"
									data-testid="provider-start-error"
								>
									{startError}
								</div>
							) : null}
							<div className="pdlg-options">
								{provider.authTypes.map((method) => (
									<Button
										key={method}
										className="pdlg-option"
										disabled={starting !== undefined}
										onClick={() => void pick(method)}
										data-testid={`provider-method-${method}`}
									>
										<span>{methodLabel(method)}</span>
										<span className="dim" style={{ fontSize: 12 }}>
											{method === "oauth"
												? "sign in with the provider"
												: "paste a key"}
										</span>
									</Button>
								))}
							</div>
						</>
					) : outcome?.ok === true ? (
						<div className="pdlg-outcome" data-testid="provider-auth-done">
							{provider.name} connected.
						</div>
					) : outcome !== undefined ? (
						<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<div style={{ fontSize: 13, fontWeight: 600 }}>Could not connect.</div>
							<div
								className="pdlg-error"
								role="alert"
								data-testid="provider-auth-error"
							>
								{outcome.message}
							</div>
							<Button
								className="btn-sm"
								onClick={() => onRetry?.()}
								data-testid="provider-auth-retry"
							>
								Try again
							</Button>
						</div>
					) : (
						<>
							{flow.notices.map((notice, index) => (
								<NoticeView
									key={`${notice.kind}-${index}`}
									notice={notice}
									onOpenUrl={(url) => void settings.openUrl(url)}
								/>
							))}
							{prompt !== undefined ? (
								<div className="pdlg-prompt">
									<div className="field-label">{prompt.message}</div>
									{prompt.promptType === "select" ? (
										<div className="pdlg-options">
											{(prompt.options ?? []).map((option) => (
												<Button
													key={option.id}
													className="pdlg-option"
													disabled={flow.answering}
													onClick={() =>
														void settings.answerPrompt(option.id, false)
													}
													data-testid={`provider-prompt-option-${option.id}`}
												>
													<span>{option.label}</span>
													{option.description !== undefined ? (
														<span className="dim">
															{option.description}
														</span>
													) : null}
												</Button>
											))}
										</div>
									) : (
										<input
											className="gw-input mono"
											dir={
												prompt.promptType === "secret" ||
												prompt.promptType === "manual_code"
													? "ltr"
													: "auto"
											}
											type={
												prompt.promptType === "secret" ||
												prompt.promptType === "manual_code"
													? "password"
													: "text"
											}
											value={answer}
											autoFocus
											autoComplete="off"
											spellCheck={false}
											placeholder={prompt.placeholder}
											aria-label={prompt.message}
											disabled={flow.answering}
											onChange={(event) => setAnswer(event.target.value)}
											onKeyDown={(event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													submit();
												}
											}}
											data-testid="provider-auth-input"
										/>
									)}
									<div className="row">
										<Button
											className="btn-sm"
											disabled={flow.answering}
											onClick={submitCancel}
											data-testid="provider-prompt-cancel"
										>
											Cancel
										</Button>
										{prompt.promptType !== "select" ? (
											<Button
												variant="primary"
												className="btn-sm"
												disabled={
													flow.answering ||
													(answer === "" && prompt.promptType !== "text")
												}
												onClick={submit}
												data-testid="provider-prompt-answer"
											>
												{flow.answering
													? prompt.promptType === "secret"
														? "Saving…"
														: "Checking…"
													: prompt.promptType === "secret"
														? "Save"
														: "Continue"}
											</Button>
										) : null}
									</div>
								</div>
							) : null}
							{status !== undefined ? (
								<div className="pdlg-status" data-testid="provider-auth-status">
									{status}
								</div>
							) : null}
							{settings.authError !== null ? (
								<div
									className="pdlg-error"
									role="alert"
									data-testid="provider-auth-error"
								>
									{settings.authError}
								</div>
							) : null}
						</>
					)}
				</div>
				<div className="pdlg-foot">
					{flow === undefined ? (
						<Button className="btn-sm" onClick={close}>
							Cancel
						</Button>
					) : outcome === undefined ? (
						<Button
							className="btn-sm"
							onClick={cancelFlow}
							data-testid="provider-cancel-flow"
						>
							Cancel sign-in
						</Button>
					) : (
						<Button
							variant="primary"
							className="btn-sm"
							onClick={close}
							data-testid="provider-auth-close"
						>
							Close
						</Button>
					)}
				</div>
			</div>
		</>
	);
}
