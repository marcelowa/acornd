import { describe, expect, it } from "vitest";
import { createFakeGatewayConfig } from "../../tests/journeys/fake-gateway";
import { defaultHostCapabilities, defaultInputCapabilities } from "../capabilities";

describe("fake gateway host overrides", () => {
	it("defaults to desktop capabilities and wide layout", () => {
		const config = createFakeGatewayConfig();
		expect(config.capabilities).toEqual(defaultHostCapabilities("desktop"));
		expect(config.inputCapabilities).toEqual(defaultInputCapabilities("desktop"));
		expect(config.layout).toBe("wide");
	});

	it("accepts a host shorthand and a layout override", () => {
		const config = createFakeGatewayConfig({ host: "mobile", layout: "compact" });
		expect(config.capabilities).toEqual(defaultHostCapabilities("mobile"));
		expect(config.inputCapabilities).toEqual(defaultInputCapabilities("mobile"));
		expect(config.layout).toBe("compact");
	});

	it("accepts a partial capability record", () => {
		const config = createFakeGatewayConfig({
			capabilities: { host: "web", multiGateway: true, shortcuts: true },
			layout: "wide",
		});
		expect(config.capabilities).toEqual({
			...defaultHostCapabilities("web"),
			multiGateway: true,
			shortcuts: true,
		});
		expect(config.layout).toBe("wide");
	});

	it("accepts input capability overrides independently from layout", () => {
		const config = createFakeGatewayConfig({
			capabilities: { host: "desktop" },
			layout: "wide",
			inputCapabilities: { touch: true, hover: false, pointer: "coarse" },
		});
		expect(config.inputCapabilities).toEqual({
			touch: true,
			hover: false,
			pointer: "coarse",
		});
		expect(config.layout).toBe("wide");
	});
});
