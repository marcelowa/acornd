import { Prose, ThinkingBlock, ToolBlock } from "./transcript/Transcript";
import { Button, Dot, Kbd, StaticChip, Tag } from "./components/primitives";
import type { Block } from "./wire";
import { efforts } from "./mock";

const doneTool: Extract<Block, { kind: "tool" }> = {
	kind: "tool",
	id: "g1",
	name: "rg",
	args: '-n "updateHub|coalesce" gateway/internal/control',
	status: "done",
	output: "hub.go:41: type updateHub struct {\nhub.go:96: - c.queue = append(c.queue, ev)\nhub.go:96: + c.pending[ev.kind] = ev",
};

const failedTool: Extract<Block, { kind: "tool" }> = {
	kind: "tool",
	id: "g2",
	name: "go test",
	args: "./internal/control",
	status: "failed",
	output: "--- FAIL: TestHubCoalesce (0.31s)\n    hub_test.go:88: want 1 pending signal, got 2\nFAIL\tacornd/internal/control\t0.6s",
};

const runningTool: Extract<Block, { kind: "tool" }> = {
	kind: "tool",
	id: "g3",
	name: "go test",
	args: "./internal/control -run TestHubCoalesce",
	status: "running",
	output: "=== RUN   TestHubCoalesce",
};

export function Gallery() {
	return (
		<div className="gallery" data-testid="gallery">
			<h1>acornd — component gallery</h1>

			<h2>Controls</h2>
			<div className="gal-grid">
				<div className="gal-card">
					<h3>Buttons</h3>
					<div className="row">
						<Button variant="primary">Send</Button>
						<Button>Copy</Button>
						<Button variant="ghost">Cancel</Button>
						<Button disabled>Continue</Button>
					</div>
				</div>
				<div className="gal-card">
					<h3>Chips and tags</h3>
					<div className="row">
						<span className="chip">
							general <span className="tri" />
						</span>
						<span className="chip mono">
							sonnet-4.5 <span className="tri" />
						</span>
						<span className="chip">
							medium <span className="tri" />
						</span>
					</div>
					<div className="row" style={{ marginTop: 8 }}>
						<Tag>task</Tag>
						<Tag tone="ok">ok</Tag>
						<Tag tone="warn">warn</Tag>
						<Tag tone="mute">mute</Tag>
					</div>
				</div>
				<div className="gal-card">
					<h3>Dots and keys</h3>
					<div className="row">
						<Dot tone="ok" />
						<Dot tone="run" />
						<Dot tone="warn" />
						<Dot tone="err" />
						<Dot tone="idle" />
					</div>
					<div className="row" style={{ marginTop: 9 }}>
						<Kbd>⌘K</Kbd>
						<Kbd>⌘,</Kbd>
						<Kbd>↵</Kbd>
						<Kbd>esc</Kbd>
					</div>
				</div>
				<div className="gal-card">
					<h3>Fields</h3>
					<div className="stack">
						<div className="field-label">Install address</div>
						<div className="input">https://coding.tailed76ef.ts.net</div>
						<div className="input ph">Paste a token or the setup code</div>
					</div>
				</div>
				<div className="gal-card">
					<h3>Segmented (effort)</h3>
					<div className="seg">
						{efforts.map((level) => (
							<button
								type="button"
								key={level}
								className={level === "medium" ? "on" : ""}
							>
								{level}
							</button>
						))}
					</div>
					<div className="row" style={{ marginTop: 10 }}>
						<StaticChip mono>pinned</StaticChip>
						<StaticChip>inherits install</StaticChip>
					</div>
				</div>
				<div className="gal-card">
					<h3>Status</h3>
					<div className="row">
						<span className="hchip">
							Archived <b>2</b>
						</span>
						<span
							className="tag"
							style={{
								color: "var(--err)",
								borderColor: "color-mix(in srgb, var(--err) 40%, transparent)",
							}}
						>
							failed
						</span>
						<span className="tag ok">connected</span>
					</div>
				</div>
			</div>

			<h2>Transcript</h2>
			<div className="gal-grid">
				<div className="gal-card">
					<h3>User message and actions</h3>
					<div className="entry show-actions">
						<div className="msg-user" style={{ maxWidth: "100%" }}>
							The hub drops the newest view when a client is slow.
						</div>
						<div className="entry-actions">
							<button type="button" className="hact">
								Copy
							</button>
							<button type="button" className="hact">
								Fork
							</button>
						</div>
					</div>
				</div>
				<div className="gal-card">
					<h3>Assistant text</h3>
					<Prose
						text={
							"Read `hub.go`. The queue appends every event and `wake` is one buffered channel.\n\nThe fix is one pending signal per kind."
						}
					/>
				</div>
				<div className="gal-card">
					<h3>Thinking</h3>
					<div className="stack">
						<ThinkingBlock text="A reconnect is safe, so the queue only has to be right about the newest frame." />
						<ThinkingBlock
							text="A reconnect is safe, so the queue only has to be right about the newest frame. Test it with the fake writer that stalls for 200ms."
							defaultOpen
						/>
					</div>
				</div>
				<div className="gal-card">
					<h3>Tool: done</h3>
					<ToolBlock block={doneTool} />
				</div>
				<div className="gal-card">
					<h3>Tool: failed and running</h3>
					<div className="stack">
						<ToolBlock block={failedTool} />
						<ToolBlock block={runningTool} />
					</div>
				</div>
				<div className="gal-card">
					<h3>Notice and error</h3>
					<div className="stack">
						<div className="notice">Marcelo stopped the run</div>
						<div className="errbox">
							<div className="eh">
								<Dot tone="err" />
								<span>Provider error</span>
							</div>
							401 {"{"}"type":"authentication_error","message":"invalid x-api-key"
							{"}"}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
