import { useEffect, useRef, useState } from "react";
import { agents, efforts, modelGroups } from "../mock";
import { Chip } from "../components/primitives";
import { AttachIcon } from "../components/icons";
import type { CommandRegistry } from "../commands";

interface Props {
	commands: CommandRegistry;
	picker: "model" | "agent" | "all" | null;
	keyboardSend: boolean;
	agent: string;
	model: string;
	effort: string;
	text: string;
	onText: (value: string) => void;
	compact?: boolean | undefined;
}

export function Composer({
	commands,
	picker,
	keyboardSend,
	agent,
	model,
	effort,
	text,
	onText,
	compact = false,
}: Props) {
	const [filter, setFilter] = useState("");
	const inputRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const element = inputRef.current;
		if (element === null) return;
		element.style.height = "auto";
		const line = 14 * 1.5;
		const min = line * 3;
		const max = line * 8;
		const scroll = element.scrollHeight;
		element.style.height = `${Math.min(Math.max(scroll, min), max)}px`;
		element.style.overflowY = scroll > max ? "auto" : "hidden";
	}, [text]);

	const filtered = modelGroups
		.map((group) => ({
			...group,
			models: group.models.filter((name) =>
				name.toLowerCase().includes(filter.toLowerCase()),
			),
		}))
		.filter((group) => group.models.length > 0);

	return (
		<div className="composer-wrap">
			<div className="composer">
				<textarea
					ref={inputRef}
					className="composer-in"
					rows={3}
					placeholder="Ask for a change, or paste a path…"
					value={text}
					dir="auto"
					onChange={(event) => onText(event.target.value)}
					onKeyDown={(event) => {
						if (
							event.key !== "Enter" ||
							event.nativeEvent.isComposing ||
							event.keyCode === 229
						) {
							return;
						}
						const mod = event.metaKey || event.ctrlKey;
						if (!keyboardSend) return;
						if (mod || !event.shiftKey) {
							event.preventDefault();
							void commands.run("composer.send");
						}
					}}
					data-testid="composer-input"
					aria-label="Message"
				/>
				{compact ? (
					<div className="composer-bar composer-bar-compact">
						<button
							type="button"
							className="composer-attach compact-attach"
							aria-label="Attach"
							title="Attach"
							data-testid="attach"
							onClick={() => void commands.run("composer.attach")}
							disabled={!commands.available("composer.attach")}
						>
							<AttachIcon />
						</button>
						<button
							type="button"
							className="chip composer-summary"
							data-testid="composer-summary-chip"
							aria-haspopup="dialog"
							aria-expanded={picker === "all"}
							aria-label={`Agent, model and effort: ${agent} · ${model} · ${effort}`}
							title={`${agent} · ${model} · ${effort}`}
							onClick={() => void commands.run("composer.pick.all")}
							disabled={!commands.available("composer.pick.all")}
						>
							<span className="composer-summary-text">
								{agent} · {model} · {effort}
							</span>
							<span className="tri" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="send"
							onClick={() => void commands.run("composer.send")}
							disabled={!commands.available("composer.send")}
							aria-label="Send"
							data-testid="send"
						>
							↑
						</button>
					</div>
				) : (
					<div className="composer-bar">
						<button
							type="button"
							className="btn"
							onClick={() => void commands.run("composer.attach")}
							disabled={!commands.available("composer.attach")}
						>
							Attach
						</button>
						<Chip
							data-testid="agent-chip"
							onClick={() => void commands.run("composer.pick.agent")}
							aria-expanded={picker === "agent"}
							disabled={!commands.available("composer.pick.agent")}
						>
							{agent}
						</Chip>
						<Chip
							mono
							data-testid="model-chip"
							onClick={() => void commands.run("composer.pick.model")}
							aria-expanded={picker === "model"}
							disabled={!commands.available("composer.pick.model")}
						>
							{model}
						</Chip>
						<Chip
							data-testid="effort-chip"
							onClick={() => void commands.run("composer.pick.effort")}
							aria-expanded={picker === "model"}
							disabled={!commands.available("composer.pick.effort")}
						>
							{effort}
						</Chip>
						<span className="spacer" />
						<button
							type="button"
							className="send"
							onClick={() => void commands.run("composer.send")}
							disabled={!commands.available("composer.send")}
							aria-label="Send"
							data-testid="send"
						>
							↑
						</button>
					</div>
				)}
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
						<span>pinned</span>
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
						{filtered.map((group) => (
							<div className="pp-sec" key={group.provider}>
								<div className="pp-lab">{group.provider}</div>
								{group.models.map((name) => (
									<button
										type="button"
										key={name}
										className={`pp-row${name === model ? " on" : ""}`}
										onClick={() =>
											void commands.run("composer.set.model", {
												modelId: name,
											})
										}
										data-testid={`model-option-${name}`}
									>
										<span className="nm">{name}</span>
										{name === model ? <span className="ck">✓</span> : null}
									</button>
								))}
							</div>
						))}
						{filtered.length === 0 ? <div className="pp-row">No matches</div> : null}
					</div>
					<div className="pp-sep" />
					<div className="pp-sec">
						<div className="pp-lab">Effort</div>
						<div className="seg">
							{efforts.map((level) => (
								<button
									type="button"
									key={level}
									className={level === effort ? "on" : ""}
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
							inherits install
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
						<span>pinned</span>
					</div>
					<div className="pp-sec">
						{agents.map((entry) => (
							<button
								type="button"
								key={entry.name}
								className={`pp-row${entry.name === agent ? " on" : ""}`}
								onClick={() =>
									void commands.run("composer.set.agent", {
										definition: entry.name,
									})
								}
								data-testid={`agent-option-${entry.name}`}
							>
								<span className="nm">{entry.name}</span>
								{entry.name === agent ? (
									<span className="ck">✓</span>
								) : (
									<span className="desc">{entry.description}</span>
								)}
							</button>
						))}
					</div>
					<div className="pp-f">
						<button
							type="button"
							onClick={() =>
								void commands.run("composer.set.agent", {
									definition: "general",
								})
							}
						>
							Reset to defaults
						</button>
						<span className="mono" style={{ fontSize: 11.5 }}>
							general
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
						<span>pinned</span>
					</div>
					<div className="pp-combined-body">
						<section className="pp-sec" aria-label="Agent">
							<div className="pp-lab">Agent</div>
							{agents.map((entry) => (
								<button
									type="button"
									key={entry.name}
									className={`pp-row${entry.name === agent ? " on" : ""}`}
									onClick={() =>
										void commands.run("composer.set.agent", {
											definition: entry.name,
										})
									}
									data-testid={`agent-option-${entry.name}`}
								>
									<span className="nm">{entry.name}</span>
									{entry.name === agent ? (
										<span className="ck">✓</span>
									) : (
										<span className="desc">{entry.description}</span>
									)}
								</button>
							))}
							<button
								type="button"
								className="pp-row pp-default-row"
								data-testid="agent-default"
								onClick={() =>
									void commands.run("composer.set.agent", {
										definition: "general",
									})
								}
							>
								<span className="nm">Use the default</span>
							</button>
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
							{filtered.map((group) => (
								<div className="pp-group" key={group.provider}>
									<div className="pp-lab">{group.provider}</div>
									{group.models.map((name) => (
										<button
											type="button"
											key={name}
											className={`pp-row${name === model ? " on" : ""}`}
											onClick={() =>
												void commands.run("composer.set.model", {
													modelId: name,
												})
											}
											data-testid={`model-option-${name}`}
										>
											<span className="nm">{name}</span>
											{name === model ? <span className="ck">✓</span> : null}
										</button>
									))}
								</div>
							))}
							{filtered.length === 0 ? (
								<div className="pp-row">No matches</div>
							) : null}
						</section>
						<section className="pp-sec" aria-label="Effort">
							<div className="pp-lab">Effort</div>
							<div className="seg">
								{efforts.map((level) => (
									<button
										type="button"
										key={level}
										className={level === effort ? "on" : ""}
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
							inherits install
						</span>
					</div>
				</div>
			) : null}
		</div>
	);
}
