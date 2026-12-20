import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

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
	},
});
