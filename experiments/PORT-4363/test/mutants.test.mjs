/**
 * Negative controls. Each mutant breaks one line of the engine, and the other two suites must reject every one.
 * A mutant that survives means that the green runs of the suites do not say what they seem to say.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { flags } from '../native/build.mjs'
import { tempDir } from './project.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '../native/solgraph.c'), 'utf8')

/** @type {[string, string, string][]} */
// biome-ignore format: a table
const mutants = [
	['trusts a signature within the timestamp tick', '|| is_racy(g, f->sig);', ';'],
	['trusts size and mtime, not ctime', 'if (equal((u8 *)&now, (u8 *)&f->sig, sizeof now)) return;', 'if (now.size == f->sig.size && now.mtime == f->sig.mtime) return;'],
	['remembers probes across refreshes', 'if (f->gen != g->gen) f->gen', 'if (0) f->gen'],
	['reuses node_modules lookups', 'int cached = f->targets && f->lexical', 'int cached = !!f->targets'],
	['skips digests after a partial refresh', 'if (changed > sealed || !sealed)', 'if (changed == g->gen)'],
	['sees imports inside bodies', "if (c == '{') { depth++, i++; continue; }", "if (c == '{') { i++; continue; }"],
	['ends strings at an escaped quote', "if (s[i] == '\\\\') i += i + 2 < n", "if (0) i += i + 2 < n"],
	['lets a remapping climb out', 'else if (!floor--) return BAD_ESCAPE;', 'else floor--;'],
	['ignores symlinks out of a target', 'return escapes(g, str(&base), str(out)) ? BAD_ESCAPE : BAD_NONE;', 'return BAD_NONE;'],
	['accepts a dangling link', '|| SYS(readlink, at.b, link, 1) >= 0) return 1;', ') return 1;'],
	['takes the last of two equal prefixes', 'g->remaps[at - 1].prefix.n < m.prefix.n', 'g->remaps[at - 1].prefix.n <= m.prefix.n'],
	['hashes targets without their digest', 'if (external) ok = t->complete, put(g, t->digest, 32);', 'if (external) ok = t->complete;'],
	['gives cycle members one digest', 'else if (n == 1) memcpy(f->digest, whole, 32);', 'else if (n >= 1) memcpy(f->digest, whole, 32);'],
	['calls a broken closure complete', 'if (f->targets[k] & FAILED) { ok = 0; break; }', 'if (f->targets[k] & FAILED) continue;'],
]

test('every seeded fault is caught by the other suites', {
	skip: process.arch !== 'x64' || process.platform !== 'linux',
}, () => {
	const dir = tempDir('solgraph-mutants-')
	const survivors = []
	for (const [name, from, to] of mutants) {
		assert.equal(source.split(from).length, 2, `mutant "${name}" must match exactly one place`)
		const file = path.join(dir, 'mutant.c')
		const addon = path.join(dir, `${mutants.findIndex((m) => m[0] === name)}.node`)
		writeFileSync(
			file,
			source.replace(from, () => to),
		)
		const args = [...flags.filter((flag) => flag !== '-Werror'), '-w', '-o', addon, file]
		const compiled = spawnSync(process.env['CC'] ?? 'cc', args, { encoding: 'utf8' })
		assert.equal(compiled.status, 0, compiled.stderr)
		const env = { ...process.env, SOLGRAPH_ADDON: addon, FUZZ_RUNS: '60' }
		delete (/** @type {any} */ (env).NODE_TEST_CONTEXT)
		const run = spawnSync(
			process.execPath,
			['--test', path.join(here, 'fuzz.test.mjs'), path.join(here, 'graph.test.mjs')],
			{ encoding: 'utf8', env },
		)
		if (run.status === 0) survivors.push(name)
	}
	assert.deepEqual(survivors, [])
})
