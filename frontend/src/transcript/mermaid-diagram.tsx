import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { drawDiagram, type Theme } from "./mermaid-runtime";

export interface MermaidDiagramProps {
	source: string;
}

const MAX_SOURCE = 8 * 1024;

type Drawing = { state: "drawing" } | { state: "drawn" } | { state: "refused"; reason: string };

function currentTheme(): Theme {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribeToTheme(onChange: () => void): () => void {
	const watcher = new MutationObserver(onChange);
	watcher.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class", "data-theme"],
	});
	return () => watcher.disconnect();
}

export function MermaidDiagram({ source }: MermaidDiagramProps) {
	const host = useRef<HTMLDivElement>(null);
	const theme = useSyncExternalStore(subscribeToTheme, currentTheme);
	const [drawing, setDrawing] = useState<Drawing>({ state: "drawing" });

	useEffect(() => {
		if (source.length > MAX_SOURCE) {
			setDrawing({
				state: "refused",
				reason: `the source is longer than ${MAX_SOURCE / 1024} kB`,
			});
			return;
		}

		let current = true;
		setDrawing({ state: "drawing" });
		void drawDiagram(source, theme)
			.then((drawing) => {
				if (!current) return;
				host.current?.replaceChildren(drawing);
				setDrawing({ state: "drawn" });
			})
			.catch((error: unknown) => {
				if (!current) return;
				setDrawing({
					state: "refused",
					reason: error instanceof Error ? error.message : String(error),
				});
			});

		return () => {
			current = false;
		};
	}, [source, theme]);

	return (
		<div className="mermaid-block" data-state={drawing.state}>
			{drawing.state === "refused" ? (
				<>
					<div className="code-block">
						<span className="code-lang">mermaid</span>
						<pre>
							<code>{source}</code>
						</pre>
					</div>
					<p className="mermaid-note">Diagram not drawn: {drawing.reason}</p>
				</>
			) : null}
			{drawing.state === "drawing" ? (
				<p className="mermaid-note">Drawing the diagram…</p>
			) : null}
			<div ref={host} className="mermaid-drawing" />
		</div>
	);
}
