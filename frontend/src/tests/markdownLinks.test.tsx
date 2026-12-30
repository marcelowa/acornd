import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewBridge } from "../bridgePreview";

afterEach(() => {
	vi.restoreAllMocks();
});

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

	it("opens a compact same-scheme link without resolving it against the console", async () => {
		const { openUrl } = await renderLinks("[compact](https:example.com/assistant-compact)");
		const event = click(screen.getByRole("link", { name: "compact" }));
		expect(event.defaultPrevented).toBe(true);
		expect(openUrl).toHaveBeenCalledWith("https://example.com/assistant-compact");
	});

	it("resolves relative links against the console origin", async () => {
		const { openUrl } = await renderLinks("[relative](/docs)");
		const event = click(screen.getByRole("link", { name: "relative" }));
		expect(event.defaultPrevented).toBe(true);
		expect(openUrl).toHaveBeenCalledWith(new URL("/docs", window.location.href).href);
	});

	it.each([
		{ scheme: "mailto", source: "[mail](mailto:someone@example.com)" },
		{ scheme: "javascript", source: "[script](javascript:alert(1))" },
		{ scheme: "file", source: "[file](file:///etc/passwd)" },
	] as const)("blocks $scheme links without calling the bridge", async ({ source }) => {
		const { container, openUrl } = await renderLinks(source);
		const link = container.querySelector("a");
		expect(link).not.toBeNull();
		if (link === null) return;
		const event = click(link);
		expect(event.defaultPrevented).toBe(true);
		expect(openUrl).not.toHaveBeenCalled();
	});

	it("logs a rejected bridge open without throwing unhandled", async () => {
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		const { openUrl } = await renderLinks("[docs](https://example.com/docs)");
		const failure = new Error("opening links: no browser");
		openUrl.mockRejectedValue(failure);
		const event = click(screen.getByRole("link", { name: "docs" }));
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() =>
			expect(errorLog).toHaveBeenCalledWith("acornd: could not open the link", failure),
		);
	});
});
