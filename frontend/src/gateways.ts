import { useEffect, useState } from "react";
import { desktopBridge } from "./bridge";
import type {
	ConnectInput,
	ConnectResult,
	Gateway,
	GatewayPatch,
	GatewayState,
	GatewayStore,
} from "./bridge";

export type { ConnectInput, ConnectResult, Gateway, GatewayPatch, GatewayState, GatewayStore };

export function readGatewayStore(): GatewayStore {
	return desktopBridge().gateways.read();
}

export function subscribeGateways(listener: () => void): () => void {
	return desktopBridge().gateways.subscribe(listener);
}

export function useGatewayStore(): GatewayStore {
	const [store, setStore] = useState<GatewayStore>(() => readGatewayStore());
	useEffect(() => subscribeGateways(() => setStore(readGatewayStore())), []);
	return store;
}

export function activeGateway(store: GatewayStore): Gateway | undefined {
	return store.gateways.find((gateway) => gateway.id === store.activeId) ?? store.gateways[0];
}

/** Switch the one active gateway. The old view is cleared by the console until it answers. */
export function switchGateway(id: string): void {
	void desktopBridge().gateways.switch(id);
}

export function retryGateway(): void {
	const store = readGatewayStore();
	const active = activeGateway(store);
	if (active === undefined) return;
	switchGateway(active.id);
}

/**
 * Connect a gateway. The browser preview answers from local rules; the shell bridge replaces
 * that with the session routes and keeps the token in the Keychain.
 */
export function addGateway(input: ConnectInput): Promise<ConnectResult> {
	return desktopBridge().gateways.add(input);
}

export function updateGateway(id: string, patch: GatewayPatch): Promise<void> {
	return desktopBridge().gateways.update(id, patch);
}

/** Replace a gateway token. The old token stays until the shell verifies the new one. */
export function replaceToken(id: string, token: string): Promise<ConnectResult> {
	return desktopBridge().gateways.replaceToken(id, token);
}

export function forgetGateway(id: string): Promise<void> {
	return desktopBridge().gateways.forget(id);
}

export function checkGateway(id: string): Promise<GatewayState> {
	return desktopBridge().gateways.check(id);
}

export function requestNewGateway(): void {
	desktopBridge().gateways.requestNew();
}

export function hasNewGatewayRequest(): boolean {
	return desktopBridge().gateways.hasNewRequest();
}

export function clearNewGatewayRequest(): void {
	desktopBridge().gateways.clearNewRequest();
}

export function gatewayStateLabel(state: GatewayState): string {
	switch (state) {
		case "connected":
			return "connected";
		case "connecting":
			return "connecting…";
		case "offline":
			return "offline";
		case "unauthorized":
			return "unauthorized";
		case "saved":
			return "";
	}
}
