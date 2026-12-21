import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "./tests/journeys",
	fullyParallel: false,
	// Four workers cut the 190-test run from 1.3 minutes at two to 53 seconds on a 4-CPU
	// runner; the onboarding prompt's scripted answer now leaves time to click before it lands.
	workers: 4,
	reporter: [["list"]],
	use: {
		baseURL: "http://127.0.0.1:4174",
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: 2,
		reducedMotion: "reduce",
		locale: "en-US",
		timezoneId: "UTC",
	},
	projects: [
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
		command: "npm run preview:journeys",
		url: "http://127.0.0.1:4174",
		reuseExistingServer: false,
		timeout: 60_000,
	},
});
