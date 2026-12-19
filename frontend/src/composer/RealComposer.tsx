import { useEffect, useRef, useState, type RefObject } from "react";
import type { CommandRegistry } from "../commands";
import type { InputCapabilities, SlashCommand } from "../bridge";
import { formatContext } from "../lib/format";
import { AttachIcon } from "../components/icons";
import { SlashMenu, stepSlashIndex } from "./SlashMenu";
import {
	authenticatedModelProviders,
	formatAttachmentSize,
	formatDraftStamp,
	inheritedPinLabel,
	thinkingLevelsFor,
	type ComposerAttachment,
	type ComposerBlocked,
	type ComposerChips,
	type ComposerPins,
	type QueuedRow,
} from "../gatewayData";

interface Props {
	commands: CommandRegistry;
	picker: "model" | "agent" | "all" | null;
	keyboardSend: boolean;
	input: InputCapabilities;
	slashCommands: SlashCommand[];
	ambient?: "harness-down" | "reconnecting" | undefined;
	workerError?: string | undefined;
	harnessDown?: boolean | undefined;
	contextUsed?: number | undefined;
	contextWindow?: number | undefined;
	text: string;
	onText: (value: string) => void;
	attachments: ComposerAttachment[];
	onRemoveAttachment: (key: string) => void;
	queuedRows: QueuedRow[];
	onCancelQueued: (submissionId: string) => void;
	draftStamp: number | undefined;
	chips: ComposerChips;
	pins: ComposerPins;
	blocked: ComposerBlocked;
	running: boolean;
	working: boolean;
	sending: boolean;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	fileInputRef: RefObject<HTMLInputElement | null>;
	focusSignal: number;
	compact?: boolean | undefined;
}

