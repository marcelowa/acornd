import { useUiMocks } from "../uiMocks";
const groups: { title: string; rows: [string, string][] }[] = [
	{
		title: "Sessions",
		rows: [
			["New session", "⌘N"],
			["Command palette", "⌘K"],
			["Search sessions", "⌘F"],
			["Inspector", "⌘I"],
			["Rename", "↵"],
			["Fork", "⇧⌘F"],
			["Compact", ""],
			["Hide", ""],
			["Stop run", "⌘."],
		],
	},
	{
		title: "Composer",
		rows: [
			["Send", "↵"],
			["New line", "⇧↵"],
			["Steer while running", "⌘↵"],
			["Stop run", "⌘."],
			["Commands", "/"],
			["Paste a file", "⌘V"],
		],
	},
	{
		title: "Windows",
		rows: [
			["Settings", "⌘,"],
			["Keyboard shortcuts", "⌘/"],
			["Close window", "⌘W"],
			["Minimise", "⌘M"],
			["Hide acornd", "⌘H"],
			["Runs", "⌥⌘R"],
			["Workspaces", "⇧⌘W"],
			["Quit", "⌘Q"],
		],
	},
];

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
	const mocks = useUiMocks();
	return (
		<>
			<div className="scrim" onClick={onClose} data-testid="shortcuts-scrim" />
			<div
				className="sheet-win"
				role="dialog"
				aria-label="Keyboard shortcuts"
				data-testid="shortcuts-sheet"
			>
				<div className="sheet-h">
					<span>Keyboard shortcuts</span>
					<button
						type="button"
						className="hact"
						style={{ marginLeft: "auto" }}
						onClick={onClose}
						aria-label="Close"
					>
						×
					</button>
				</div>
				<div className="scols">
					{groups.map((group) => (
						<div className="scg" key={group.title}>
							<div className="sc-t">{group.title}</div>
							{group.rows.map(([label, keys]) => (
								<div className="scr" key={label}>
									<span>
										{mocks.archive && label === "Hide" ? "Archive" : label}
									</span>
									<span className="keys">
										{keys !== "" ? <span className="kbd">{keys}</span> : null}
									</span>
								</div>
							))}
						</div>
					))}
				</div>
			</div>
		</>
	);
}
