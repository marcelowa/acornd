// The coverage floors are enforced only if `make test-suite COVER=1`, which is what CI runs, fails
// when the report does. It ran the report and then exited with the tests' status alone, so five
// packages sat below their floors under a green run.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// The recipe's own logic with its two tools stood in for: `go` is the suite, and the recursive
// make is the coverage report.
function testSuite(suite: number, report: number): number | null {
	const dir = mkdtempSync(join(tmpdir(), "coverage-gate-"));
	const stub = (name: string, body: string) => {
		const path = join(dir, name);
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};
	stub("go", `[ "$1" = test ] && exit ${suite}; exit 0`);
	const make = stub("report", `[ "$1" = coverage-report ] && exit ${report}; exit 0`);
	try {
		const run = Bun.spawnSync(
			["make", "test-suite", "COVER=1", `MAKE=${make}`, `COVER_DIR=${dir}/cover`],
			{
				cwd: root,
				// MAKEFLAGS would carry the outer make's variables into this one.
				env: { ...process.env, PATH: `${dir}:${process.env["PATH"] ?? ""}`, MAKEFLAGS: "" },
			},
		);
		return run.exitCode;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("an instrumented run fails when the tests or the coverage floors do", () => {
	expect(testSuite(0, 0)).toBe(0);
	expect(testSuite(0, 1)).not.toBe(0);
	expect(testSuite(1, 0)).not.toBe(0);
});
