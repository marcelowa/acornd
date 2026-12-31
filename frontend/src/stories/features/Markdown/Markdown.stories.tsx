import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactElement } from "react";
import { normalizeStoryGlobals } from "../../../storybook/installStory";
import { waitForSelectorState, waitUntil } from "./markdownStoryData";
import { Markdown } from "../../../transcript/markdown";

const meta = {
	title: "Features/Markdown",
	parameters: {
		layout: "fullscreen",
		docs: { disable: true },
		storybook: { fixture: "console-default", workspace: "home" },
	},
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

interface RenderContext {
	globals: Record<string, unknown>;
}

function renderMarkdown(
	context: RenderContext,
	source: string,
	options: { streaming?: boolean } = {},
): ReactElement {
	const globals = normalizeStoryGlobals(context.globals);
	const compact = globals.layout === "compact";
	const markdown = (
		<div className="entry">
			<Markdown {...(options.streaming === true ? { streaming: true } : {})}>
				{source}
			</Markdown>
		</div>
	);
	if (compact) {
		return (
			<div className="compact">
				<div className="compact-transcript">
					<div className="transcript">
						<div className="col">{markdown}</div>
					</div>
				</div>
			</div>
		);
	}
	return (
		<div className="app">
			<main className="conv">
				<div className="transcript">
					<div className="col">{markdown}</div>
				</div>
			</main>
		</div>
	);
}

const TABLE = [
	"| tool | status |",
	"| ---- | ------ |",
	"| bash | done   |",
	"| edit | error  |",
].join("\n");

export const Tables: Story = {
	name: "Tables: tool and status rows",
	render: (_args, context) => renderMarkdown(context, TABLE),
};

const CALLOUTS = [
	"> [!NOTE]",
	"> A note is quiet: it tells you something is true.",
	"",
	"> [!TIP]",
	"> A tip is the way to do it sooner.",
	"",
	"> [!IMPORTANT]",
	"> An important line is one the reader cannot skip.",
	"",
	"> [!WARNING]",
	"> A warning is a risk: `make release` tags origin/main.",
	"",
	"> [!CAUTION]",
	"> A caution is what not to do.",
].join("\n");

export const Callouts: Story = {
	name: "Callouts: Note, Tip, Important, Warning, Caution",
	render: (_args, context) => renderMarkdown(context, CALLOUTS),
};

const CHECKLIST = [
	"The plan, as a plan:",
	"",
	"- [x] write the callout",
	"- [x] tick what is done",
	"- [ ] count what is left",
].join("\n");

export const Checklist: Story = {
	name: "Checklist: 2/3 done",
	render: (_args, context) => renderMarkdown(context, CHECKLIST),
};

const STEPS = [
	"Where the release is:",
	"",
	"```steps",
	"done: the patch line is merged",
	"done: the worker runtime is pinned",
	"doing: the release notes",
	"blocked: the signing key is not on this machine",
	"todo: tag `v0.9.36` and push",
	"```",
].join("\n");

export const Steps: Story = {
	name: "Steps: done, doing, blocked, todo",
	render: (_args, context) => renderMarkdown(context, STEPS),
};

const MATRIX = [
	"Where it passed:",
	"",
	"```matrix",
	"target | unit | e2e | lint",
	"linux | pass | fail | pass",
	"mac | skip | pass | pass",
	"windows | fail | fail | pass",
	"```",
].join("\n");

export const Matrix: Story = {
	name: "Matrix: pass, skip, fail cells",
	render: (_args, context) => renderMarkdown(context, MATRIX),
};

const STATS = ["```stats", "commit: 244e804", "files: 12", "diff: +414 −75", "```"].join("\n");

export const Stats: Story = {
	name: "Stats: commit 244e804, diff +414 −75",
	render: (_args, context) => renderMarkdown(context, STATS),
};

const TREE = ["```tree", "ui/src/chart.tsx", "ui/src/chart.css", "worker/src/main.ts", "```"].join(
	"\n",
);

export const Tree: Story = {
	name: "Tree: ui and worker folders",
	render: (_args, context) => renderMarkdown(context, TREE),
};

const CHART = ["What the suite found:", "", "```chart", "passes: 131", "fails: 5", "```"].join(
	"\n",
);

export const Chart: Story = {
	name: "Chart: passes 131, fails 5",
	render: (_args, context) => renderMarkdown(context, CHART),
};

const REFUSED_CHART = ["```chart", "passes: 131", "fails a lot", "```"].join("\n");

export const ChartRefused: Story = {
	name: "Chart refused: a line that is not `name: number`",
	render: (_args, context) => renderMarkdown(context, REFUSED_CHART),
};

const SPARK = ["The spend per day this week:", "", "```spark", "1 4 2 8", "```"].join("\n");

export const Spark: Story = {
	name: "Spark: starts 1, ends 8",
	render: (_args, context) => renderMarkdown(context, SPARK),
};

const REFUSED_SPARK = ["```spark", "1 4", "```"].join("\n");

export const SparkRefused: Story = {
	name: "Spark refused: fewer than 3 numbers",
	render: (_args, context) => renderMarkdown(context, REFUSED_SPARK),
};

const MERMAID = [
	"How a reply is drawn:",
	"",
	"```mermaid",
	"graph TD",
	"  A[Ask] --> B{Diagram?}",
	"  B -->|yes| C[Draw]",
	"  B -->|no| D[Text]",
	"```",
	"",
	"And the prose after it is still prose.",
].join("\n");

export const MermaidDrawn: Story = {
	name: "Mermaid drawn: Ask to Draw",
	render: (_args, context) => renderMarkdown(context, MERMAID),
	play: async () => {
		await waitForSelectorState(".mermaid-block", "drawn");
	},
};

const MERMAID_BROKEN = ["```mermaid", "graph TD", "  A[Unclosed --> B{", "  --> |> |", "```"].join(
	"\n",
);

export const MermaidBroken: Story = {
	name: "Mermaid refused: Diagram not drawn",
	render: (_args, context) => renderMarkdown(context, MERMAID_BROKEN),
	play: async () => {
		await waitForSelectorState(".mermaid-block", "refused");
	},
};

const MERMAID_HOSTILE = [
	"```mermaid",
	"graph TD",
	'  A["<img src=x onerror=alert(1)><script>alert(2)</script>"] --> B',
	'  click B "javascript:alert(3)"',
	"```",
].join("\n");

export const MermaidHostile: Story = {
	name: "Mermaid hostile: svg kept, img and script refused",
	render: (_args, context) => renderMarkdown(context, MERMAID_HOSTILE),
	play: async () => {
		await waitUntil(() => {
			const state = document.querySelector(".mermaid-block")?.getAttribute("data-state");
			return state === "drawn" || state === "refused";
		}, "Mermaid did not settle");
	},
};

const OPEN_FENCE = ["prose", "", "```chart", "passes: 4"].join("\n");

export const OpenFence: Story = {
	name: "Open fence: chart stays text",
	render: (_args, context) => renderMarkdown(context, OPEN_FENCE, { streaming: true }),
};

const RTL_MIXED = ["مرحبا بالعالم", "", "استخدم `git status` الآن"].join("\n");

export const RtlMixed: Story = {
	name: "RTL mixed: Arabic and git status",
	render: (_args, context) => renderMarkdown(context, RTL_MIXED),
};

const SAFE_LINKS = [
	"[docs](https://example.com/docs) and [script](javascript:alert(1)) and [file](file:///tmp/notes.txt)",
].join("\n");

export const SafeLinks: Story = {
	name: "Links: docs safe, javascript and file stripped",
	render: (_args, context) => renderMarkdown(context, SAFE_LINKS),
};

const HTML_REFUSAL = [
	"<script>alert(1)</script>",
	"",
	'<img src="x" onerror="alert(1)">',
	"",
	"![refused](https://example.com/x.png)",
].join("\n");

export const HtmlRefusal: Story = {
	name: "HTML refusal: script escaped, images refused",
	render: (_args, context) => renderMarkdown(context, HTML_REFUSAL),
};
