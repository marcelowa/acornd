import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

beforeEach(() => {
	window.localStorage.clear();
});

afterEach(() => {
	// vitest.config.ts shares one jsdom per worker; unmount each test's rendered DOM and
	// remove any injected bridge so a file's module cache cannot leak into the next.
	cleanup();
	Reflect.deleteProperty(window, "__ACORND_TEST_BRIDGE__");
});

afterAll(() => {
	// isolate: false keeps modules cached across files in one worker. Clear those caches at
	// the file boundary: bridge.ts caches the selected bridge, and tests choose different ones.
	vi.resetModules();
});
