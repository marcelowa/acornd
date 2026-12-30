import type { SavedGateways } from "../mobileGateway";

export type { SavedGateways } from "../mobileGateway";

export const HOME = "https://acorn.example.ts.net";
export const LAB = "https://lab.example.ts.net";

export const defaultSavedGateways: SavedGateways = {
	gateways: [
		{ origin: HOME, name: "" },
		{ origin: LAB, name: "lab" },
	],
	active: HOME,
};

export interface MobileNativeOptions {
	list?: SavedGateways | undefined;
	probeDown?: string[] | undefined;
}

export interface MobileNativeCall {
	command: string;
	args: unknown;
}

export interface MobileNativeState {
	calls: MobileNativeCall[];
	getList(): SavedGateways;
	setList(next: SavedGateways): void;
	pressBack(): void;
}

declare global {
	interface Window {
		__ACORND_MOBILE_FIXTURE__?: MobileNativeState;
	}
}

/**
 * The native side of the bundled mobile page. Kept self-contained so Playwright can serialize it
 * into page.addInitScript and Storybook can call it directly.
 */
export function installMobileNativeScript(options: MobileNativeOptions = {}): void {
	const app = window as unknown as {
		__ACORND_MOBILE_HOST__: boolean;
		__TAURI_INTERNALS__: {
			transformCallback(callback: (event: unknown) => void): number;
			invoke(
				command: string,
				args: {
					event?: string;
					handler?: number;
					address?: string;
					next?: string;
					name?: string;
				},
			): Promise<unknown>;
		};
		__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(): void };
		__APP_CALLS__: MobileNativeCall[];
		__APP_BACK__?: () => void;
		__ACORND_MOBILE_FIXTURE__: MobileNativeState;
	};
	const callbacks = new Map<number, (event: unknown) => void>();
	let list: SavedGateways = JSON.parse(
		JSON.stringify(options.list ?? { gateways: [], active: null }),
	) as SavedGateways;
	const probeDown = new Set(options.probeDown ?? []);
	const calls: MobileNativeCall[] = [];
	let nextCallback = 1;
	app.__APP_CALLS__ = calls;
	app.__ACORND_MOBILE_HOST__ = true;
	app.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
	app.__TAURI_INTERNALS__ = {
		transformCallback(callback: (event: unknown) => void): number {
			callbacks.set(nextCallback, callback);
			return nextCallback++;
		},
		async invoke(
			command: string,
			args: {
				event?: string;
				handler?: number;
				address?: string;
				next?: string;
				name?: string;
			},
		) {
			if (command === "plugin:event|listen") {
				const handler = callbacks.get(args.handler ?? 0);
				if (args.event === "back") {
					app.__APP_BACK__ = () => handler?.({ event: "back", payload: null });
				}
				return args.handler;
			}
			calls.push({ command, args });
			if (command === "mobile_gateway_list") return list;
			if (command === "mobile_gateway_set") return null;
			if (command === "mobile_gateway_update") {
				list = {
					gateways: list.gateways.map((gateway) =>
						gateway.origin === args.address
							? { origin: args.next ?? "", name: args.name ?? "" }
							: gateway,
					),
					active: list.active === args.address ? (args.next ?? null) : list.active,
				};
				return list;
			}
			if (command === "mobile_gateway_forget") {
				const gateways = list.gateways.filter((gateway) => gateway.origin !== args.address);
				list = {
					gateways,
					active:
						list.active === args.address ? (gateways[0]?.origin ?? null) : list.active,
				};
				return list;
			}
			if (command === "probe_gateway") {
				if (probeDown.has(args.address ?? "")) throw new Error("the gateway is down");
				return { setup: false, signedIn: false };
			}
			return null;
		},
	};
	app.__ACORND_MOBILE_FIXTURE__ = {
		calls,
		getList: () => list,
		setList(next: SavedGateways): void {
			list = next;
		},
		pressBack(): void {
			app.__APP_BACK__?.();
		},
	};
}
