import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const storiesRoot = resolve(process.cwd(), "src/stories");

function storyFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...storyFiles(path));
		else if (entry.isFile() && entry.name.endsWith(".stories.tsx")) files.push(path);
	}
	return files.sort();
}

function expectedTitle(relativePath: string): string {
	const parts = relativePath.split(sep);
	const file = parts.pop() ?? "";
	const dirs = parts.slice(1);
	const root = parts[0];
	const stem = file.replace(/\.stories\.tsx$/, "");
	let group: string | undefined;
	if (root === "components" && dirs.length === 0) group = "Components";
	else if (root === "screens" && dirs.length >= 1) group = "Screens";
	else if (root === "features" && dirs.length >= 1) group = "Features";
	else if (root === "changes" && dirs.length >= 1) group = "Changes";
	if (group === undefined) {
		throw new Error(
			`${relativePath}: must be under components/, screens/, features/ or changes/`,
		);
	}
	const segments = [group, ...dirs];
	const lastDir = dirs[dirs.length - 1];
	if (group !== "Changes" && stem !== lastDir) segments.push(stem);
	if (group === "Changes") segments.push(stem);
	return segments.join("/");
}

function metaTitle(source: string, relativePath: string): string {
	const match = source.match(/\btitle:\s*(?:"([^"]+)"|'([^']+)')/);
	const title = match?.[1] ?? match?.[2];
	if (title === undefined) throw new Error(`${relativePath}: story meta has no explicit title`);
	return title;
}

function storyNames(source: string, relativePath: string): string[] {
	const chunks = source.split(/^export const \w+: Story = \{/m).slice(1);
	if (chunks.length === 0) return [];
	return chunks.map((chunk) => {
		const match = chunk.match(/^\tname:\s*(?:"([^"]*)"|'([^']*)')/m);
		const name = match?.[1] ?? match?.[2];
		if (name === undefined) throw new Error(`${relativePath}: a story is missing a name`);
		return name;
	});
}

describe("story catalogue", () => {
	const entries = storyFiles(storiesRoot).map((file) => {
		const relativePath = relative(storiesRoot, file);
		const source = readFileSync(file, "utf8");
		const title = metaTitle(source, relativePath);
		return {
			relativePath,
			title,
			expected: expectedTitle(relativePath),
			names: storyNames(source, relativePath),
		};
	});

	it("matches the folder and title tree", () => {
		for (const entry of entries) {
			expect(entry.title, entry.relativePath).toBe(entry.expected);
		}
	});

	it("has no duplicate title and story-name pairs", () => {
		const seen = new Map<string, string>();
		const duplicates: string[] = [];
		for (const entry of entries) {
			for (const name of entry.names) {
				const key = `${entry.title}\u0000${name}`;
				const first = seen.get(key);
				if (first !== undefined) {
					duplicates.push(`${entry.title} / ${name}: ${first} and ${entry.relativePath}`);
				} else {
					seen.set(key, entry.relativePath);
				}
			}
		}
		expect(duplicates).toEqual([]);
	});
});
