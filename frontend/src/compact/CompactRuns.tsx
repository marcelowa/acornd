import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { RunRow } from "../bridge";
import { Dot, Tag } from "../components/primitives";
import { filterRuns, resolveWorkspace, summarizeRuns, workspaceCounts } from "../runs/runsData";
import { formatClock, formatCurrency, parseRunsAnswer } from "../slice8Data";

function modelLabel(run: RunRow): string {
	return [run.model ?? "", run.thinking ?? ""]
		.map((part) => part.trim())
		.filter((part) => part !== "")
		.join(" · ");
}

function tokensLabel(tokens: number): string {
	if (!Number.isFinite(tokens)) return "0";
	return `${Math.trunc(tokens)} tok`;
}

export function CompactRuns({ gatewayId }: { gatewayId: string }) {
	const [runs, setRuns] = useState<RunRow[] | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [workspace, setWorkspace] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const requestRef = useRef(0);

	const load = useCallback((initial: boolean): void => {
		const request = ++requestRef.current;
		if (initial) {
			setRuns(null);
			setError(null);
		} else {
			setRefreshing(true);
			setError(null);
		}
		void desktopBridge()
			.listRuns()
			.then((raw) => {
				if (request !== requestRef.current) return;
				setRuns(parseRunsAnswer(raw).runs);
				setError(null);
			})
			.catch((caught: unknown) => {
				if (request !== requestRef.current) return;
				setError(errorSentence(caught));
			})
			.finally(() => {
				if (request !== requestRef.current) return;
				setRefreshing(false);
			});
	}, []);

	useEffect(() => {
		load(true);
		return () => {
			requestRef.current += 1;
		};
	}, [gatewayId, load]);

	const allRuns = runs ?? [];
	const selectedWorkspace = resolveWorkspace(workspace, allRuns);
	const counts = workspaceCounts(allRuns, query);
	const visible = filterRuns(allRuns, selectedWorkspace, query);
	const summary = summarizeRuns(visible);
	const runningCount = visible.filter((run) => run.running).length;

	return (
		<div className="compact-runs" data-testid="runs">
			<div className="mfilter-row">
				<button
					type="button"
					className={`mfilter${selectedWorkspace === null ? " on" : ""}`}
					onClick={() => setWorkspace(null)}
				>
					All {allRuns.length > 0 ? <span className="n">{allRuns.length}</span> : null}
				</button>
				{counts.map((item) => (
					<button
						type="button"
						key={item.workspace}
						className={`mfilter${selectedWorkspace === item.workspace ? " on" : ""}`}
						onClick={() => setWorkspace(item.workspace)}
					>
						{item.workspace} <span className="n">{item.count}</span>
					</button>
				))}
				<span className="spacer" />
				<button
					type="button"
					className="mbtn small"
					disabled={refreshing || runs === null}
					onClick={() => load(false)}
					data-testid="runs-refresh"
				>
					{refreshing ? "Refreshing…" : "Refresh"}
				</button>
			</div>
			<div className="mpad" style={{ paddingTop: 0 }}>
				<input
					className="msearch"
					style={{ width: "100%" }}
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					placeholder="Filter by session, workspace, model…"
					aria-label="Filter runs"
				/>
			</div>
			{error !== null ? (
				<div className="mstrip err" role="alert" data-testid="runs-error">
					<span className="dot err" />
					<div className="txt">
						<span>{error}</span>
					</div>
					<button
						type="button"
						className="mbtn small"
						onClick={() => load(runs === null)}
						data-testid="runs-retry"
					>
						Retry
					</button>
				</div>
			) : null}
			<div className="mscroll compact-runs-scroll">
				{runs === null && error === null ? (
					<div className="mempty">Loading runs…</div>
				) : runs !== null && visible.length === 0 ? (
					<div className="mempty">
						{runs.length === 0
							? "No runs running"
							: query.trim() !== "" || selectedWorkspace !== null
								? "No runs match"
								: "No runs running"}
					</div>
				) : (
					visible.map((run) => (
						<div
							className="mrun"
							key={`${run.workspace}\u0000${run.conversationId}`}
							data-testid={`run-${run.workspace}-${run.conversationId}`}
						>
							<div className="mrun-top">
								<span className="st">
									<Dot tone={run.running ? "run" : "idle"} />
									{run.running ? "running" : "not running"}
								</span>
								<span className="when">
									{Number.isFinite(run.updatedAt) && run.updatedAt > 0
										? formatClock(run.updatedAt)
										: "—"}
								</span>
							</div>
							<div className="mrun-title">
								<span className="name">
									{run.title.trim() === "" ? "Untitled" : run.title}
								</span>
								{run.parent !== undefined && run.parent !== "" ? (
									<Tag tone="mute">subagent</Tag>
								) : null}
							</div>
							<div className="mrun-meta">
								{run.workspace}
								{modelLabel(run) !== "" ? ` · ${modelLabel(run)}` : ""}
							</div>
							<div className="mrun-facts">
								<span>{tokensLabel(run.tokens)}</span>
								<span className="cost">{formatCurrency(run.cost)}</span>
							</div>
						</div>
					))
				)}
			</div>
			<footer className="mfooter">
				<div className="rowline compact-runs-foot">
					<span>
						{runningCount} running
						{summary.workspaces.length > 0
							? ` · ${summary.workspaces.map((item) => `${item.workspace} ${item.count}`).join(" · ")}`
							: ""}
					</span>
					<span>{formatCurrency(summary.totalCost)} shown</span>
				</div>
			</footer>
		</div>
	);
}
