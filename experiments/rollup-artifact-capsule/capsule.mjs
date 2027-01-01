import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const prefix = '\0tevm-capsule:';
const segment = /^[A-Za-z0-9_.-]+$/u;
const namePattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const codePattern = /^0x(?:[0-9A-Fa-f]{2})+$/u;
const fields = new Set(['humanReadableAbi', 'bytecode', 'deployedBytecode']);
const validKey = (key) =>
	typeof key === 'string' &&
	key.endsWith('.sol') &&
	key.split('/').every((part) => segment.test(part) && part !== '.' && part !== '..');

function openCapsule(text, pin) {
	const { schema, revision, compiler, entries } = JSON.parse(text);
	if (!pin?.revision || !pin.compiler || schema !== 1 || revision !== pin.revision || compiler !== pin.compiler) {
		throw new Error('Capsule revision or compiler mismatch');
	}
	if (!Array.isArray(entries)) throw new Error('Invalid capsule entries');

	const modules = new Map();
	for (const [key, exports] of entries) {
		if (!validKey(key) || modules.has(key) || !Array.isArray(exports) || exports.length === 0) {
			throw new Error('Invalid or duplicate capsule module');
		}
		const names = new Set();
		for (const [name, artifact] of exports) {
			if (typeof name !== 'string' || !namePattern.test(name) || name === 'default' || names.has(name)) {
				throw new Error('Invalid or duplicate contract export');
			}
			names.add(name);
			if (
				!artifact ||
				Object.keys(artifact).some((key) => !fields.has(key)) ||
				!Array.isArray(artifact.humanReadableAbi) ||
				!artifact.humanReadableAbi.every((item) => typeof item === 'string')
			) {
				throw new Error('Invalid capsule ABI');
			}
			for (const field of ['bytecode', 'deployedBytecode']) {
				if (Object.hasOwn(artifact, field) && (typeof artifact[field] !== 'string' || !codePattern.test(artifact[field]))) {
					throw new Error('Invalid capsule bytecode');
				}
			}
		}
		modules.set(key, exports);
	}
	return modules;
}

export function seal(pin, entries) {
	const sorted = [...entries].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
	const text = JSON.stringify({ schema: 1, revision: pin.revision, compiler: pin.compiler, entries: sorted });
	openCapsule(text, pin);
	return text;
}

// Also used by the pre-generated-sidecar comparison, so both emit the same ESM.
export function moduleSource(exports) {
	const lines = ["import { createContract } from '@tevm/contract';"];
	for (const [index, [name, artifact]] of exports.entries()) {
		lines.push('const c' + index + ' = createContract(' + JSON.stringify({ name, ...artifact }) + ');');
		lines.push('export { c' + index + ' as ' + name + ' };');
	}
	return lines.join('\n');
}

// First-build Rollup hook shape. Call once per build; there is no live compiler fallback.
export function artifactCapsule({ root, file, pin, read = readFileSync }) {
	root = resolve(root);
	let snapshot;

	function entries() {
		if (!snapshot) throw new Error('No capsule loaded for this build');
		return snapshot;
	}

	return {
		name: 'tevm-experiment-artifact-capsule',
		buildStart() {
			snapshot = undefined;
			snapshot = openCapsule(read(file, 'utf8'), pin);
		},
		resolveId(specifier, importer) {
			if (
				!importer ||
				!isAbsolute(importer) ||
				!specifier.endsWith('.sol') ||
				(!specifier.startsWith('./') && !specifier.startsWith('../'))
			) {
				return null;
			}
			const key = relative(root, resolve(dirname(importer), specifier)).split(sep).join('/');
			if (!validKey(key) || !entries().has(key)) throw new Error('No artifact for ' + specifier);
			return prefix + key;
		},
		load(id) {
			if (!id.startsWith(prefix)) return null;
			const exports = entries().get(id.slice(prefix.length));
			if (!exports) throw new Error('No artifact for virtual module');
			return moduleSource(exports);
		},
	};
}
