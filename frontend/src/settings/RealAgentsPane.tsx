import { useEffect, useState } from "react";
import { desktopBridge, errorSentence } from "../bridge";
import type { AgentLayerTrace, AgentSummaryView, AgentsData } from "../bridge";
import { Button, Tag } from "../components/primitives";
import { PaneErrorStrip, PaneLoading } from "./RealPaneShared";
import { loadAgents, settingsKeys } from "./loaders";
import { formatTraceContributes } from "./settingsData";
import { usePaneResource } from "./usePaneResource";

function TraceRows({ traces, prefix }: { traces: AgentLayerTrace[]; prefix: string }) {
	if (traces.length === 0) return <div className="dim">none</div>;
	return (
		<>
			{traces.map((trace, index) => {
				const contributes =
					trace.contributes === undefined
						? ""
						: formatTraceContributes(trace.contributes);
				return (
					<div
						className="trace-row"
						key={`${trace.layer}-${trace.path}-${index}`}
						data-testid={`${prefix}-${index}`}
					>
						<Tag tone="mute">{trace.layer !== "" ? trace.layer : "—"}</Tag>
						<span className="mono">{trace.path !== "" ? trace.path : "—"}</span>
						{contributes !== "" ? <span>{contributes}</span> : null}
					</div>
				);
			})}
		</>
	);
}

function ToolTags({ tools }: { tools: string[] | undefined }) {
	if (tools === undefined || tools.length === 0) return <span className="dim">none</span>;
	return (
		<span className="row" style={{ gap: 4, flexWrap: "wrap" }}>
			{tools.map((tool) => (
				<Tag key={tool} tone="mute">
					{tool}
				</Tag>
			))}
		</span>
	);
}

