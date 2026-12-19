import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { RunRow } from "../bridge";
import { WindowFrame } from "../components/WindowFrame";
import { Button, Dot, Tag } from "../components/primitives";
import { activeGateway, useGatewayStore } from "../gateways";
import { filterRuns, resolveWorkspace, summarizeRuns, workspaceCounts } from "../runs/runsData";
import { formatClock, formatCurrency, parseRunsAnswer } from "../slice8Data";

interface PreviewRunRow {
	id: string;
	session: string;
	workspace: string;
	tone: "run" | "ok" | "warn" | "err" | "idle";
	state: string;
	command: string;
	started: string;
	duration: string;
	cost: string;
}

const rows: PreviewRunRow[] = [
	{
		id: "r1",
		session: "Refactor the SSE hub",
		workspace: "acornd",
		tone: "run",
		state: "running",
		command: "go test ./internal/control",
		started: "14:02:11",
		duration: "2m 14s",
		cost: "$0.42",
	},
	{
		id: "r2",
		session: "Budget page: images",
		workspace: "site",
		tone: "run",
		state: "running",
		command: "bun run build",
		started: "14:03:14",
		duration: "1m 12s",
		cost: "$0.19",
	},
	{
		id: "r3",
		session: "Nightly docs build",
		workspace: "site",
		tone: "run",
		state: "running",
		command: "mkdocs build",
		started: "14:01:44",
		duration: "2m 40s",
		cost: "$0.03",
	},
	{
		id: "r4",
		session: "ADR 0041 review",
		workspace: "acornd",
		tone: "warn",
		state: "waiting",
		command: "needs you",
		started: "14:04:02",
		duration: "12s",
		cost: "$0.02",
	},
	{
		id: "r5",
		session: "Fixture drift in wire tests",
		workspace: "acornd",
		tone: "ok",
		state: "done",
		command: "go test ./...",
		started: "13:59:08",
		duration: "3m 02s",
		cost: "$1.18",
	},
	{
		id: "r6",
		session: "Sandbox wake hang",
		workspace: "acornd",
		tone: "err",
		state: "failed",
		command: "go test ./internal/sandbox",
		started: "13:42:10",
		duration: "0m 18s",
		cost: "$0.63",
	},
];

type Filter = "all" | "running" | "waiting" | "failed";

function PreviewRuns() {
	const [filter, setFilter] = useState<Filter>("all");
	const [query, setQuery] = useState("");
	const visible = rows.filter((row) => {
		if (filter === "running" && row.state !== "running") return false;
		if (filter === "waiting" && row.state !== "waiting") return false;
		if (filter === "failed" && row.state !== "failed") return false;
		const needle = query.trim().toLowerCase();
		if (needle === "") return true;
		return `${row.session} ${row.workspace} ${row.command}`.toLowerCase().includes(needle);
	});

	return (
		<WindowFrame title="Runs — all workspaces">
			<div className="runs-window" data-testid="runs">
				<div className="toolbar">
					<div className="seg" style={{ width: 320 }}>
						{(
							[
								["all", "All"],
								["running", "Running 3"],
								["waiting", "Waiting 1"],
								["failed", "Failed 1"],
							] as [Filter, string][]
						).map(([value, label]) => (
							<button
								type="button"
								key={value}
								className={filter === value ? "on" : ""}
								onClick={() => setFilter(value)}
							>
								{label}
							</button>
						))}
					</div>
					<span className="chip mono">last 24h</span>
					<span style={{ flex: 1 }} />
					<div className="search" style={{ width: 220 }}>
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Filter by session, command…"
							aria-label="Filter runs"
						/>
					</div>
				</div>
				<div className="mwrap" style={{ flex: 1 }}>
					<table className="mtbl">
						<thead>
							<tr>
								<th>State</th>
								<th>Session</th>
								<th>Workspace</th>
								<th>Command</th>
								<th>Started</th>
								<th>Duration</th>
								<th>Cost</th>
							</tr>
						</thead>
						<tbody>
							{visible.map((row) => (
								<tr key={row.id}>
									<td>
										<div className="row" style={{ gap: 6 }}>
											<Dot tone={row.tone} />
											<span style={{ fontSize: 13, color: "var(--fg-dim)" }}>
												{row.state}
											</span>
										</div>
									</td>
									<td style={{ color: "var(--fg)" }}>{row.session}</td>
									<td className="mono">{row.workspace}</td>
									<td className="mono">{row.command}</td>
									<td className="mono">{row.started}</td>
									<td className="mono">{row.duration}</td>
									<td className="mono">{row.cost}</td>
								</tr>
							))}
						</tbody>
					</table>
					{visible.length === 0 ? <div className="empty-pane">No runs</div> : null}
				</div>
				<div className="statusbar">
					<span>14 runs</span>
					<span className="live">3 running</span>
					<span>1 waiting on you</span>
					<span>1 failed</span>
					<span className="spacer" />
					<span>today 41 runs · $6.14</span>
				</div>
			</div>
		</WindowFrame>
	);
}

