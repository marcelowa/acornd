import { useEffect, useState } from "react";
import { desktopBridge } from "./bridge";

export type PasskeyAvailability = "unknown" | "available" | "unavailable";

/**
 * Whether this host and address can run passkey ceremonies. The bridge decides: the web and
 * mobile bridges check the browser's secure context, while Tauri desktop answers false because
 * WebAuthn cannot run from its origin. "unknown" is the time before the bridge answers.
 */
export function usePasskeyAvailability(): PasskeyAvailability {
	const [availability, setAvailability] = useState<PasskeyAvailability>("unknown");
	useEffect(() => {
		let alive = true;
		const bridge = desktopBridge();
		const check = bridge.passkeysAvailable;
		if (typeof check !== "function") {
			setAvailability("unavailable");
			return;
		}
		void check.call(bridge).then(
			(value) => {
				if (alive) setAvailability(value === true ? "available" : "unavailable");
			},
			() => {
				if (alive) setAvailability("unavailable");
			},
		);
		return () => {
			alive = false;
		};
	}, []);
	return availability;
}

/** Whether passkey controls are available; no control renders until the answer is true. */
export function usePasskeysAvailable(): boolean {
	return usePasskeyAvailability() === "available";
}

/** Why passkey controls are hidden and what the person can use instead. */
export function passkeyUnavailableSentence(
	desktop: boolean,
	purpose: "sign-in" | "account",
): string {
	if (desktop) {
		return purpose === "account"
			? "Passkeys are not available in the desktop app. Open this gateway in a browser over HTTPS or localhost to add one."
			: "Passkeys are not available in the desktop app. Use your password, install token, or setup code.";
	}
	return purpose === "account"
		? "Passkeys are not available here. Open this gateway over HTTPS or localhost on a hostname to add one."
		: "Passkeys need HTTPS or localhost on a hostname. Use your password, install token, or setup code.";
}
