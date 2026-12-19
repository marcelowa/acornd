import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "../transcript/markdown";

describe("the markdown component", () => {
	it("draws callouts, checklists and custom fences", () => {
		const source = [
			"> [!WARNING]",
			"> careful **now**",
			"",
			"- [x] done",
			"- [ ] waiting",
			"",
			"```steps",
			"doing: build it",
			"```",
			"",
			"```matrix",
			"target | unit",
			"linux | pass",
			"```",
			"",
			"```stats",
			"files: 12",
			"```",
			"",
			"```tree",
			"ui/src/chart.tsx",
			"```",
			"",
			"```chart",
			"passes: 4",
			"fails: 1",
			"```",
			"",
			"```spark",
			"1 4 2 8",
			"```",
		].join("\n");
		const { container } = render(<Markdown>{source}</Markdown>);
		expect(container.querySelector(".callout-warning")).not.toBeNull();
		expect(container.querySelector(".task-list")).not.toBeNull();
		expect(container.textContent).toContain("1/2");
		expect(container.querySelector(".steps")).not.toBeNull();
		expect(container.querySelector(".matrix")).not.toBeNull();
		expect(container.querySelector(".stats")).not.toBeNull();
		expect(container.querySelector(".tree")).not.toBeNull();
		expect(container.querySelector(".chart-block")).not.toBeNull();
		expect(container.querySelector(".spark-block")).not.toBeNull();
	});

	it("refuses a broken chart and spark with their source and reason", () => {
		const { container } = render(
			<Markdown>{"```chart\nnot a count\n```\n\n```spark\n1 2\n```"}</Markdown>,
		);
		expect(container.textContent).toContain(
			"Chart not drawn: a line that is not `name: number`",
		);
		expect(container.textContent).toContain("Spark not drawn: fewer than 3 numbers");
	});

	it("keeps an open fence as text while streaming", () => {
		const { container, rerender } = render(
			<Markdown streaming>{"prose\n\n```chart\npasses: 4"}</Markdown>,
		);
		expect(container.querySelector(".chart-block")).toBeNull();
		rerender(<Markdown streaming={false}>{"prose\n\n```chart\npasses: 4\n```"}</Markdown>);
		expect(container.querySelector(".chart-block")).not.toBeNull();
	});

	it("renders sender markdown bodies and sanitises links", () => {
		render(<Markdown>{"**bold** [x](https://example.com)"}</Markdown>);
		const link = screen.getByRole("link", { name: "x" });
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noreferrer noopener");
		expect(screen.getByText("bold").tagName).toBe("STRONG");
	});
});
