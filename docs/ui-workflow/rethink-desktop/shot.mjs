// Screenshots the mocks from the static server. Start it first: `bun serve.ts`.
import { chromium } from 'playwright';

const base = process.env.MOCK_BASE ?? 'http://127.0.0.1:7780/mock/';
const out = new URL('./shots/', import.meta.url).pathname;
const names = process.argv.slice(2);
if (names.length === 0) names.push('a-inspector', 'b-blocks', 'c-runs');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
page.on('pageerror', (e) => console.error('page error:', e.message));
for (const name of names) {
	await page.goto(base + name + '.html', { waitUntil: 'load' });
	// fonts.js registers the faces itself; wait for it rather than for document.fonts.
	await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 8000 });
	const clip = await page.evaluate(() => {
		const el = document.querySelector('[data-crop]');
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) };
	});
	await page.screenshot(clip ? { path: out + name + '.png', clip } : { path: out + name + '.png' });
	console.log('shot', name);
}
await browser.close();
