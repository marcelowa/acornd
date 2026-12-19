import { Button } from "../components/primitives";
import { setupDone, setupSteps, type SetupInput, type SetupPane } from "./setupData";

export function SetupChecklist({
	input,
	onOpen,
}: {
	input: SetupInput;
	onOpen: (pane: SetupPane) => void;
}) {
	const steps = setupSteps(input);
	if (setupDone(steps)) return null;
	return (
		<div className="card" data-testid="settings-setup">
			<h3 className="card-h">Getting started</h3>
			<div className="dim" style={{ fontSize: 12, marginBottom: 12 }}>
				Four things this install needs before it is useful. None of them is a prerequisite
				for another, and anything already done says so.
			</div>
			<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
				{steps.map((step) => (
					<div className="engine-row" key={step.id} data-testid={`setup-step-${step.id}`}>
						<div style={{ flex: 1, minWidth: 0 }}>
							<div
								style={{
									fontSize: 13,
									color: step.done ? "var(--fg-dim)" : "var(--fg)",
								}}
							>
								{step.done ? "✓ " : ""}
								{step.title}
							</div>
							<div className="dim" style={{ fontSize: 12 }}>
								{step.why}
							</div>
						</div>
						{step.done ? null : (
							<Button
								className="btn-sm"
								onClick={() => onOpen(step.pane)}
								data-testid={`setup-open-${step.id}`}
							>
								{step.action}
							</Button>
						)}
					</div>
				))}
			</div>
		</div>
	);
}
