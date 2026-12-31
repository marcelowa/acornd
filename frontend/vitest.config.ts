import os from "node:os";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vitest defaults to one worker per core. Measured on an 8-core host with a fixed extra CPU
// burst running alongside each try: unbounded (8) workers and workers capped at 4 each failed
// with `TestTimeoutError ... 5000ms` in 1 of 3 tries (unbounded failed worse without the burst
// too, 2 of 2); capped at 1 or 2 also failed 1 of 3/7 tries; capped at 3 passed all 7 tries and
// cost no time over unbounded on an otherwise idle host (~11-16s either way). Cap at
// ceil(cores/3), floor 1, same style as TEST_PARALLEL (Makefile). Override with
// VITEST_MAX_WORKERS.
const maxWorkers = process.env.VITEST_MAX_WORKERS
	? Number(process.env.VITEST_MAX_WORKERS)
	: Math.max(1, Math.ceil(os.availableParallelism() / 3));

export default defineConfig({
	plugins: [react()],
	test: {
		// setup.ts clears the DOM after every test, so files can share one jsdom per worker
		// instead of paying its startup 44 times (about half the suite time).
		isolate: false,
		environment: "jsdom",
		globals: true,
		setupFiles: ["./src/tests/setup.ts"],
		include: ["src/tests/**/*.test.{ts,tsx}"],
		maxWorkers,
	},
});