export function RealAgentsPane({
	gatewayId,
	workspace,
	onCount,
}: {
	gatewayId: string | undefined;
	workspace: string;
	onCount: (value: string | undefined) => void;
}) {
	const resource = usePaneResource<AgentsData>(settingsKeys.agents(gatewayId, workspace), () =>
		loadAgents(workspace),
	);
	const [selected, setSelected] = useState<string | null>(null);
	const [reloading, setReloading] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const data = resource.data;

	useEffect(() => {
		if (data === null) return;
		onCount(String(data.agents.length));
	}, [data, onCount]);

	useEffect(() => {
		if (data === null) return;
		if (selected !== null && data.agents.some((agent) => agent.name === selected)) {
			return;
		}
		setSelected(data.agents[0]?.name ?? null);
	}, [data, selected]);

	const reload = async (): Promise<void> => {
		if (reloading) return;
		setReloading(true);
		setActionError(null);
		const generation = resource.currentGeneration();
		try {
			await desktopBridge().reloadAgents(workspace);
			const next = await desktopBridge().workspaceAgents(workspace);
			if (!resource.isCurrent(generation)) return;
			resource.setData(next);
		} catch (caught) {
			if (!resource.isCurrent(generation)) return;
			setActionError(errorSentence(caught));
		} finally {
			if (resource.isCurrent(generation)) setReloading(false);
		}
	};

	const current: AgentSummaryView | undefined =
		data?.agents.find((agent) => agent.name === selected) ?? data?.agents[0];
	const resolved = current?.resolved;

	return (
		<>
			<div className="pane-h">
				<div className="h">Agents</div>
				<Button
					className="btn-sm"
					disabled={reloading || resource.loading}
					onClick={() => void reload()}
					data-testid="agents-reload"
				>
					{reloading ? "Reloading…" : "Reload from disk"}
				</Button>
			</div>
			<div
				className="pane-b agents-pane"
				style={{
					display: "flex",
					flexDirection: "column",
					padding: 0,
					overflow: "hidden",
				}}
			>
				{resource.error !== null ? (
					<PaneErrorStrip
						testId="agents-error"
						message={resource.error}
						retryTestId="agents-retry"
						onRetry={() => void resource.refresh(true)}
					/>
				) : null}
				{actionError !== null ? (
					<PaneErrorStrip
						testId="agents-action-error"
						message={actionError}
						retryTestId="agents-action-retry"
						onRetry={() => void reload()}
						dismissTestId="agents-action-dismiss"
						onDismiss={() => setActionError(null)}
					/>
				) : null}
				{resource.loading && data === null ? (
					<PaneLoading testId="agents-loading" />
				) : data === null ? null : data.agents.length === 0 ? (
					<div className="empty-pane" data-testid="agents-empty">
						No agents
					</div>
				) : (
					<div
						className="settings-agents-split"
						style={{
							display: "flex",
							flex: 1,
							minHeight: 0,
							overflow: "hidden",
						}}
					>
						<div
							className="mproviders"
							style={{ width: 240 }}
							data-testid="agents-list"
						>
							<div className="grp" style={{ padding: "10px 10px 6px" }}>
								Definitions
							</div>
							{data.agents.map((agent) => (
								<button
									type="button"
									key={agent.name}
									className={`pitem${current?.name === agent.name ? " on" : ""}`}
									onClick={() => setSelected(agent.name)}
									data-testid={`agent-row-${agent.name}`}
								>
									<div className="nm">{agent.name}</div>
									<div className="st">{agent.layer}</div>
									<div className="st">{agent.source}</div>
								</button>
							))}
						</div>
						<div className="pane-b" data-testid="agent-detail">
							{current !== undefined && resolved !== undefined ? (
								<>
									<div className="row" style={{ marginBottom: 14 }}>
										<div style={{ fontSize: 16, fontWeight: 600 }}>
											{current.name}
										</div>
										<Tag>{current.layer}</Tag>
										<span className="mono dim" style={{ fontSize: 11.5 }}>
											{current.source}
										</span>
									</div>
									{current.description !== undefined &&
									current.description !== "" ? (
										<div
											style={{ marginBottom: 14, fontSize: 13.5 }}
											data-testid="agent-description"
										>
											{current.description}
										</div>
									) : null}
									<div className="grid2">
										<div className="card" data-testid="agent-resolved">
											<h3 className="card-h">Resolved</h3>
											{resolved.model !== undefined &&
											resolved.model !== "" ? (
												<div className="kv">
													<span className="k">model</span>
													<span className="v mono">{resolved.model}</span>
												</div>
											) : null}
											{resolved.thinking !== undefined &&
											resolved.thinking !== "" ? (
												<div className="kv">
													<span className="k">thinking</span>
													<span className="v">{resolved.thinking}</span>
												</div>
											) : null}
											{resolved.source !== undefined &&
											resolved.source !== "" ? (
												<div className="kv">
													<span className="k">source</span>
													<span className="v mono">
														{resolved.source}
													</span>
												</div>
											) : null}
											<div className="kv">
												<span className="k">allow tools</span>
												<span className="v">
													<ToolTags tools={resolved.allowTools} />
												</span>
											</div>
											<div className="kv">
												<span className="k">deny tools</span>
												<span className="v">
													<ToolTags tools={resolved.denyTools} />
												</span>
											</div>
										</div>
										<div className="card" data-testid="agent-skills">
											<h3 className="card-h">Skills</h3>
											{resolved.skills.length === 0 ? (
												<div className="dim">none</div>
											) : (
												resolved.skills.map((skill) => {
													const info = data.skills.find(
														(item) => item.name === skill,
													);
													return (
														<div className="trace-row" key={skill}>
															<Tag tone="mute">{skill}</Tag>
															{info !== undefined &&
															info.description !== "" ? (
																<span>{info.description}</span>
															) : null}
														</div>
													);
												})
											)}
										</div>
									</div>
									<h2 className="gal-sub">Guards</h2>
									<div className="card" data-testid="agent-guards">
										{(resolved.guards ?? []).length === 0 ? (
											<div className="dim">none</div>
										) : (
											(resolved.guards ?? []).map((guard, index) => (
												<div
													className="trace-row"
													key={`${guard.tool}-${guard.arg}-${index}`}
													data-testid={`agent-guard-${index}`}
												>
													{guard.tool !== "" ? (
														<Tag tone="mute">{guard.tool}</Tag>
													) : null}
													{guard.arg !== "" ? (
														<span className="mono">{guard.arg}</span>
													) : null}
													{guard.pattern !== undefined &&
													guard.pattern !== "" ? (
														<span className="mono">
															{guard.pattern}
														</span>
													) : null}
													{guard.outside === true ? (
														<Tag tone="warn">outside</Tag>
													) : null}
													{guard.reason !== "" ? (
														<span>{guard.reason}</span>
													) : null}
												</div>
											))
										)}
									</div>
									{resolved.instructions !== undefined &&
									resolved.instructions !== "" ? (
										<>
											<h2 className="gal-sub">Instructions</h2>
											<div className="card" data-testid="agent-instructions">
												<pre
													style={{
														whiteSpace: "pre-wrap",
														margin: 0,
														fontFamily: "var(--font-ui)",
														fontSize: 13.5,
														lineHeight: 1.5,
													}}
												>
													{resolved.instructions}
												</pre>
											</div>
										</>
									) : null}
									<h2 className="gal-sub">Layer trace</h2>
									<div className="card" data-testid="agent-layer-trace">
										<h3 className="card-h">Agent</h3>
										<TraceRows traces={resolved.layers} prefix="agent-layer" />
										<h3 className="card-h" style={{ marginTop: 12 }}>
											Defaults
										</h3>
										<TraceRows traces={data.defaults} prefix="agent-default" />
									</div>
								</>
							) : null}
						</div>
					</div>
				)}
			</div>
		</>
	);
}
