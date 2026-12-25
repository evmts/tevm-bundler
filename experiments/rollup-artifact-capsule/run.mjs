import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { artifactCapsule, moduleSource, seal } from './capsule.mjs';

const modes = ['live-fixture', 'sidecar', 'capsule'];
const pin = { revision: 'catalog-1', compiler: 'fixture-1' };
const self = fileURLToPath(import.meta.url);
const shim = 'data:text/javascript,' + encodeURIComponent('export const createContract = Object.freeze;');

function fixture(total) {
	return Array.from({ length: total }, (_, i) => {
		const script = i % 7 === 0;
		const abi = { humanReadableAbi: ['function probe' + i + '() view returns (uint256)'] };
		const evm = script ? { bytecode: '0x60006000f3', deployedBytecode: '0x00' } : {};
		const exports = [['Probe', { ...abi, ...evm }]];
		if (i % 9 === 0) exports.push(['Limit', { humanReadableAbi: ['function limit() view returns (uint256)'] }]);
		return ['contracts/group' + (i % 4) + '/Probe' + i + (script ? '.s.sol' : '.sol'), exports];
	});
}

const pick = (rows, count) => Array.from({ length: count }, (_, i) => rows[Math.floor((i * rows.length) / count)]);
const rawSource = 'pragma solidity >=0.8.0;\ncontract Probe {}\n';
const mainPath = 'app/main.mjs';
const capsulePath = 'artifacts.json';

function write(file, text) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function inventory(root) {
	const paths = readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));
	return { files: paths.length, bytes: paths.reduce((sum, path) => sum + statSync(path).size, 0) };
}

function stage(home, label, total, count) {
	const entries = fixture(total);
	const imports = [];
	const values = [];
	for (const [i, [key, exports]] of pick(entries, count).entries()) {
		const bindings = exports.map(([name], j) => [name, 'entry' + i + '_' + j]);
		imports.push('import { ' + bindings.map((pair) => pair.join(' as ')).join(', ') + ' } from "../' + key + '";');
		values.push('[' + bindings.map(([, binding]) => binding).join(', ') + ']');
	}
	const text = imports.join('\n') + '\nexport default [' + values.join(', ') + '];\n';

	const roots = {};
	for (const mode of modes) {
		const root = join(home, label, mode);
		roots[mode] = root;
		write(join(root, mainPath), text);
		if (mode === 'capsule') write(join(root, capsulePath), seal(pin, entries));
		for (const [key, exports] of entries) {
			if (mode === 'sidecar') write(join(root, key + '.mjs'), moduleSource(exports));
			if (mode === 'live-fixture') write(join(root, key), rawSource);
		}
	}
	return { roots, total, count };
}

async function child(mode, root, total, count) {
	const rows = fixture(total);
	const oracle = new Map(rows);
	let reads = 0;
	let bytes = 0;
	function read(file) {
		const text = readFileSync(file, 'utf8');
		reads++;
		bytes += Buffer.byteLength(text);
		return text;
	}
	const plugin = mode === 'capsule' ? artifactCapsule({ root, file: join(root, capsulePath), pin, read }) : undefined;
	const start = performance.now();
	plugin?.buildStart();
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			if (specifier === '@tevm/contract') return { url: shim, shortCircuit: true };
			if (specifier.endsWith('.sol') && context.parentURL?.startsWith('file:')) {
				const importer = fileURLToPath(context.parentURL);
				if (mode === 'stock') return next(specifier, context);
				if (plugin) {
					const id = plugin.resolveId(specifier, importer);
					return { url: 'capsule:' + encodeURIComponent(id), shortCircuit: true };
				}
				const path = resolve(dirname(importer), specifier);
				return { url: pathToFileURL(mode === 'sidecar' ? path + '.mjs' : path).href, shortCircuit: true };
			}
			return next(specifier, context);
		},
		load(url, context, next) {
			let source;
			if (url.startsWith('capsule:') && plugin) {
				source = plugin.load(decodeURIComponent(url.slice('capsule:'.length)));
			} else if (mode === 'sidecar' && url.endsWith('.sol.mjs')) {
				source = read(fileURLToPath(url));
			} else if (mode === 'live-fixture' && url.endsWith('.sol')) {
				const path = fileURLToPath(url);
				assert.equal(read(path), rawSource);
				source = moduleSource(oracle.get(relative(root, path).split(sep).join('/')));
			} else {
				return next(url, context);
			}
			return { format: 'module', source, shortCircuit: true };
		},
	});
	try {
		const { default: result } = await import(pathToFileURL(join(root, mainPath)).href);
		const ms = performance.now() - start;
		const expected = pick(rows, count).map(([, exports]) => exports.map(([name, artifact]) => ({ name, ...artifact })));
		assert.deepEqual(result, expected);
		return { ms, payloadReads: reads, payloadBytes: bytes, imports: result.length, first: result[0][0] };
	} finally {
		hooks.deregister();
	}
}

