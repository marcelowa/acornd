import { describe, expect, it } from "vitest";
import { MAX_POINTS, chartRefusal, parseChart } from "../transcript/chart-source";
import { MANY, parseSpark, sparkRefusal } from "../transcript/spark-source";

describe("reading a chart fence", () => {
	it("a name and a number per line, in the order written", () => {
		expect(parseChart("passes: 131\nfails: 5")).toEqual([
			{ label: "passes", value: 131 },
			{ label: "fails", value: 5 },
		]);
	});

	it("blank lines around the bars are nothing", () => {
		expect(parseChart("\npasses: 2\n\n")).toEqual([{ label: "passes", value: 2 }]);
	});

	it("a decimal is a number, and a label may hold spaces or a colon", () => {
		expect(parseChart("first run: 2.5")).toEqual([{ label: "first run", value: 2.5 }]);
		expect(parseChart("a: b: 3")).toEqual([{ label: "a: b", value: 3 }]);
	});

	it("a line that is not name: number is no chart at all", () => {
		expect(parseChart("passes: 131\nfails a lot")).toBeUndefined();
		expect(parseChart("passes 131")).toBeUndefined();
		expect(parseChart("passes: -3")).toBeUndefined();
		expect(parseChart("passes: 1,204")).toBeUndefined();
		expect(parseChart("")).toBeUndefined();
	});

	it("more bars than the console draws is a table, not a chart", () => {
		const many = Array.from({ length: MAX_POINTS + 1 }, (_, index) => `bar ${index}: 1`).join(
			"\n",
		);
		expect(parseChart(many)).toBeUndefined();
		expect(parseChart(many.split("\n").slice(0, MAX_POINTS).join("\n"))).toHaveLength(
			MAX_POINTS,
		);
	});

	it("a refusal says which of the two things went wrong", () => {
		expect(chartRefusal("passes: 131\nfails a lot")).toContain("name: number");
		expect(
			chartRefusal(Array.from({ length: MAX_POINTS + 1 }, () => "a: 1").join("\n")),
		).toContain(`${MAX_POINTS}`);
	});
});

describe("reading a spark fence", () => {
	it("numbers in a line, however they are spaced", () => {
		expect(parseSpark("1 4 2 8 5")).toEqual([1, 4, 2, 8, 5]);
		expect(parseSpark("1, 4, 2")).toEqual([1, 4, 2]);
		expect(parseSpark("1\n4\n2\n8")).toEqual([1, 4, 2, 8]);
		expect(parseSpark("-2 -1 0 1")).toEqual([-2, -1, 0, 1]);
		expect(parseSpark("0.5 1 1.5")).toEqual([0.5, 1, 1.5]);
	});

	it("fewer than three numbers is not a shape", () => {
		expect(parseSpark("1 4")).toBeUndefined();
		expect(parseSpark("")).toBeUndefined();
	});

	it("a line that is not all numbers is no sparkline", () => {
		expect(parseSpark("1 4 lots 8")).toBeUndefined();
		expect(parseSpark("1e3 4 8")).toEqual([1000, 4, 8]);
		expect(parseSpark("NaN 4 8")).toBeUndefined();
	});

	it("past the last point the console draws, it is a chart", () => {
		const many = Array.from({ length: MANY + 1 }, (_, index) => String(index)).join(" ");
		expect(parseSpark(many)).toBeUndefined();
		expect(parseSpark(many.split(" ").slice(0, MANY).join(" "))).toHaveLength(MANY);
	});

	it("a refusal says which of the three things went wrong", () => {
		expect(sparkRefusal("1 4")).toContain("fewer than");
		expect(sparkRefusal(Array.from({ length: MANY + 1 }, () => "1").join(" "))).toContain(
			`more than ${MANY}`,
		);
		expect(sparkRefusal("1 4 lots 8")).toContain("not a number");
	});
});
