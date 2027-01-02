import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SessionRow } from "../mock";
import type { CommandRegistry } from "../commands";

interface Item {
	key: string;
	section: "Sessions" | "Actions" | "Workspaces";
	label: string;
	meta?: string;
	icon: string;
	disabled?: boolean;
	run: () => void;
}

interface Props {
	commands: CommandRegistry;
	sessions: SessionRow[];
	showShortcutHints: boolean;
	onClose: () => void;
}

/** Stable, so it runs when the selection moves to a row and not on every render. */
function scrollToRow(row: HTMLButtonElement | null): void {
	row?.scrollIntoView?.({ block: "nearest" });
}

export function Palette({ commands, sessions, showShortcutHints, onClose }: Props) {
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(0);

	const items = useMemo<Item[]>(() => {
		const list: Item[] = [];
		for (const session of sessions) {
			list.push({
				key: `session-${session.id}`,
				section: "Sessions",
				label: session.title,
				meta: `acornd · ${session.age}`,
				icon: "#",
				run: () => {
					void commands.run("session.select", { conversationId: session.id });
				},
			});
		}
		for (const id of commands.paletteIds()) {
			const meta = commands.meta(id);
			if (!meta.palette) continue;
			if (id === "view.shortcuts" && !commands.available(id)) continue;
			const metaText = showShortcutHints ? meta.shortcutLabel : undefined;
			list.push({
				key: meta.paletteKey ?? `action-${id}`,
				section: "Actions",
				label: meta.paletteLabel ?? meta.label,
				...(metaText === undefined ? {} : { meta: metaText }),
				icon: meta.paletteIcon ?? "⌘",
				disabled: !commands.available(id),
				run: () => {
					void commands.run(id);
				},
			});
		}
		list.push(
			{
				key: "ws-acornd",
				section: "Workspaces",
				label: "acornd",
				meta: "8 sessions",
				icon: "W",
				run: () => {},
			},
			{
				key: "ws-site",
				section: "Workspaces",
				label: "site",
				meta: "1 session · ready",
				icon: "W",
				run: () => {},
			},
		);
		const needle = query.trim().toLowerCase();
		if (needle === "") return list;
		return list.filter((item) => item.label.toLowerCase().includes(needle));
	}, [query, sessions, commands, showShortcutHints]);

	useEffect(() => {
		setSelected(0);
	}, [query]);

	const choose = (item: Item | undefined) => {
		if (item === undefined || item.disabled === true) return;
		onClose();
		item.run();
	};

	return (
		<>
			<div className="scrim" onClick={onClose} />
			<div
				className="palette"
				role="dialog"
				aria-label="Command palette"
				data-testid="palette"
			>
				<div className="pi">
					{showShortcutHints ? (
						<span className="mono" style={{ fontSize: 12.5 }}>
							⌘K
						</span>
					) : null}
					<input
						autoFocus
						value={query}
						placeholder="Search"
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setSelected((value) =>
									Math.min(value + 1, Math.max(items.length - 1, 0)),
								);
							} else if (event.key === "ArrowUp") {
								event.preventDefault();
								setSelected((value) => Math.max(value - 1, 0));
							} else if (event.key === "Enter") {
								event.preventDefault();
								choose(items[selected]);
							} else if (event.key === "Escape") {
								event.preventDefault();
								onClose();
							}
						}}
						data-testid="palette-input"
						aria-label="Search sessions, actions and workspaces"
					/>
				</div>
				<div className="pl">
					{items.length === 0 ? (
						<div className="pi-row" style={{ justifyContent: "center" }}>
							<span className="empty">No matches</span>
						</div>
					) : (
						(() => {
							const nodes: ReactNode[] = [];
							let lastSection = "";
							items.forEach((item, index) => {
								if (item.section !== lastSection) {
									lastSection = item.section;
									nodes.push(
										<div className="mhead" key={`head-${item.section}`}>
											{item.section}
										</div>,
									);
								}
								nodes.push(
									<button
										type="button"
										key={item.key}
										className={`pi-row${index === selected ? " on" : ""}`}
										// Move, not enter: a list scrolled by the arrow keys
										// slides rows under a resting pointer.
										onMouseMove={() => setSelected(index)}
										ref={index === selected ? scrollToRow : undefined}
										onClick={() => choose(item)}
										disabled={item.disabled === true}
										data-testid={`palette-item-${item.key}`}
									>
										<span className="ic2">{item.icon}</span>
										<span>{item.label}</span>
										{item.meta !== undefined ? (
											<span className="kind">{item.meta}</span>
										) : null}
									</button>,
								);
							});
							return nodes;
						})()
					)}
				</div>
				{showShortcutHints ? (
					<div className="pf">
						<span>↑↓ move</span>
						<span>↵ open</span>
						<span>esc close</span>
					</div>
				) : null}
			</div>
		</>
	);
}