function invoke(mode, root, total, count) {
	return JSON.parse(execFileSync(process.execPath, [self, 'child', mode, root, total, count], { encoding: 'utf8' }));
}

function negative(mode, root, error) {
	const reply = spawnSync(process.execPath, [self, 'child', mode, root, '8', '2'], { encoding: 'utf8' });
	assert.equal(reply.status, 1);
	assert.match(reply.stderr, error);
}

function demo(home) {
	const { roots, total, count } = stage(home, 'demo', 8, 2);
	const { first, imports } = invoke('capsule', roots.capsule, total, count);
	console.log(JSON.stringify({ originalImport: '../contracts/group0/Probe0.s.sol', imports, first }));
}

function tests(home) {
	const { roots, total, count } = stage(home, 'tests', 8, 2);
	for (const mode of modes) assert.equal(invoke(mode, roots[mode], total, count).imports, count);
	console.log('PASS three ESM paths: same named exports, ABI and optional creation/runtime bytecode');

	const detached = join(home, 'detached-rollup-consumer');
	write(join(detached, mainPath), readFileSync(join(roots.capsule, mainPath)));
	write(join(detached, capsulePath), readFileSync(join(roots.capsule, capsulePath)));
	assert.deepEqual(inventory(detached), inventory(roots.capsule));
	assert.equal(inventory(detached).files, 2);
	assert.equal(invoke('capsule', detached, total, count).imports, count);
	negative('live-fixture', detached, /ENOENT/u);
	negative('stock', roots['live-fixture'], /ERR_UNKNOWN_FILE_EXTENSION/u);
	console.log('PASS relocated two-file consumer; no source or compiler; live fixture and stock Node fail without loader inputs');

	const rows = fixture(total);
	const file = join(detached, capsulePath);
	const importer = join(detached, mainPath);
	const plugin = artifactCapsule({ root: detached, file, pin });
	assert.equal(seal(pin, rows), seal(pin, [...rows].reverse()));
	assert.throws(() => seal(pin, [rows[0], rows[0]]), /duplicate/u);
	const bad = [['contracts/Bad.s.sol', [['Bad', { humanReadableAbi: [], bytecode: '0x0' }]]]];
	assert.throws(() => seal(pin, bad), /bytecode/u);
	plugin.buildStart();
	const key = '../' + rows[0][0];
	const id = plugin.resolveId(key, importer);
	assert.equal(plugin.resolveId('./normal.js', importer), null);
	assert.throws(() => plugin.resolveId('../contracts/Missing.sol', importer), /No artifact/u);
	const initial = plugin.load(id);
	write(file, seal({ ...pin, revision: 'catalog-2' }, rows.slice(1)));
	assert.equal(plugin.load(id), initial);
	assert.throws(() => plugin.buildStart(), /mismatch/u);
	assert.throws(() => plugin.load(id), /No capsule/u);
	write(file, seal({ ...pin, compiler: 'fixture-2' }, rows));
	assert.throws(() => plugin.buildStart(), /compiler mismatch/u);
	write(file, seal(pin, rows.slice(1)));
	plugin.buildStart();
	assert.throws(() => plugin.resolveId(key, importer), /No artifact/u);
	console.log('PASS stable serialization, duplicate/malformed rejection, pinned snapshot, pin and missing-entry rejection');
}

function bench(home) {
	const cases = [['routine', 96, 64], ['wide', 512, 512], ['sparse', 512, 4]];
	console.log('Node ' + process.version + ' ' + process.platform + '/' + process.arch + '; 20 trials + 2 priming per cell, fresh processes');
	for (const [label, total, count] of cases) {
		const { roots } = stage(home, label, total, count);
		const samples = new Map(modes.map((mode) => [mode, []]));
		for (let round = 0; round < 22; round++) {
			for (let i = 0; i < modes.length; i++) {
				const mode = modes[(round + i) % modes.length];
				const result = invoke(mode, roots[mode], total, count);
				if (round >= 2) samples.get(mode).push(result);
			}
		}
		for (const [mode, results] of samples) {
			const times = results.map(({ ms }) => ms).sort((a, b) => a - b);
			const { payloadReads, payloadBytes } = results[0];
			assert(results.every((result) => result.payloadReads === payloadReads && result.payloadBytes === payloadBytes));
			console.log(JSON.stringify({
				label, total, imports: count, mode,
				medianMs: ((times[9] + times[10]) / 2).toFixed(2), p95Ms: times[18].toFixed(2),
				payloadReads, payloadBytes, tree: inventory(roots[mode]),
			}));
		}
	}
}

const [command, ...args] = process.argv.slice(2);
if (command === 'child') {
	const [mode, root, total, count] = args;
	console.log(JSON.stringify(await child(mode, root, Number(total), Number(count))));
} else if (command === 'test' || command === 'demo' || command === 'bench') {
	const home = mkdtempSync(join(tmpdir(), 'tevm-capsule-'));
	({ test: tests, demo, bench })[command](home);
} else {
	throw new Error('Use: node run.mjs test | demo | bench');
}
