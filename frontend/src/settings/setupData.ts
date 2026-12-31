export type SetupPane = "models" | "remote" | "people";

export interface SetupInput {
	hasProvider: boolean;
	hasModel: boolean;
	remoteConfigured: boolean;
	remoteRestartRequired: boolean;
	memberCount?: number | undefined;
}

export interface SetupStep {
	id: "provider" | "models" | "remote" | "people";
	title: string;
	action: string;
	pane: SetupPane;
	done: boolean;
}

export function setupSteps(input: SetupInput): SetupStep[] {
	const remoteOn = input.remoteConfigured && !input.remoteRestartRequired;
	const steps: SetupStep[] = [
		{
			id: "provider",
			title: "Add a provider key",
			action: "Add a key",
			pane: "models",
			done: input.hasProvider,
		},
		{
			id: "models",
			title: "Choose the models this install may use",
			action: "Choose models",
			pane: "models",
			done: input.hasModel,
		},
		{
			id: "remote",
			title: "Reach it from outside",
			action: input.remoteRestartRequired ? "Turn it on" : "Set it up",
			pane: "remote",
			done: remoteOn,
		},
	];
	if (input.memberCount !== undefined) {
		steps.push({
			id: "people",
			title: "Invite somebody",
			action: "Add a person",
			pane: "people",
			done: input.memberCount > 1,
		});
	}
	return steps;
}

export function setupDone(steps: SetupStep[]): boolean {
	return steps.every((step) => step.done);
}
