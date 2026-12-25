import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function adapter(index, runtime) {
	const routes = new Map(index);
	return {
		normalize: (name, normalize) => normalize(name),
		load(name, req, onload) {
			const shard = routes.get(name);
			if (shard === undefined) return onload.error(new Error('Unknown Solidity artifact: ' + name));
			const fail = (cause) => onload.error(new Error('Cannot load ' + name + ' from ' + shard, { cause }));
			req([shard], (records) => {
				let value;
				try {
					const record = records.get(name);
					if (!record) throw new Error('Artifact absent in release shard');
					const pairs = record.contracts.map(([key, config]) => [key, runtime.createContract(config)]);
					if (Object.hasOwn(record, 'artifacts')) pairs.push(['artifacts', record.artifacts]);
					value = Object.fromEntries(pairs);
				} catch (error) {
					return fail(error);
				}
				onload(value);
			}, fail);
		},
	};
}

const data = (value) => 'JSON.parse(' + JSON.stringify(JSON.stringify(value)) + ')';
export function build(rows, { release = 'r1', mode = 'pack', budget = 24 * 1024 } = {}) {
	if (!/^[a-zA-Z0-9_-]+$/.test(release)) throw new Error('Invalid release label');
	if (!['pack', 'single', 'eager'].includes(mode)) throw new Error('Invalid mode');
	if (!Number.isSafeInteger(budget) || budget < 1) throw new Error('Invalid shard budget');
	const groups = new Map();
	const seen = new Set();
	for (const { id, group, ...record } of rows) {
		if (typeof id !== 'string' || !id.endsWith('.sol') || seen.has(id)) throw new Error('Invalid or duplicate ID: ' + id);
		const keys = record.contracts.map(([key]) => key);
		if (!keys.length || new Set(keys).size !== keys.length ||
			(Object.hasOwn(record, 'artifacts') && keys.includes('artifacts'))) throw new Error('Invalid exports: ' + id);
		seen.add(id);
		const key = mode === 'pack' ? group : mode === 'single' ? id : '';
		if (!groups.has(key)) groups.set(key, []);
		groups.get(key).push([id, record]);
	}
	const files = new Map();
	const index = [];
	let serial = 0;
	for (const items of groups.values()) {
		let batch = [];
		let size = 2;
		const flush = () => {
			if (!batch.length) return;
			const shard = 'tevm-capsules/' + release + '/' + serial++;
			files.set(shard, 'define([],function(){return new Map(' + data(batch) + ');});\n');
			for (const [id] of batch) index.push([id, shard]);
			batch = [];
			size = 2;
		};
		for (const item of items) {
			const bytes = Buffer.byteLength(JSON.stringify(item));
			if (mode === 'pack' && size + bytes + Number(batch.length > 0) > budget) flush();
			size += bytes + Number(batch.length > 0);
			batch.push(item);
		}
		flush();
	}
	files.set('tevm-sol', 'define(["@tevm/contract"],function(runtime){return (' +
		adapter.toString() + ')(' + data(index) + ',runtime);});\n');
	return files;
}

export function writeFiles(dir, files) {
	for (const [id, js] of files) {
		const path = join(dir, id + '.js');
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, js);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [input, output, release, mode] = process.argv.slice(2);
	if (!input || !output || !release) throw new Error('Usage: node build.mjs artifacts.json out-dir release [pack|single|eager]');
	writeFiles(output, build(JSON.parse(readFileSync(input, 'utf8')), { release, mode }));
}
