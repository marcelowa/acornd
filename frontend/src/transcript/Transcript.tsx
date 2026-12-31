import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Block, EntryView, WireSecretEvent } from "../wire";
import type { CommandRegistry } from "../commands";
import type { AnsweredSecret } from "../pendingSecrets";
import { SecretAnswered, SecretCard, type SecretCardActions } from "../components/SecretCard";
import { transcriptRows } from "./secretRows";
import { useSecretCards } from "./useSecretCards";
import { errorDiagnosticCount, toolFoldOf } from "../wire";
import { Dot, Kbd } from "../components/primitives";
import { Markdown } from "./markdown";
import { AnchoredMenu } from "../compact/AnchoredMenu";
import { KebabIcon } from "../components/icons";
import type { AnchorRect } from "../lib/anchor";

export function Prose({ text, live = false }: { text: string; live?: boolean }) {
	return (
		<Markdown streaming={live} live={live}>
			{text}
		</Markdown>
	);
}

export function ThinkingBlock({
	text,
	defaultOpen = false,
	live = false,
	expanded,
	onExpandedChange,
	onCopy,
}: {
	text: string;
	defaultOpen?: boolean;
	live?: boolean;
	expanded?: boolean | undefined;
	onExpandedChange?: ((expanded: boolean) => void) | undefined;
	onCopy?: (() => void | Promise<void>) | undefined;
}) {
	const [own, setOwn] = useState<boolean | null>(null);
	const open = own ?? expanded ?? (defaultOpen || live);
	const toggle = (): void => {
		const next = !open;
		setOwn(next);
		onExpandedChange?.(next);
	};
	const lines = text.split(/\n+/).filter((line) => line.trim() !== "").length;
	return (
		<div className="think-card">
			<div className="think-head">
				<button
					type="button"
					className={`think-c${open ? " open" : ""}`}
					onClick={toggle}
					aria-expanded={open}
					data-testid="thinking-toggle"
					data-live={live ? "true" : undefined}
				>
					<span className="tri" aria-hidden="true" />
					<span>Thinking</span>
					<span className="meta">
						{lines} {lines === 1 ? "line" : "lines"}
					</span>
				</button>
				{onCopy === undefined ? null : (
					<button
						type="button"
						className="hact think-copy"
						aria-label="Copy thinking"
						onClick={() => {
							void onCopy();
						}}
					>
						Copy
					</button>
				)}
			</div>
			{open ? (
				<div className="think" dir="auto" style={{ marginTop: 8 }}>
					<div className="think-h" dir="ltr">
						Thinking
					</div>
					<span className="think-text" dir="auto">
						{text}
					</span>
				</div>
			) : null}
		</div>
	);
}

function lineClass(line: string): string {
	if (/(^|\s)-\s/.test(line) || /:\s*-\s/.test(line)) return "line del";
	if (/(^|\s)\+\s/.test(line) || /:\s*\+\s/.test(line)) return "line add";
	return "line";
}

export function ToolBlock({
	block,
	showCopy = true,
	onCopy,
	expanded: asked,
	onExpandedChange,
}: {
	block: Extract<Block, { kind: "tool" }>;
	showCopy?: boolean;
	onCopy?: ((text: string) => void | Promise<void>) | undefined;
	expanded?: boolean | undefined;
	onExpandedChange?: ((expanded: boolean) => void) | undefined;
}) {
	const [own, setOwn] = useState(false);
	const expanded = asked ?? own;
	const tone = block.status === "failed" ? "err" : block.status === "running" ? "run" : "ok";
	const cls = [
		"tool",
		block.status === "running" ? "live" : "",
		block.status === "failed" ? "failed" : "",
	]
		.filter(Boolean)
		.join(" ");
	const fold = toolFoldOf(block.output, block.status, expanded);
	const errorCount = errorDiagnosticCount(block.diagnostics);
	const toggle = (): void => {
		const next = !expanded;
		setOwn(next);
		onExpandedChange?.(next);
	};
	return (
		<div
			className={cls}
			data-testid={`tool-${block.name}`}
			data-status={block.status}
			dir="ltr"
		>
			<div className="tool-head" dir="ltr">
				<Dot tone={tone} />
				<span className="cmd">{block.name}</span>
				{block.args !== "" ? <span className="args">{block.args}</span> : null}
				<span className="spacer" />
				{block.status === "failed" ? (
					<span
						className="tag"
						style={{
							color: "var(--err)",
							borderColor: "color-mix(in srgb, var(--err) 40%, transparent)",
						}}
					>
						{errorCount > 0
							? `${errorCount} ${errorCount === 1 ? "error" : "errors"}`
							: "failed"}
					</span>
				) : null}
				{showCopy ? (
					<button
						type="button"
						className="hact"
						aria-label="Copy tool output"
						onClick={
							onCopy === undefined
								? undefined
								: () => {
										void onCopy(block.output);
									}
						}
					>
						Copy
					</button>
				) : null}
			</div>
			{fold.visible.length > 0 ? (
				<div className="tool-body" dir="ltr">
					{fold.visible.map((line, index) => (
						<div key={index} className={lineClass(line)}>
							{line}
						</div>
					))}
				</div>
			) : null}
			{block.status === "running" ? (
				<div className="tool-running-dots" data-testid="tool-running">
					<span className="working-dots" aria-hidden="true">
						<i />
						<i />
						<i />
					</span>
				</div>
			) : null}
			{fold.foldable ? (
				<button
					type="button"
					className="tool-foot"
					onClick={toggle}
					aria-expanded={expanded}
					data-testid={`tool-fold-${block.id}`}
				>
					{expanded ? "Show less" : `${fold.hidden} more lines`}
					<span className="tri" aria-hidden="true" />
				</button>
			) : null}
		</div>
	);
}

