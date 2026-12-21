// Split a mutation package between parallel sweeps.
//
// Gremlins runs a whole `go test` per mutant, so a package sweep is CPU-bound and one runner
// pays the sum of every mutant. `--exclude-files` is the filter it has, so a shard is a group of
// files: every non-test Go file directly in the package lands in exactly one shard, and the
// shard excludes the rest. The token count is a cheap proxy for how many mutants a file has; it
// decides both the number of shards and their balance, and never changes what is mutated. The
// assignment depends only on the tree, so the matrix plan and each `make mutations` shard agree
// without shared state.
//
// Usage:
//   bun scripts/mutation-shards.mjs plan <package>...
//   bun scripts/mutation-shards.mjs exclude <package> <shard> <shards>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIN_SHARDS = 4;
const MAX_SHARDS = 6;
// Control measures 3,099 tokens and six shards keep every file group near the four-shard cost;
// the sandbox's 1,390 stays at four. A file is the smallest unit a shard can exclude, so no
// count can split workspaces.go itself.
const SHARD_WEIGHT = 500;

function packagePath(pkg) {
	return pkg.replace(/^\.\//, "");
}

function sourceFiles(pkg) {
	const dir = join("gateway", packagePath(pkg));
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".go") && !entry.name.endsWith("_test.go"))
		.map((entry) => entry.name)
		.sort();
}

function weight(pkg, file) {
	const text = readFileSync(join("gateway", packagePath(pkg), file), "utf8").replace(/\/\/.*$/gm, "");
	const tokens = text.match(
		/==|!=|<=|>=|&&|\|\||!|\bif\b|\bfor\b|\bcase\b|\bswitch\b|\breturn\b|\+\+|--|[+\-*/%<>]/g,
	);
	return tokens?.length ?? 1;
}

function shardCount(pkg, files) {
	const total = files.reduce((sum, name) => sum + weight(pkg, name), 0);
	const wanted = Math.max(MIN_SHARDS, Math.ceil(total / SHARD_WEIGHT));
	return Math.max(1, Math.min(MAX_SHARDS, files.length, wanted));
}

/** Greedy assignment: largest file first to the lightest bucket. */
function assignment(pkg, shards) {
	const buckets = Array.from({ length: shards }, () => ({ weight: 0, files: [] }));
	const files = sourceFiles(pkg)
		.map((name) => ({ name, weight: weight(pkg, name) }))
		.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
	for (const file of files) {
		let lightest = 0;
		for (let index = 1; index < buckets.length; index++) {
			if (buckets[index].weight < buckets[lightest].weight) lightest = index;
		}
		buckets[lightest].files.push(file.name);
		buckets[lightest].weight += file.weight;
	}
	return buckets;
}

function escapeRegex(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const [command, ...args] = process.argv.slice(2);

if (command === "plan") {
	const jobs = [];
	for (const pkg of args) {
		const files = sourceFiles(pkg);
		const shards = shardCount(pkg, files);
		const id = packagePath(pkg).replaceAll("/", "-");
		for (let shard = 0; shard < shards; shard++) {
			jobs.push({ id: `${id}-${shard}`, package: pkg, shard, shards });
		}
	}
	process.stdout.write(`${JSON.stringify(jobs)}\n`);
} else if (command === "exclude") {
	const [pkg, rawShard, rawShards] = args;
	const shard = Number(rawShard);
	const shards = Number(rawShards);
	if (pkg === undefined || !Number.isInteger(shard) || !Number.isInteger(shards) || shards < 1 || shard < 0 || shard >= shards) {
		console.error("usage: mutation-shards.mjs exclude <package> <shard> <shards>");
		process.exit(2);
	}
	const included = new Set(assignment(pkg, shards)[shard]?.files ?? []);
	const excluded = sourceFiles(pkg).filter((name) => !included.has(name));
	if (excluded.length > 0) {
		process.stdout.write(`^(${excluded.map(escapeRegex).join("|")})$`);
	}
} else {
	console.error("usage: mutation-shards.mjs plan <package>... | exclude <package> <shard> <shards>");
	process.exit(2);
}