export function RealComposer({
	commands,
	picker,
	keyboardSend,
	input,
	slashCommands,
	ambient,
	workerError,
	harnessDown = false,
	contextUsed,
	contextWindow,
	text,
	onText,
	attachments,
	onRemoveAttachment,
	queuedRows,
	onCancelQueued,
	draftStamp,
	chips,
	pins,
	blocked,
	running,
	working,
	sending,
	inputRef,
	fileInputRef,
	focusSignal,
	compact = false,
}: Props) {
	const wrapperRef = useRef<HTMLDivElement>(null);
	const [filter, setFilter] = useState("");
	const slashWord = /^\/(\S*)$/.exec(text);
	const slashKey = slashWord?.[1] ?? null;
	const slashMatches =
		slashKey === null
			? []
			: slashCommands.filter((command) => command.name.startsWith(slashKey));
	const [slashIndex, setSlashIndex] = useState(0);
	const [slashHiddenFor, setSlashHiddenFor] = useState<string | null>(null);
	const visibleSlash = slashKey !== null && slashHiddenFor !== slashKey ? slashMatches : [];
	const clampedSlash =
		visibleSlash.length === 0 ? 0 : Math.min(slashIndex, visibleSlash.length - 1);
	const slashOpen = visibleSlash.length > 0;
	useEffect(() => {
		setSlashIndex(0);
	}, [slashKey]);

	useEffect(() => {
		const element = inputRef.current;
		if (element === null) return;
		element.style.height = "auto";
		const line = compact ? 19 : 14 * 1.5;
		const min = compact ? 44 : line * 3;
		const max = compact ? 130 : line * 8;
		const scroll = element.scrollHeight;
		element.style.height = `${Math.min(Math.max(scroll, min), max)}px`;
		element.style.overflowY = scroll > max ? "auto" : "hidden";
	}, [text, inputRef, compact]);

	useEffect(() => {
		if (focusSignal <= 0) return;
		inputRef.current?.focus();
	}, [focusSignal, inputRef]);

	useEffect(() => {
		if (picker === null) return;
		const onPointerDown = (event: MouseEvent) => {
			if (
				wrapperRef.current !== null &&
				event.target instanceof Node &&
				!wrapperRef.current.contains(event.target)
			) {
				void commands.run("composer.close.picker");
			}
		};
		document.addEventListener("mousedown", onPointerDown);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
		};
	}, [picker, commands]);

	useEffect(() => {
		if (picker !== "model") setFilter("");
	}, [picker]);

	const uploadingCount = attachments.filter((item) => item.status === "uploading").length;

	const modelProviders = authenticatedModelProviders(pins.providers);
	const models = modelProviders.flatMap((provider) =>
		provider.models.map((model) => ({ provider, model })),
	);
	const effectiveProvider = pins.agent?.provider || pins.defaultModel?.provider || "";
	const effectiveModelId = pins.agent?.modelId || pins.defaultModel?.modelId || "";
	const modelValue =
		effectiveProvider !== "" && effectiveModelId !== ""
			? `${effectiveProvider}/${effectiveModelId}`
			: "";
	const currentThinking = chips.thinking === "none" ? "" : chips.thinking;
	const supportedLevels = thinkingLevelsFor(pins.providers, effectiveProvider, effectiveModelId);
	const levels =
		supportedLevels.length > 0
			? supportedLevels
			: currentThinking !== ""
				? [currentThinking]
				: [];
	const staleModel =
		modelValue !== "" &&
		!models.some(({ provider, model }) => `${provider.id}/${model.id}` === modelValue);
	const staleAgent =
		pins.agents.length > 0 &&
		chips.agent !== "" &&
		!pins.agents.some((agent) => agent.name === chips.agent);
	const needle = filter.trim().toLowerCase();
	const filteredProviders = modelProviders
		.map((provider) => ({
			provider,
			models: provider.models.filter((model) => {
				if (needle === "") return true;
				return (
					model.id.toLowerCase().includes(needle) ||
					model.name.toLowerCase().includes(needle) ||
					provider.name.toLowerCase().includes(needle)
				);
			}),
		}))
		.filter((group) => group.models.length > 0);
	const noMatches = filteredProviders.length === 0;

	const showStop = running || sending;
	const status = sending
		? "Sending…"
		: uploadingCount > 0
			? "Uploading…"
			: working
				? "Working…"
				: "";

	const disabled = blocked !== null || sending || harnessDown;
	const sendOnEnter = input.pointer !== "coarse";
	const compactSummary = [chips.agent, chips.model, chips.thinking]
		.filter((part) => part !== "")
		.join(" · ");
	const contextText = contextUsed === undefined ? "" : formatContext(contextUsed, contextWindow);
	const contextShort =
		contextUsed === undefined
			? ""
			: contextWindow !== undefined && contextWindow > 0
				? `${Math.round((contextUsed / contextWindow) * 100)}%`
				: contextText;
	const noteText = pins.subagent
		? "set by its creator"
		: staleModel || staleAgent
			? "not available here"
			: "";
	const draftLine =
		(text !== "" || attachments.length > 0) && draftStamp !== undefined
			? `draft · ${formatDraftStamp(draftStamp)}`
			: "";
	const metaLine = [status, draftLine, noteText].filter((part) => part !== "").join(" · ");
	const compactContextCompact =
		contextUsed !== undefined &&
		contextWindow !== undefined &&
		contextUsed / contextWindow >= 0.7;

	return (
		<div className="composer-wrap" ref={wrapperRef}>
			{ambient === undefined ? null : (
				<div className="ambient-row">
					<span
						className="ambient-pill"
						data-slot="status-pill"
						data-state={ambient}
						title={ambient === "harness-down" ? workerError : undefined}
						data-testid="ambient-pill"
					>
						{ambient === "harness-down" ? "harness down" : "reconnecting"}
					</span>
				</div>
			)}
			{slashOpen ? (
				<SlashMenu
					commands={visibleSlash}
					highlighted={clampedSlash}
					onHighlight={setSlashIndex}
					onSelect={(invocation) => {
						setSlashHiddenFor(null);
						onText(invocation);
					}}
				/>
			) : null}
			{queuedRows.length > 0 ? (
				<div className="queued-rows" data-testid="queued-rows">
					{queuedRows.map((row) => {
						const submissionId = row.submissionId;
						const disabled =
							row.optimistic || submissionId === undefined || row.cancelling === true;
						return (
							<div
								key={row.key}
								className={`queued-row${row.cancelling === true ? " is-cancelling" : ""}`}
								data-testid={
									submissionId === undefined
										? `queued-optimistic-${row.key}`
										: `queued-${submissionId}`
								}
								data-mode={row.mode}
							>
								<span className="tag">
									{row.mode === "steer" ? "steer" : "queued"}
								</span>
								<span className="qt" dir="auto">
									{row.text}
								</span>
								{!running && !row.optimistic ? (
									<span className="queued-note">waiting for the next turn</span>
								) : null}
								<button
									type="button"
									className="x"
									aria-label="Cancel queued message"
									data-testid={
										submissionId === undefined
											? `queued-cancel-pending-${row.key}`
											: `queued-cancel-${submissionId}`
									}
									disabled={disabled}
									onClick={() => {
										if (submissionId !== undefined) {
											onCancelQueued(submissionId);
										}
									}}
								>
									×
								</button>
							</div>
						);
					})}
				</div>
			) : null}
			<div className={`composer${blocked !== null ? " is-blocked" : ""}`}>
				{attachments.length > 0 ? (
					<div className="att-row" data-testid="composer-attachments">
						{attachments.map((attachment) => (
							<span
								key={attachment.key}
								className={`att att-${attachment.status}`}
								data-testid={`attachment-${attachment.key}`}
								data-status={attachment.status}
								title={attachment.error ?? attachment.name}
							>
								<span className="nm mono">{attachment.name}</span>
								<span className="sz">{formatAttachmentSize(attachment.size)}</span>
								{attachment.status === "uploading" ? (
									<span className="att-status">uploading</span>
								) : null}
								{attachment.status === "failed" ? (
									<span className="att-status att-err">
										{attachment.error ?? "failed"}
									</span>
								) : null}
								<button
									type="button"
									className="x"
									aria-label={`Remove ${attachment.name}`}
									data-testid={`attachment-remove-${attachment.key}`}
									onClick={() => onRemoveAttachment(attachment.key)}
								>
									×
								</button>
							</span>
						))}
					</div>
				) : null}
				<textarea
					ref={inputRef}
					className="composer-in"
					rows={3}
					placeholder={
						harnessDown ? "The harness is down" : "Ask for a change, or paste a path…"
					}
					value={text}
					dir="auto"
					onChange={(event) => onText(event.target.value)}
					onKeyDown={(event) => {
						const composing = event.nativeEvent.isComposing || event.keyCode === 229;
						if (slashOpen) {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setSlashIndex((current) =>
									stepSlashIndex(current, 1, visibleSlash.length),
								);
								return;
							}
							if (event.key === "ArrowUp") {
								event.preventDefault();
								setSlashIndex((current) =>
									stepSlashIndex(current, -1, visibleSlash.length),
								);
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								setSlashHiddenFor(slashKey);
								return;
							}
							if (event.key === "Enter" && !event.shiftKey && !composing) {
								const match = visibleSlash[clampedSlash];
								if (match !== undefined) {
									event.preventDefault();
									setSlashHiddenFor(null);
									onText(`/${match.name} `);
								}
								return;
							}
						}
						if (event.key !== "Enter" || composing) return;
						const mod = event.metaKey || event.ctrlKey;
						if (mod && keyboardSend && running) {
							event.preventDefault();
							void commands.run("composer.steer");
							return;
						}
						if (!event.shiftKey && !mod && sendOnEnter) {
							event.preventDefault();
							void commands.run("composer.send");
						}
					}}
					disabled={disabled}
					data-testid="composer-input"
					aria-label="Message"
					role="combobox"
					aria-expanded={slashOpen}
					aria-controls={slashOpen ? "slash-menu-listbox" : undefined}
					aria-autocomplete="list"
					aria-activedescendant={slashOpen ? `slash-option-${clampedSlash}` : undefined}
				/>
				<input
					ref={fileInputRef}
					type="file"
					multiple
					className="attach-input"
					data-testid="attach-input"
					aria-hidden="true"
					tabIndex={-1}
					onChange={(event) => {
						const files = Array.from(event.target.files ?? []);
						event.target.value = "";
						if (files.length > 0) {
							void commands.run("composer.upload", { files });
						}
					}}
				/>
				{compact ? (
					<>
						{metaLine !== "" ? (
							<div className="composer-meta-row">
								{status !== "" ? (
									<span
										className="composer-status mono"
										role="status"
										data-testid="composer-status"
									>
										{status}
									</span>
								) : null}
								{draftLine !== "" ? (
									<span className="draft-stamp mono" data-testid="draft-stamp">
										{draftLine}
									</span>
								) : null}
								{noteText !== "" ? (
									<span className="composer-note">{noteText}</span>
								) : null}
							</div>
						) : null}
						<div className="composer-bar composer-bar-compact">
							<button
								type="button"
								className="composer-attach compact-attach"
								aria-label="Attach"
								title="Attach"
								data-testid="attach"
								onClick={() => void commands.run("composer.attach")}
								disabled={!commands.available("composer.attach") || harnessDown}
							>
								<AttachIcon />
							</button>
							<button
								type="button"
								className="chip composer-summary"
								data-testid="composer-summary-chip"
								aria-haspopup="dialog"
								aria-expanded={picker === "all"}
								aria-label={`Agent, model and effort: ${compactSummary}`}
								title={
									contextText === ""
										? compactSummary
										: `${compactSummary} · ${contextText}`
								}
								onClick={() => void commands.run("composer.pick.all")}
								disabled={!commands.available("composer.pick.all")}
							>
								<span className="composer-summary-text">{compactSummary}</span>
								{contextUsed === undefined ? null : (
									<>
										<span
											className="sr-only"
											data-testid="composer-context"
											title={contextText}
											aria-label={contextText}
										>
											{contextText}
										</span>
										<span
											className="composer-summary-context mono"
											aria-hidden="true"
											title={contextText}
										>
											{contextShort}
										</span>
									</>
								)}
								<span className="tri" aria-hidden="true" />
							</button>
							{compactContextCompact ? (
								<button
									type="button"
									className="composer-compact"
									data-testid="composer-compact"
									disabled={!commands.available("session.compact")}
									onClick={() => void commands.run("session.compact")}
								>
									Compact
								</button>
							) : null}
							{showStop ? (
								<>
									<button
										type="button"
										className="btn btn-sm composer-stop"
										onClick={() => void commands.run("session.stop")}
										disabled={!commands.available("session.stop")}
										aria-label="Stop"
										data-testid="composer-stop"
									>
										Stop
									</button>
									{running ? (
										<>
											<button
												type="button"
												className="btn btn-sm composer-queue"
												onClick={() => void commands.run("composer.queue")}
												disabled={
													!commands.available("composer.queue") ||
													harnessDown
												}
												data-testid="queue-send"
											>
												Queue
											</button>
											<button
												type="button"
												className="btn btn-sm primary composer-steer"
												onClick={() => void commands.run("composer.steer")}
												disabled={
													!commands.available("composer.steer") ||
													harnessDown
												}
												data-testid="steer-send"
											>
												Steer
											</button>
										</>
									) : null}
								</>
							) : (
								<button
									type="button"
									className="send"
									onClick={() => void commands.run("composer.send")}
									disabled={!commands.available("composer.send") || harnessDown}
									aria-label="Send"
									data-testid="send"
								>
									↑
								</button>
							)}
						</div>
					</>
				) : (
					<div className="composer-bar">
						<button
							type="button"
							className="btn btn-sm composer-attach"
							data-testid="attach"
							onClick={() => void commands.run("composer.attach")}
							disabled={!commands.available("composer.attach") || harnessDown}
						>
							Attach
						</button>
						<button
							type="button"
							className="chip"
							data-testid="agent-chip"
							onClick={() => void commands.run("composer.pick.agent")}
							aria-expanded={picker === "agent"}
							disabled={!commands.available("composer.pick.agent")}
						>
							{chips.agent}
							<span className="tri" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="chip mono"
							data-testid="model-chip"
							onClick={() => void commands.run("composer.pick.model")}
							aria-expanded={picker === "model"}
							disabled={!commands.available("composer.pick.model")}
						>
							{chips.model}
							<span className="tri" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="chip"
							data-testid="effort-chip"
							onClick={() => void commands.run("composer.pick.effort")}
							aria-expanded={picker === "model"}
							disabled={!commands.available("composer.pick.effort")}
						>
							{chips.thinking}
							<span className="tri" aria-hidden="true" />
						</button>
						{noteText !== "" ? <span className="composer-note">{noteText}</span> : null}
						<span className="spacer" />
						{status !== "" ? (
							<span
								className="composer-status mono"
								role="status"
								data-testid="composer-status"
							>
								{status}
							</span>
						) : null}
						{draftLine !== "" ? (
							<span className="draft-stamp mono" data-testid="draft-stamp">
								{draftLine}
							</span>
						) : null}
						{showStop ? (
							<>
								<button
									type="button"
									className="btn btn-sm composer-stop"
									onClick={() => void commands.run("session.stop")}
									disabled={!commands.available("session.stop")}
									aria-label="Stop"
									data-testid="composer-stop"
								>
									Stop
								</button>
								{running ? (
									<>
										<button
											type="button"
											className="btn btn-sm composer-queue"
											onClick={() => void commands.run("composer.queue")}
											disabled={
												!commands.available("composer.queue") || harnessDown
											}
											data-testid="queue-send"
										>
											Queue
										</button>
										<button
											type="button"
											className="btn btn-sm primary composer-steer"
											onClick={() => void commands.run("composer.steer")}
											disabled={
												!commands.available("composer.steer") || harnessDown
											}
											data-testid="steer-send"
										>
											Steer
										</button>
									</>
								) : null}
							</>
						) : (
							<button
								type="button"
								className="send"
								onClick={() => void commands.run("composer.send")}
								disabled={!commands.available("composer.send") || harnessDown}
								aria-label="Send"
								data-testid="send"
							>
								↑
							</button>
						)}
					</div>
				)}
				{!compact && contextUsed !== undefined ? (
					<div className="composer-context-row">
						<span data-testid="composer-context">{contextText}</span>
						{contextWindow !== undefined && contextUsed / contextWindow >= 0.7 ? (
							<button
								type="button"
								className="composer-compact"
								data-testid="composer-compact"
								disabled={!commands.available("session.compact")}
								onClick={() => void commands.run("session.compact")}
							>
								Compact
							</button>
						) : null}
					</div>
				) : null}
			</div>

			{!compact && picker === "model" ? (
				<div
					className="pop-pick"
					role="dialog"
					aria-label="Model and effort"
					data-testid="model-popover"
				>
					<div className="pp-h">
						<span>Model</span>
						<span>{pins.inherited.model ? "inherits install" : "pinned"}</span>
					</div>
					<div className="pp-search">
						<input
							autoFocus
							placeholder="Filter models"
							value={filter}
							onChange={(event) => setFilter(event.target.value)}
							data-testid="model-filter"
							aria-label="Filter models"
						/>
					</div>
					<div className="pp-list">
						<div className="pp-sec">
							<button
								type="button"
								className="pp-row pp-default-row"
								data-testid="model-default"
								onClick={() =>
									void commands.run("composer.set.model", {
										provider: "",
										modelId: "",
									})
								}
							>
								<span className="nm">Use the default</span>
							</button>
						</div>
						{filteredProviders.map(({ provider, models: groupModels }) => (
							<div className="pp-sec" key={provider.id}>
								<div className="pp-lab">{provider.name}</div>
								{groupModels.map((model) => {
									const value = `${provider.id}/${model.id}`;
									const selected = value === modelValue;
									return (
										<button
											type="button"
											key={model.id}
											className={`pp-row${selected ? " on" : ""}`}
											onClick={() =>
												void commands.run("composer.set.model", {
													provider: provider.id,
													modelId: model.id,
												})
											}
											data-testid={`model-option-${model.id}`}
										>
											<span className="nm">{model.id}</span>
											{selected ? (
												<span className="ck">✓</span>
											) : model.name !== model.id ? (
												<span className="desc">{model.name}</span>
											) : null}
										</button>
									);
								})}
							</div>
						))}
						{noMatches ? (
							<div className="pp-sec">
								<div className="pp-row">No matches</div>
							</div>
						) : null}
						{staleModel ? (
							<div className="pp-sec">
								<div className="pp-note">not available here</div>
							</div>
						) : null}
					</div>
					<div className="pp-sep" />
					<div className="pp-sec">
						<div className="pp-lab">Effort</div>
						<div className="seg">
							{levels.map((level) => (
								<button
									type="button"
									key={level}
									className={level === currentThinking ? "on" : ""}
									onClick={() =>
										void commands.run("composer.set.effort", {
											thinkingLevel: level,
										})
									}
									data-testid={`effort-${level}`}
								>
									{level}
								</button>
							))}
						</div>
						<button
							type="button"
							className="pp-default"
							data-testid="effort-default"
							onClick={() =>
								void commands.run("composer.set.effort", { thinkingLevel: "" })
							}
						>
							Use the default
						</button>
						{pins.agent?.thinkingRequested !== undefined &&
						pins.agent.thinkingRequested !== "" &&
						pins.agent.thinkingRequested !== currentThinking ? (
							<div className="pp-note">{`${pins.agent.thinkingRequested} was asked`}</div>
						) : null}
					</div>
					<div className="pp-f">
						<button
							type="button"
							data-testid="reset-defaults"
							onClick={() => void commands.run("composer.reset.pins")}
						>
							Reset to defaults
						</button>
						<span className="mono" style={{ fontSize: 11.5 }}>
							{inheritedPinLabel(pins.inherited)}
						</span>
					</div>
				</div>
			) : null}

			{!compact && picker === "agent" ? (
				<div
					className="pop-pick agent"
					role="dialog"
					aria-label="Agent"
					data-testid="agent-popover"
				>
					<div className="pp-h">
						<span>Agent</span>
						<span>{pins.inherited.agent ? "inherits install" : "pinned"}</span>
					</div>
					<div className="pp-sec">
						{pins.agents.map((agent) => {
							const selected = agent.name === chips.agent;
							return (
								<button
									type="button"
									key={agent.name}
									className={`pp-row${selected ? " on" : ""}`}
									onClick={() =>
										void commands.run("composer.set.agent", {
											definition: agent.name,
										})
									}
									data-testid={`agent-option-${agent.name}`}
								>
									<span className="nm">{agent.name}</span>
									{selected ? (
										<span className="ck">✓</span>
									) : agent.description !== undefined ||
									  agent.source !== undefined ? (
										<span className="desc">
											{agent.description ?? agent.source}
										</span>
									) : null}
								</button>
							);
						})}
						<button
							type="button"
							className="pp-row pp-default-row"
							data-testid="agent-default"
							onClick={() =>
								void commands.run("composer.set.agent", { definition: "" })
							}
						>
							<span className="nm">Use the default</span>
						</button>
						{staleAgent ? <div className="pp-note">definition is gone</div> : null}
					</div>
					<div className="pp-f">
						<button
							type="button"
							data-testid="reset-defaults"
							onClick={() => void commands.run("composer.reset.pins")}
						>
							Reset to defaults
						</button>
						<span className="mono" style={{ fontSize: 11.5 }}>
							{inheritedPinLabel(pins.inherited)}
						</span>
					</div>
				</div>
			) : null}

			{compact && picker === "all" ? (
				<div
					className="pop-pick combined"
					role="dialog"
					aria-label="Agent, model and effort"
					data-testid="composer-sheet"
				>
					<div className="pp-h">
						<span>Agent, model and effort</span>
						<span>{inheritedPinLabel(pins.inherited)}</span>
					</div>
					<div className="pp-combined-body">
						<section className="pp-sec" aria-label="Agent">
							<div className="pp-lab">Agent</div>
							{pins.agents.map((agent) => {
								const selected = agent.name === chips.agent;
								return (
									<button
										type="button"
										key={agent.name}
										className={`pp-row${selected ? " on" : ""}`}
										onClick={() =>
											void commands.run("composer.set.agent", {
												definition: agent.name,
											})
										}
										data-testid={`agent-option-${agent.name}`}
									>
										<span className="nm">{agent.name}</span>
										{selected ? (
											<span className="ck">✓</span>
										) : agent.description !== undefined ||
										  agent.source !== undefined ? (
											<span className="desc">
												{agent.description ?? agent.source}
											</span>
										) : null}
									</button>
								);
							})}
							<button
								type="button"
								className="pp-row pp-default-row"
								data-testid="agent-default"
								onClick={() =>
									void commands.run("composer.set.agent", { definition: "" })
								}
							>
								<span className="nm">Use the default</span>
							</button>
							{staleAgent ? <div className="pp-note">definition is gone</div> : null}
						</section>
						<section className="pp-sec" aria-label="Model">
							<div className="pp-lab">Model</div>
							<div className="pp-search">
								<input
									placeholder="Filter models"
									value={filter}
									onChange={(event) => setFilter(event.target.value)}
									data-testid="model-filter"
									aria-label="Filter models"
								/>
							</div>
							<button
								type="button"
								className="pp-row pp-default-row"
								data-testid="model-default"
								onClick={() =>
									void commands.run("composer.set.model", {
										provider: "",
										modelId: "",
									})
								}
							>
								<span className="nm">Use the default</span>
							</button>
							{filteredProviders.map(({ provider, models: groupModels }) => (
								<div className="pp-group" key={provider.id}>
									<div className="pp-lab">{provider.name}</div>
									{groupModels.map((model) => {
										const value = `${provider.id}/${model.id}`;
										const selected = value === modelValue;
										return (
											<button
												type="button"
												key={model.id}
												className={`pp-row${selected ? " on" : ""}`}
												onClick={() =>
													void commands.run("composer.set.model", {
														provider: provider.id,
														modelId: model.id,
													})
												}
												data-testid={`model-option-${model.id}`}
											>
												<span className="nm">{model.id}</span>
												{selected ? (
													<span className="ck">✓</span>
												) : model.name !== model.id ? (
													<span className="desc">{model.name}</span>
												) : null}
											</button>
										);
									})}
								</div>
							))}
							{noMatches ? <div className="pp-row">No matches</div> : null}
							{staleModel ? <div className="pp-note">not available here</div> : null}
						</section>
						<section className="pp-sec" aria-label="Effort">
							<div className="pp-lab">Effort</div>
							<div className="seg">
								{levels.map((level) => (
									<button
										type="button"
										key={level}
										className={level === currentThinking ? "on" : ""}
										onClick={() =>
											void commands.run("composer.set.effort", {
												thinkingLevel: level,
											})
										}
										data-testid={`effort-${level}`}
									>
										{level}
									</button>
								))}
							</div>
							<button
								type="button"
								className="pp-default"
								data-testid="effort-default"
								onClick={() =>
									void commands.run("composer.set.effort", { thinkingLevel: "" })
								}
							>
								Use the default
							</button>
							{pins.agent?.thinkingRequested !== undefined &&
							pins.agent.thinkingRequested !== "" &&
							pins.agent.thinkingRequested !== currentThinking ? (
								<div className="pp-note">{`${pins.agent.thinkingRequested} was asked`}</div>
							) : null}
						</section>
					</div>
					<div className="pp-f">
						<button
							type="button"
							data-testid="reset-defaults"
							onClick={() => void commands.run("composer.reset.pins")}
						>
							Reset to defaults
						</button>
						<span className="mono" style={{ fontSize: 11.5 }}>
							{inheritedPinLabel(pins.inherited)}
						</span>
					</div>
				</div>
			) : null}
		</div>
	);
}
