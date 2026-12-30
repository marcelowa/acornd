import { type MouseEvent, useMemo } from "react";
import { cn } from "cn";
import { desktopBridge } from "../bridge";
import { parseHttpUrl } from "../lib/httpUrl";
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

/**
 * Markdown links must leave the console instead of navigating the WebView. On Android a page
 * loaded over the console has no browser chrome or back path, so every link goes through the
 * bridge to the external browser; non-http schemes stay blocked.
 */
function handleMarkdownClick(event: MouseEvent<HTMLDivElement>): void {
	const target = event.target;
	if (!(target instanceof Element)) return;
	const anchor = target.closest("a");
	if (!(anchor instanceof HTMLAnchorElement) || !event.currentTarget.contains(anchor)) return;
	event.preventDefault();
	const href = anchor.getAttribute("href")?.trim() ?? "";
	// A compact same-scheme URL such as https:example.com is absolute and must not be parsed
	// with the console base; only relative links resolve against the console origin.
	let parsed = parseHttpUrl(href);
	if (!parsed.ok && parsed.error === "url is not valid") {
		parsed = parseHttpUrl(href, window.location.href);
	}
	if (!parsed.ok) return;
	const targetUrl = /^https?:\/\//i.test(href) ? href : parsed.url.href;
	void desktopBridge()
		.openUrl(targetUrl)
		.catch((caught: unknown) => {
			console.error("acornd: could not open the link", caught);
		});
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
			onClick={handleMarkdownClick}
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
