import { Button } from "../components/primitives";
import { setupDone, setupSteps, type SetupInput, type SetupPane } from "./setupData";

function DoneMark() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 12 12"
			width="12"
			height="12"
			style={{ display: "inline-block", verticalAlign: "-1px", marginRight: 5 }}
		>
			<path
				d="M2.5 6.5 5 9l4.5-5.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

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
								{step.done ? <DoneMark /> : null}
								{step.title}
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
