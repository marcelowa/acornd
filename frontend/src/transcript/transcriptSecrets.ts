import type { InputCapabilities } from "../bridge";
import type { GatewayConsoleData } from "../gatewayData";
import type { TranscriptSecrets } from "./Transcript";

export function transcriptSecrets(
	real: GatewayConsoleData,
	input: InputCapabilities,
): TranscriptSecrets {
	return {
		waiting: real.secretRequests,
		answered: real.answeredSecrets,
		jump: real.secretJump,
		focusValue: input.pointer === "fine",
		onJumped: real.clearSecretJump,
		substitutes: real.substitutes,
		admin: real.secretAdmin,
		onAnswer: real.answerSecret,
		onCancel: real.cancelSecret,
		typed: real.secretTyped,
	};
}
