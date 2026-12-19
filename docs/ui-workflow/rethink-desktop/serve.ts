const root = import.meta.dir;
Bun.serve({
	port: 7780,
	hostname: '0.0.0.0',
	async fetch(req) {
		const p = decodeURIComponent(new URL(req.url).pathname);
		const f = Bun.file(root + (p === '/' ? '/index.html' : p));
		if (!(await f.exists())) return new Response('not found: ' + p, { status: 404 });
		return new Response(f, {
			headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-cache' },
		});
	},
});
console.log('serving', root, 'on 7780');
