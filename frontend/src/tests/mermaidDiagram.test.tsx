import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mermaidMock = vi.hoisted(() => ({
	initialize: vi.fn(),
	render: vi.fn(),
}));

vi.mock("mermaid", () => ({ default: mermaidMock }));

const { MermaidDiagram } = await import("../transcript/mermaid-diagram");

beforeEach(() => {
	mermaidMock.initialize.mockReset();
	mermaidMock.render.mockReset();
});

describe("the mermaid diagram", () => {
	it("draws a diagram lazily and removes hostile markup", async () => {
		mermaidMock.render.mockResolvedValue({
			svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><text>Ask</text></svg>',
		});
		const { container } = render(<MermaidDiagram source={"graph TD\n  A --> B"} />);
		await waitFor(() =>
			expect(container.querySelector(".mermaid-block")?.getAttribute("data-state")).toBe(
				"drawn",
			),
		);
		expect(mermaidMock.initialize).toHaveBeenCalledWith(
			expect.objectContaining({ securityLevel: "strict", theme: "base" }),
		);
		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("text")?.textContent).toBe("Ask");
	});

	it("shows the source and the reason when mermaid refuses it", async () => {
		mermaidMock.render.mockRejectedValue(new Error("Parse error\nmore detail"));
		const { container } = render(<MermaidDiagram source={"not a diagram"} />);
		await waitFor(() => expect(container.textContent).toContain("Diagram not drawn"));
		expect(container.textContent).toContain("Parse error");
		expect(container.textContent).toContain("not a diagram");
	});

	it("refuses too-large source without loading mermaid", async () => {
		const source = "a".repeat(8 * 1024 + 1);
		const { container } = render(<MermaidDiagram source={source} />);
		await waitFor(() =>
			expect(container.textContent).toContain("the source is longer than 8 kB"),
		);
		expect(mermaidMock.render).not.toHaveBeenCalled();
	});
});
