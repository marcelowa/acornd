import { useMemo } from "react";
import { cn } from "cn";
import { Chart } from "./chart";
import { renderMarkdown } from "./render-markdown";
import { MermaidDiagram } from "./mermaid-diagram";
import { splitBlocks } from "./markdown-blocks";
import { Spark } from "./spark";
import "highlight.js/styles/github-dark.css";

export interface MarkdownProps {
	children: string;
	className?: string | undefined;
	/** A reply that is still arriving: drawn fences stay text until they close. */
	streaming?: boolean | undefined;
	/** A live block, exposed on the wrapper as the old prose element did. */
	live?: boolean | undefined;
}

export function Markdown({ children, className, streaming = false, live = false }: MarkdownProps) {
	const segments = useMemo(
		() => (streaming ? [{ kind: "text" as const, text: children }] : splitBlocks(children)),
		[children, streaming],
	);

	return (
		<div
			dir="auto"
			className={cn("markdown prose", className)}
			data-live={live ? "true" : undefined}
		>
			{segments.map((segment, index) =>
				segment.kind === "mermaid" ? (
					<MermaidDiagram key={index} source={segment.source} />
				) : segment.kind === "chart" ? (
					<Chart key={index} source={segment.source} />
				) : segment.kind === "spark" ? (
					<Spark key={index} source={segment.source} />
				) : (
					<MarkdownText key={index} text={segment.text} />
				),
			)}
		</div>
	);
}

function MarkdownText({ text }: { text: string }) {
	// Code stays LTR inside RTL prose, without changing the renderer's own HTML contract.
	const html = useMemo(() => renderMarkdown(text).replace(/<code/g, '<code dir="ltr"'), [text]);
	return <div className="markdown-part" dangerouslySetInnerHTML={{ __html: html }} />;
}
