import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	testIgnore: ["journeys/**"],
	fullyParallel: false,
	workers: 1,
	reporter: [["list"]],
	expect: {
		toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" },
	},
	use: {
		baseURL: "http://127.0.0.1:4173",
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: 2,
		reducedMotion: "reduce",
		locale: "en-US",
		timezoneId: "UTC",
	},
	projects: [
		{
			name: "webkit",
			use: {
				...devices["Desktop Safari"],
				viewport: { width: 1440, height: 900 },
				deviceScaleFactor: 2,
			},
		},
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 1440, height: 900 },
				deviceScaleFactor: 2,
			},
		},
	],
	webServer: {
		command: "npm run preview",
		url: "http://127.0.0.1:4173",
		reuseExistingServer: true,
		timeout: 60_000,
	},
});
