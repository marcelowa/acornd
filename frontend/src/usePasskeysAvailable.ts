import { useEffect, useState } from "react";
import { desktopBridge } from "./bridge";

/**
 * Whether this host and address can run passkey ceremonies. The bridge decides: the web and
 * mobile bridges check the browser's secure context, while Tauri desktop answers false because
 * WebAuthn cannot run from its origin. No control renders until the answer is true.
 */
export function usePasskeysAvailable(): boolean {
	const [available, setAvailable] = useState(false);
	useEffect(() => {
		let alive = true;
		const bridge = desktopBridge();
		const check = bridge.passkeysAvailable;
		if (typeof check !== "function") return;
		void check.call(bridge).then(
			(value) => {
				if (alive) setAvailable(value === true);
			},
			() => undefined,
		);
		return () => {
			alive = false;
		};
	}, []);
	return available;
}