function EntryActions({
	id,
	commands,
	copyText,
	forkId,
	forkAllowed,
	extra,
	compact = false,
}: {
	id: string;
	commands: CommandRegistry;
	copyText: string;
	forkId: string;
	forkAllowed: boolean;
	extra?: ReactNode;
	compact?: boolean | undefined;
}) {
	const [anchor, setAnchor] = useState<AnchorRect | null>(null);
	if (compact) {
		return (
			<div className="entry-actions">
				{extra}
				<button
					type="button"
					className="hact entry-menu-button"
					aria-label="Message actions"
					title="Message actions"
					aria-haspopup="menu"
					aria-expanded={anchor !== null}
					data-testid={`entry-menu-${id}`}
					onClick={(event) => {
						const rect = event.currentTarget.getBoundingClientRect();
						setAnchor({
							left: rect.left,
							right: rect.right,
							top: rect.top,
							bottom: rect.bottom,
						});
					}}
				>
					<KebabIcon />
				</button>
				{anchor === null ? null : (
					<AnchoredMenu
						anchor={anchor}
						label="Message actions"
						testId={`entry-menu-popover-${id}`}
						onClose={() => setAnchor(null)}
					>
						<button
							type="button"
							role="menuitem"
							className="mcontext-row"
							onClick={() => {
								setAnchor(null);
								void commands.run("session.copy", { text: copyText });
							}}
						>
							<span>Copy</span>
						</button>
						{forkAllowed ? (
							<button
								type="button"
								role="menuitem"
								className="mcontext-row"
								onClick={() => {
									setAnchor(null);
									void commands.run("session.fork", { at: forkId });
								}}
							>
								<span>Fork</span>
							</button>
						) : null}
					</AnchoredMenu>
				)}
			</div>
		);
	}
	return (
		<div className="entry-actions">
			{extra}
			<button
				type="button"
				className="hact"
				onClick={() => {
					void commands.run("session.copy", { text: copyText });
				}}
			>
				Copy
			</button>
			{forkAllowed ? (
				<button
					type="button"
					className="hact"
					onClick={() => {
						void commands.run("session.fork", { at: forkId });
					}}
				>
					Fork
				</button>
			) : null}
		</div>
	);
}

function EntryFrame({
	id,
	children,
	commands,
	actionsVisible = false,
	live = false,
	copyText = "",
	showFork = true,
	showActions = true,
	pending = false,
	extraActions,
	compact = false,
}: {
	id: string;
	children: ReactNode;
	commands: CommandRegistry;
	actionsVisible?: boolean;
	live?: boolean;
	copyText?: string;
	showFork?: boolean;
	showActions?: boolean;
	pending?: boolean;
	extraActions?: ReactNode;
	compact?: boolean | undefined;
}) {
	const forkAllowed =
		showFork && !live && id !== "live" && commands.available("session.fork", { at: id });
	return (
		<div
			className={`entry${pending ? " pending" : ""}${actionsVisible ? " show-actions" : ""}`}
			data-testid={`entry-${id}`}
			data-live={live ? "true" : undefined}
			data-pending={pending ? "true" : undefined}
		>
			{children}
			{showActions && !live ? (
				<EntryActions
					id={id}
					commands={commands}
					copyText={copyText}
					forkId={id}
					forkAllowed={forkAllowed}
					extra={extraActions}
					compact={compact}
				/>
			) : null}
		</div>
	);
}

