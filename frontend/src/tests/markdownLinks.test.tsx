import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createPreviewBridge } from "../bridgePreview";

async function renderLinks(source: string) {
	vi.resetModules();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
	const bridge = createPreviewBridge();
	const openUrl = vi.spyOn(bridge, "openUrl").mockResolvedValue(undefined);
	window.__ACORND_TEST_BRIDGE__ = bridge;
	const { Markdown } = await import("../transcript/markdown");
	return { ...render(<Markdown>{source}</Markdown>), openUrl };
}

function click(element: Element): MouseEvent {
	const event = new MouseEvent("click", { bubbles: true, cancelable: true });
	element.dispatchEvent(event);
	return event;
}

describe("markdown links", () => {
	it("opens http and https links through the bridge and prevents default", async () => {
		const { openUrl } = await renderLinks(
			"[docs](https://example.com/docs) and [plain](http://example.com)",
		);
		const https = click(screen.getByRole("link", { name: "docs" }));
		expect(https.defaultPrevented).toBe(true);
		expect(openUrl).toHaveBeenCalledWith("https://example.com/docs");

		const http = click(screen.getByRole("link", { name: "plain" }));
		expect(http.defaultPrevented).toBe(true);
		expect(openUrl).toHaveBeenCalledWith("http://example.com");
		expect(openUrl).toHaveBeenCalledTimes(2);
	});

	it("blocks non-http links without calling the bridge", async () => {
		const { container, openUrl } = await renderLinks("[mail](mailto:someone@example.com)");
		const link = container.querySelector("a");
		expect(link).not.toBeNull();
		if (link === null) return;
		const event = click(link);
		expect(event.defaultPrevented).toBe(true);
		expect(openUrl).not.toHaveBeenCalled();
	});
});