type LoadMode = "initial" | "manual" | "poll";

function updatedLabel(updatedAt: number): string {
	if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "—";
	return formatClock(updatedAt);
}

function modelLabel(run: RunRow): string {
	const parts = [(run.model ?? "").trim(), (run.thinking ?? "").trim()].filter(
		(part) => part !== "",
	);
	return parts.length === 0 ? "—" : parts.join(" · ");
}

function tokensLabel(tokens: number): string {
	if (!Number.isFinite(tokens)) return "0";
	return String(Math.trunc(tokens));
}

function RealRuns() {
	const store = useGatewayStore();
	const gatewayId = activeGateway(store)?.id ?? "";
	const [runs, setRuns] = useState<RunRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [workspace, setWorkspace] = useState<string | null>(null);
	const [query, setQuery] = useState("");

	const mountedRef = useRef(true);
	const generationRef = useRef(0);
	const drainingRef = useRef(false);
	const pendingRef = useRef<LoadMode | null>(null);

	const pump = useCallback((): void => {
		if (drainingRef.current) return;
		drainingRef.current = true;
		void (async () => {
			try {
				while (mountedRef.current && pendingRef.current !== null) {
					const mode = pendingRef.current;
					pendingRef.current = null;
					const generation = generationRef.current;
					if (mode === "initial") setLoading(true);
					if (mode === "manual") setRefreshing(true);
					if (mode !== "poll") setError(null);
					try {
						const raw = await desktopBridge().listRuns();
						if (mountedRef.current && generation === generationRef.current) {
							setRuns(parseRunsAnswer(raw).runs);
							setError(null);
						}
					} catch (caught) {
						if (mountedRef.current && generation === generationRef.current) {
							setError(errorSentence(caught));
						}
					} finally {
						if (mountedRef.current && generation === generationRef.current) {
							if (mode === "initial") setLoading(false);
							if (mode === "manual") setRefreshing(false);
						}
					}
				}
			} finally {
				drainingRef.current = false;
			}
		})();
	}, []);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		generationRef.current += 1;
		setRuns([]);
		setError(null);
		setWorkspace(null);
		setQuery("");
		setLoading(true);
		setRefreshing(false);
		pendingRef.current = "initial";
		pump();
		return () => {
			pendingRef.current = null;
		};
	}, [gatewayId, pump]);

	const refresh = useCallback((): void => {
		if (drainingRef.current || pendingRef.current !== null) return;
		pendingRef.current = "manual";
		pump();
	}, [pump]);

	useEffect(() => {
		const timer = window.setInterval(() => {
			if (drainingRef.current || pendingRef.current !== null) return;
			pendingRef.current = "poll";
			pump();
		}, 5000);
		return () => window.clearInterval(timer);
	}, [pump]);

	const selectedWorkspace = resolveWorkspace(workspace, runs);
	useEffect(() => {
		if (workspace !== null && selectedWorkspace === null) setWorkspace(null);
	}, [workspace, selectedWorkspace]);

	const counts = workspaceCounts(runs, query);
	const visible = filterRuns(runs, selectedWorkspace, query);
	const allSummary = summarizeRuns(runs);
	const visibleSummary = summarizeRuns(visible);

	return (
		<WindowFrame title="Runs — all workspaces">
			<div className="runs-window" data-testid="runs">
				<div className="toolbar">
					<div
						className="seg"
						style={{ maxWidth: "100%", overflowX: "auto", minWidth: 0 }}
					>
						<button
							type="button"
							className={selectedWorkspace === null ? "on" : ""}
							onClick={() => setWorkspace(null)}
						>
							All
						</button>
						{counts.map((item) => (
							<button
								type="button"
								key={item.workspace}
								className={selectedWorkspace === item.workspace ? "on" : ""}
								onClick={() => setWorkspace(item.workspace)}
							>
								{item.workspace} {item.count}
							</button>
						))}
					</div>
					{allSummary.maxUpdatedAt > 0 ? (
						<span className="chip mono">
							updated {formatClock(allSummary.maxUpdatedAt)}
						</span>
					) : null}
					<span style={{ flex: 1 }} />
					<div className="search" style={{ width: 240 }}>
						<input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Filter by session, workspace, model…"
							aria-label="Filter runs"
						/>
					</div>
					<Button
						className="btn-sm"
						onClick={refresh}
						disabled={loading || refreshing}
						data-testid="runs-refresh"
					>
						{refreshing ? "Refreshing…" : "Refresh"}
					</Button>
				</div>
				{error !== null ? (
					<div className="gw-strip err" role="alert" data-testid="runs-error">
						<Dot tone="err" />
						<span>{error}</span>
						<span className="spacer" />
						<Button
							className="btn-sm"
							onClick={refresh}
							disabled={loading || refreshing}
							data-testid="runs-retry"
						>
							Retry
						</Button>
					</div>
				) : null}
				<div className="mwrap" style={{ flex: 1 }}>
					<table className="mtbl">
						<thead>
							<tr>
								<th>State</th>
								<th>Session</th>
								<th>Workspace</th>
								<th>Updated</th>
								<th>Model</th>
								<th>Cost</th>
								<th>Tokens</th>
							</tr>
						</thead>
						<tbody>
							{visible.map((run) => (
								<tr key={`${run.workspace}\u0000${run.conversationId}`}>
									<td>
										<div className="row" style={{ gap: 6 }}>
											<Dot tone={run.running ? "run" : "idle"} />
											<span style={{ fontSize: 13, color: "var(--fg-dim)" }}>
												{run.running ? "running" : "not running"}
											</span>
										</div>
									</td>
									<td style={{ color: "var(--fg)" }}>
										<div className="row" style={{ gap: 6 }}>
											<span>
												{run.title.trim() === "" ? "Untitled" : run.title}
											</span>
											{run.parent !== undefined && run.parent !== "" ? (
												<Tag tone="mute">subagent</Tag>
											) : null}
										</div>
									</td>
									<td className="mono">{run.workspace}</td>
									<td className="mono">{updatedLabel(run.updatedAt)}</td>
									<td className="mono">{modelLabel(run)}</td>
									<td className="mono">{formatCurrency(run.cost)}</td>
									<td className="mono">{tokensLabel(run.tokens)}</td>
								</tr>
							))}
						</tbody>
					</table>
					{loading && runs.length === 0 ? (
						<div className="empty-pane">Loading runs…</div>
					) : null}
					{!loading && visible.length === 0 && (error === null || runs.length > 0) ? (
						<div className="empty-pane">
							{runs.length === 0 ? "No runs running" : "No runs match"}
						</div>
					) : null}
				</div>
				<div className="statusbar">
					<span className="live">{visible.length} running</span>
					{visibleSummary.workspaces.length > 0 ? (
						<span>
							{visibleSummary.workspaces
								.map((item) => `${item.workspace} ${item.count}`)
								.join(" · ")}
						</span>
					) : null}
					<span className="spacer" />
					{visible.length > 0 ? (
						<span>{formatCurrency(visibleSummary.totalCost)} shown</span>
					) : null}
				</div>
			</div>
		</WindowFrame>
	);
}

export function Runs() {
	const realMode = desktopBridge().kind !== "preview";
	return realMode ? <RealRuns /> : <PreviewRuns />;
}