function copyTextOf(entry: Extract<EntryView, { kind: "assistant" }>): string {
	const text = entry.blocks
		.filter((block) => block.kind === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
	if (text !== "") return text;
	return entry.error ?? "";
}

export function AssistantEntry({
	entry,
	commands,
	actionsVisible = false,
	compact = false,
}: {
	entry: Extract<EntryView, { kind: "assistant" }>;
	commands: CommandRegistry;
	actionsVisible?: boolean;
	compact?: boolean | undefined;
}) {
	const [raw, setRaw] = useState(false);
	const hasText = entry.blocks.some((block) => block.kind === "text" && block.text !== "");
	const live = entry.live === true;
	const rawToggle =
		!live && hasText ? (
			<button
				type="button"
				className="hact raw-toggle"
				aria-pressed={raw}
				onClick={() => setRaw((value) => !value)}
			>
				{raw ? "Formatted" : "Raw"}
			</button>
		) : undefined;
	return (
		<EntryFrame
			id={entry.id}
			commands={commands}
			actionsVisible={actionsVisible}
			live={live}
			copyText={copyTextOf(entry)}
			extraActions={rawToggle}
			compact={compact}
		>
			{entry.blocks.map((block) => {
				if (block.kind === "thinking")
					return (
						<ThinkingBlock
							key={block.id}
							text={block.text}
							live={block.live === true}
							onCopy={() => {
								void commands.run("session.copy", { text: block.text });
							}}
						/>
					);
				if (block.kind === "text") {
					if (raw && !live) {
						return (
							<div
								key={block.id}
								className="prose raw-markdown"
								dir="auto"
								style={{ whiteSpace: "pre-wrap" }}
							>
								{block.text}
							</div>
						);
					}
					return <Prose key={block.id} text={block.text} live={block.live === true} />;
				}
				return null;
			})}
			{entry.error !== undefined ? (
				<div className="errbox">
					<div className="eh" dir="ltr">
						<Dot tone="err" />
						<span>Provider error</span>
						<span className="spacer" />
						<button
							type="button"
							className="hact boxed"
							onClick={() => {
								void commands.run("session.copy", { text: entry.error ?? "" });
							}}
						>
							Copy
						</button>
					</div>
					<div className="errbox-text" dir="auto">
						{entry.error}
					</div>
				</div>
			) : null}
		</EntryFrame>
	);
}

function SummaryCard({ markdown, commands }: { markdown: string; commands: CommandRegistry }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="summary-card" data-testid="summary-card">
			<div className="summary-head">
				<span className="title">Context compacted</span>
				<span className="spacer" />
				{markdown !== "" ? (
					<button
						type="button"
						className="hact"
						aria-expanded={open}
						onClick={() => setOpen((value) => !value)}
						data-testid="summary-toggle"
					>
						{open ? "Show less" : "Show summary"}
					</button>
				) : null}
				<button
					type="button"
					className="hact"
					aria-label="Copy summary"
					onClick={() => {
						void commands.run("session.copy", { text: markdown });
					}}
				>
					Copy
				</button>
			</div>
			<div className={`summary-body${open ? "" : " folded"}`}>
				<Markdown>{markdown}</Markdown>
			</div>
		</div>
	);
}

export interface TranscriptPaging {
	hasEarlier: boolean;
	loadingEarlier: boolean;
	onLoadEarlier: () => void;
	resetKey: string;
}

/** The open conversation's secret requests, shown where the agent asked. */
export interface TranscriptSecrets extends SecretCardActions {
	waiting: readonly WireSecretEvent[];
	answered: readonly AnsweredSecret[];
	jump?: string | undefined;
	focusValue?: boolean | undefined;
	onJumped?: (() => void) | undefined;
}

const NO_REQUESTS: readonly WireSecretEvent[] = [];
const NO_ANSWERS: readonly AnsweredSecret[] = [];

