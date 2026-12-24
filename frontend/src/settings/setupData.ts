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
	why: string;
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
			why: "The assistant runs a model, and a model comes from a provider this install has a key for.",
			action: "Add a key",
			pane: "models",
			done: input.hasProvider,
		},
		{
			id: "models",
			title: "Choose the models this install may use",
			why: "A fresh install allows none until you tick them, and the default is what a new conversation starts from.",
			action: "Choose models",
			pane: "models",
			done: input.hasModel,
		},
		{
			id: "remote",
			title: "Reach it from outside",
			why: "A Cloudflare Tunnel carries a browser to this console without a VPN; people sign in with acornd itself.",
			action: input.remoteRestartRequired ? "Turn it on" : "Set it up",
			pane: "remote",
			done: remoteOn,
		},
	];
	if (input.memberCount !== undefined) {
		steps.push({
			id: "people",
			title: "Invite somebody",
			why: "Add their address, then send them the link. They set a password and sign in, and nothing else gets in.",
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
