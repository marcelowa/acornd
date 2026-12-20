// Judge a package's mutation floors over all its shard results.
//
// The gate is the same one `make mutations` applies to a full sweep: the aggregate efficacy and
// the aggregate killed count must meet the package's line in `.mutationfloors`. Summing the
// per-shard JSON totals is the same numerator and denominator a single sweep would have, so
// splitting a package across runners does not change the bar or hide a survivor in another shard.
//
// Usage: bun scripts/mutation-verdict.mjs --jobs '<plan json>' --dir <downloaded shards>
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function option(name) {
	const index = process.argv.indexOf(name);
	if (index === -1 || process.argv[index + 1] === undefined) {
		console.error(`mutation-verdict: missing ${name}`);
		process.exit(2);
	}
	return process.argv[index + 1];
}

function floors() {
	const rows = new Map();
	for (const raw of readFileSync(".mutationfloors", "utf8").split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const [head] = line.split("--");
		const [name, efficacy, killed] = (head ?? "").trim().split(/\s+/);
		if (name === undefined || efficacy === undefined || killed === undefined) {
			console.error(`mutation-verdict: cannot parse floor line: ${line}`);
			process.exit(2);
		}
		rows.set(name, { efficacy: Number(efficacy), killed: Number(killed) });
	}
	return rows;
}

const jobs = JSON.parse(option("--jobs"));
const dir = option("--dir");
if (!Array.isArray(jobs)) {
	console.error("mutation-verdict: --jobs is not a JSON array");
	process.exit(2);
}

const floorTable = floors();
const packages = new Map();
const missing = [];

for (const job of jobs) {
	const name = String(job.package).replace(/^\.\//, "");
	let packageRow = packages.get(name);
	if (packageRow === undefined) {
		packageRow = { killed: 0, lived: 0, notCovered: 0, shards: 0, livedMutants: [] };
		packages.set(name, packageRow);
	}
	const path = join(dir, `mutation-${job.id}.json`);
	if (!existsSync(path)) {
		missing.push(`${name} shard ${job.shard}/${job.shards}: no result file ${path}`);
		continue;
	}
	let result;
	try {
		result = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		missing.push(`${name} shard ${job.shard}/${job.shards}: invalid JSON (${error.message})`);
		continue;
	}
	if (!Number.isFinite(result.mutants_killed) || !Number.isFinite(result.mutants_lived)) {
		missing.push(`${name} shard ${job.shard}/${job.shards}: result has no killed/lived totals`);
		continue;
	}
	packageRow.killed += result.mutants_killed;
	packageRow.lived += result.mutants_lived;
	packageRow.notCovered += result.mutants_not_covered ?? 0;
	packageRow.shards += 1;
	for (const file of result.files ?? []) {
		for (const mutation of file.mutations ?? []) {
			if (mutation.status === "LIVED") {
				packageRow.livedMutants.push(`${file.file_name}:${mutation.line} ${mutation.type}`);
			}
		}
	}
}

const failures = [...missing];
if (jobs.length === 0) {
	console.error("mutation-verdict: the plan has no jobs");
	process.exit(1);
}

for (const [name, row] of packages) {
	const floor = floorTable.get(name);
	if (floor === undefined) {
		failures.push(`${name}: no row in .mutationfloors`);
		continue;
	}
	const total = row.killed + row.lived;
	const efficacy = total > 0 ? (row.killed / total) * 100 : 0;
	const efficacyOk = efficacy >= floor.efficacy;
	const killedOk = row.killed >= floor.killed;
	const status = efficacyOk && killedOk ? "ok" : "FAIL";
	console.log(
		`${name}: ${status} — ${row.shards} shards, killed ${row.killed} (floor ${floor.killed}), ` +
			`lived ${row.lived}, efficacy ${efficacy.toFixed(2)}% (floor ${floor.efficacy}%)`,
	);
	if (!efficacyOk) {
		failures.push(
			`${name}: efficacy ${efficacy.toFixed(2)}% is below the floor ${floor.efficacy}%` +
				(row.livedMutants.length > 0 ? `\n  ${row.livedMutants.slice(0, 40).join("\n  ")}` : ""),
		);
	}
	if (!killedOk) {
		failures.push(`${name}: ${row.killed} mutants killed, the floor is ${floor.killed} — an assertion was lost`);
	}
}

if (failures.length > 0) {
	for (const failure of failures) console.error(`mutations: ${failure}`);
	process.exit(1);
}