export function Transcript({
	entries,
	paging,
	commands,
	actionsVisible = false,
	compact = false,
	working = false,
	ready = true,
	opening,
	secrets,
}: {
	entries: EntryView[];
	secrets?: TranscriptSecrets | undefined;
	paging?: TranscriptPaging;
	commands: CommandRegistry;
	actionsVisible?: boolean;
	compact?: boolean | undefined;
	working?: boolean;
	ready?: boolean;
	opening?: { stage?: string | undefined } | undefined;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const toolExpandedRef = useRef(new Map<string, boolean>());
	const layoutRef = useRef<{
		key: string;
		firstId: string | undefined;
		lastId: string | undefined;
		scrollHeight: number;
		scrollTop: number;
		clientHeight: number;
		count: number;
	} | null>(null);

	useLayoutEffect(() => {
		if (paging === undefined) return;
		const element = containerRef.current;
		if (element === null) return;
		const firstId = entries[0]?.id;
		const lastId = entries[entries.length - 1]?.id;
		const previous = layoutRef.current;
		const resetKey = paging.resetKey;
		const sameConversation = previous !== null && previous.key === resetKey;
		const nearBottom =
			previous !== null &&
			previous.scrollHeight - previous.scrollTop - element.clientHeight <= 80;
		if (!sameConversation) {
			element.scrollTop = entries.length === 0 ? 0 : element.scrollHeight;
		} else if (previous !== null && entries.length > 0) {
			if (
				previous.firstId !== undefined &&
				firstId !== undefined &&
				previous.firstId !== firstId &&
				entries.length > previous.count
			) {
				element.scrollTop =
					previous.scrollTop + (element.scrollHeight - previous.scrollHeight);
			} else if (nearBottom) {
				element.scrollTop = element.scrollHeight;
			}
		}
		layoutRef.current = {
			key: resetKey,
			firstId,
			lastId,
			scrollHeight: element.scrollHeight,
			scrollTop: element.scrollTop,
			clientHeight: element.clientHeight,
			count: entries.length,
		};
	});

	/** Keeps the paging rules from undoing a scroll made here. */
	const rememberScroll = (): void => {
		const element = containerRef.current;
		const previous = layoutRef.current;
		if (element === null || previous === null) return;
		layoutRef.current = {
			...previous,
			scrollHeight: element.scrollHeight,
			scrollTop: element.scrollTop,
			clientHeight: element.clientHeight,
		};
	};

	const waiting = secrets?.waiting ?? NO_REQUESTS;
	// After the paging effect, so a jump wins over opening at the bottom.
	const cards = useSecretCards({
		container: containerRef,
		waiting,
		jump: secrets?.jump,
		focusValue: secrets?.focusValue === true,
		entries,
		hasEarlier: paging?.hasEarlier === true,
		loadingEarlier: paging?.loadingEarlier === true,
		onLoadEarlier: paging?.onLoadEarlier,
		onScrolled: rememberScroll,
		onJumped: secrets?.onJumped,
	});
	const rows = transcriptRows(
		entries,
		waiting,
		secrets?.answered ?? NO_ANSWERS,
		paging?.hasEarlier === true,
	);

	const handleScroll = () => {
		cards.update();
		if (paging === undefined) return;
		const element = containerRef.current;
		if (element === null) return;
		const previous = layoutRef.current;
		if (previous !== null && previous.key === paging.resetKey) {
			layoutRef.current = {
				...previous,
				scrollHeight: element.scrollHeight,
				scrollTop: element.scrollTop,
				clientHeight: element.clientHeight,
			};
		}
		if (!paging.hasEarlier || paging.loadingEarlier) return;
		if (element.scrollTop <= 80) paging.onLoadEarlier();
	};

	return (
		<Fragment>
			<div
				ref={containerRef}
				className="transcript"
				data-testid="transcript"
				onScroll={handleScroll}
			>
				<div className="col">
					{paging !== undefined && paging.hasEarlier ? (
						<div className="load-earlier-row">
							<button
								type="button"
								className="chip"
								disabled={paging.loadingEarlier}
								onClick={paging.onLoadEarlier}
								data-testid="load-earlier"
							>
								{paging.loadingEarlier ? "Loading earlier…" : "Load earlier"}
							</button>
						</div>
					) : null}
					{opening !== undefined ? (
						<div className="transcript-state" data-testid="transcript-opening">
							<span>Opening this workspace…</span>
							{opening.stage === undefined || opening.stage === "" ? null : (
								<span className="stage">{opening.stage}</span>
							)}
						</div>
					) : !ready ? (
						<div className="transcript-state" data-testid="transcript-loading">
							Loading…
						</div>
					) : entries.length === 0 && !working ? (
						<div className="empty-transcript" data-testid="transcript-empty">
							<h2>Start a conversation</h2>
							<div>
								Send a message below, or type <Kbd>/</Kbd> for commands.
							</div>
						</div>
					) : (
						rows.map((row) => {
							// Keyed by request, so a card keeps what was typed when it moves into place.
							if (row.kind === "waiting") {
								return secrets === undefined ? null : (
									<SecretCard
										key={`secret-${row.request.requestId}`}
										request={row.request}
										substitutes={secrets.substitutes}
										admin={secrets.admin}
										onAnswer={secrets.onAnswer}
										onCancel={secrets.onCancel}
										typed={secrets.typed}
									/>
								);
							}
							if (row.kind === "answered") {
								return (
									<SecretAnswered
										key={`secret-${row.answered.requestId}`}
										name={row.answered.name}
										outcome={row.answered.outcome}
									/>
								);
							}
							const { entry } = row;
							switch (entry.kind) {
								case "user": {
									const pending = entry.pending === true;
									const images = entry.images ?? [];
									const senderBody =
										entry.sender === undefined ? undefined : (
											<Markdown>{entry.text}</Markdown>
										);
									return (
										<EntryFrame
											key={entry.id}
											id={entry.id}
											commands={commands}
											actionsVisible={actionsVisible}
											copyText={entry.text}
											showActions={!pending}
											showFork={!pending}
											pending={pending}
											compact={compact}
										>
											{entry.sender !== undefined ? (
												<div
													className="sender"
													dir="auto"
													data-testid="sender"
												>
													{entry.sender.name !== undefined ? (
														<span className="tag">
															{entry.sender.name}
														</span>
													) : null}
													<span className="tag mute">
														{entry.sender.kind}
													</span>
													<span className="sender-title">
														{entry.sender.title ??
															`conversation ${entry.sender.conversationId}`}
													</span>
												</div>
											) : null}
											{entry.author !== undefined ? (
												<div className="author" dir="auto">
													{entry.author}
												</div>
											) : null}
											<div
												className={`msg-user${pending ? " pending" : ""}${entry.queued ? " queued" : ""}`}
												dir="auto"
												data-pending={
													pending
														? entry.queued
															? "queued"
															: "sending"
														: undefined
												}
											>
												{images.length > 0 ? (
													<>
														{entry.text !== "" ? (
															<div className="msg-text" dir="auto">
																{entry.text}
															</div>
														) : null}
														<div className="thumbs" dir="ltr">
															{images.map((image, index) => (
																<div
																	className="thumb"
																	key={`${image.name}-${index}`}
																>
																	<img
																		src={image.src}
																		alt={image.name}
																	/>
																	<div className="cap">
																		<span className="nm">
																			{image.name}
																		</span>
																		{image.size !==
																		undefined ? (
																			<span className="sz">
																				{image.size}
																			</span>
																		) : null}
																	</div>
																</div>
															))}
														</div>
													</>
												) : senderBody !== undefined ? (
													senderBody
												) : (
													entry.text
												)}
											</div>
											{entry.action === undefined ? null : (
												<div className="msg-action">
													{entry.action === "steer"
														? "steered this turn"
														: "queued behind the turn"}
												</div>
											)}
										</EntryFrame>
									);
								}
								case "assistant":
									return (
										<AssistantEntry
											key={entry.id}
											entry={entry}
											commands={commands}
											actionsVisible={actionsVisible}
											compact={compact}
										/>
									);
								case "tool": {
									const foldKey = `${paging?.resetKey ?? ""}:${entry.id}`;
									const stored = toolExpandedRef.current.get(foldKey);
									return (
										<ToolBlock
											key={entry.id}
											block={entry.block}
											onCopy={(text) => {
												void commands.run("session.copy", { text });
											}}
											{...(stored === undefined ? {} : { expanded: stored })}
											onExpandedChange={(expanded) => {
												toolExpandedRef.current.set(foldKey, expanded);
											}}
										/>
									);
								}
								case "notice":
									return (
										<EntryFrame
											key={entry.id}
											id={entry.id}
											commands={commands}
											actionsVisible={actionsVisible}
											copyText={entry.text}
											showFork={false}
											compact={compact}
										>
											<div className="notice" dir="auto">
												{entry.text}
											</div>
										</EntryFrame>
									);
								case "summary":
									return (
										<SummaryCard
											key={entry.id}
											markdown={entry.markdown}
											commands={commands}
										/>
									);
							}
						})
					)}
					{working ? (
						<div className="run-working" role="status" data-testid="run-working">
							<span className="working-dots" aria-hidden="true">
								<i />
								<i />
								<i />
							</span>
							<span>Working…</span>
						</div>
					) : null}
				</div>
			</div>
			{cards.cue === null ? null : (
				<div className="secret-cue-anchor">
					<button
						type="button"
						className="secret-cue"
						data-testid="secret-cue"
						onClick={() => cards.jumpTo(cards.cue?.requestId)}
					>
						Needs a secret <b>{waiting.length}</b>
						<span aria-hidden="true">{cards.cue.above ? "↑" : "↓"}</span>
					</button>
				</div>
			)}
		</Fragment>
	);
}
