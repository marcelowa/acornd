import type { SlashCommand } from "../bridge";

/** Rows on screen at once; the rest narrow as someone keeps typing. */
export const SLASH_MAX_ROWS = 8;

export interface SlashMenuProps {
	commands: SlashCommand[];
	/** The chosen command's invocation, `/name `, ready to replace the draft's first word. */
	onSelect: (invocation: string) => void;
	/** The keyboard-highlighted row; hover syncs it. */
	highlighted?: number | undefined;
	onHighlight?: ((index: number) => void) | undefined;
}

/** One step of arrow-key navigation, wrapping around the list. */
export function stepSlashIndex(current: number, delta: 1 | -1, count: number): number {
	if (count <= 0) return 0;
	return (current + delta + count) % count;
}

/**
 * The commands the server would expand, offered while someone types one. The expansion itself
 * happens server-side — this is only the list, so what is sent is what the worker parses.
 */
export function SlashMenu({ commands, onSelect, highlighted = 0, onHighlight }: SlashMenuProps) {
	if (commands.length === 0) return null;
	const rows = commands.slice(0, SLASH_MAX_ROWS);
	const overflow = commands.length - rows.length;

	return (
		<div
			className="slash-menu"
			role="listbox"
			id="slash-menu-listbox"
			aria-label="Slash commands"
			data-testid="slash-menu"
		>
			{rows.map((command, index) => (
				<button
					key={command.name}
					type="button"
					role="option"
					id={`slash-option-${index}`}
					aria-selected={index === highlighted}
					// Keep the caret in the textarea: the menu is a detour, not a destination.
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => onSelect(`/${command.name} `)}
					onMouseEnter={() => onHighlight?.(index)}
					data-active={index === highlighted}
					className="slash-row"
				>
					<span className="name">/{command.name}</span>
					{command.argumentHint === undefined ? null : (
						<span className="hint">{command.argumentHint}</span>
					)}
					{command.description === undefined ? null : (
						<span className="desc">{command.description}</span>
					)}
				</button>
			))}
			{overflow > 0 ? (
				<div className="slash-overflow">+{overflow} more — keep typing to narrow</div>
			) : null}
		</div>
	);
}
