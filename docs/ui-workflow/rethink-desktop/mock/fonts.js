// Chromium here cannot load @font-face over the network (font loader reports a
// network error), so the mocks register the files as FontFace objects instead.
const files = [
	['Inter', new URL('assets/inter.woff2', import.meta.url).href, '100 900'],
	['JBM', new URL('assets/jbm-400.woff2', import.meta.url).href, '400'],
	['JBM', new URL('assets/jbm-500.woff2', import.meta.url).href, '500'],
	['JBM', new URL('assets/jbm-700.woff2', import.meta.url).href, '700'],
	['Noto Hebrew', new URL('assets/noto-hebrew.woff2', import.meta.url).href, '400'],
];
await Promise.all(
	files.map(async ([family, url, weight]) => {
		const buf = await (await fetch(url)).arrayBuffer();
		const face = new FontFace(family, buf, { weight, style: 'normal' });
		await face.load();
		document.fonts.add(face);
	}),
);
document.documentElement.dataset.ready = '1';
