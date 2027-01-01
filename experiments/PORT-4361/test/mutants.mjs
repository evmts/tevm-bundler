#!/usr/bin/env node
// Negative control: breaks the core in one place at a time and requires the tests to notice.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const packages = fileURLToPath(new URL('../../../packages', import.meta.url))
const hasFineTimestamps = () => {
	const file = path.join(mkdtempSync(path.join(tmpdir(), 'solgraph-clock-')), 'probe')
	const stamps = Array.from({ length: 200 }, () => {
		writeFileSync(file, 'x')
		return statSync(file, { bigint: true }).ctimeNs
	})
	const steps = stamps.slice(1).map((stamp, i) => Number(stamp - stamps[i]))
	// A tick lasts at least 1 ms, so shorter steps cannot come from the coarse clock.
	return Math.min(...steps) > 0 && Math.min(...steps) < 900_000
}
const mutants = {
	'(control: unchanged source)': ['OK = 0,', 'OK = 0,', true],
	// Harmless where every change gets its own timestamp (Linux 6.13 and later). There it must survive;
	// vm/boot.mjs --mutant shows that it is caught on an older kernel.
	'trust files changed moments ago': ['>= (i64)s->settle_ms * 1000000;', '>= -1000000000;', hasFineTimestamps()],
	'ignore ctime': ['&& a->ctime_s == b->ctime_s && a->ctime_ns == b->ctime_ns', ''],
	'do not check package imports again': ['if (!moved) return', 'if (1) return'],
	'keep an unsaved buffer': ['m->overlay == s->generation', 'm->overlay != 0'],
	'treat comments as code': ["if (t[i + 1] != '*') return i;", 'return i;'],
	'accept escapes in literals': ["if (t[k] == '\\\\' || t[k] == 0) return BAIL_LITERAL;", ';'],
	'accept any pragma': ['has_pragma(t, n) ? OK : BAIL_PRAGMA', 'OK'],
	'allow remapping escapes': ['return directory ? BAIL_REMAP : OK;', 'return OK;'],
	'skip malformed text check': ['if (!*ascii && !is_clean_utf8(t, n, from_js)) return BAIL_TEXT;', ''],
	'first remapping step ignores order': [
		's->remap_count; i++) {\n\t\tRemap *m = &s->remaps[i];\n\t\tif (!starts',
		's->remap_count; i++) {\n\t\tRemap *m = &s->remaps[s->remap_count - 1 - i];\n\t\tif (!starts',
	],
	'treat import prefixes as imports': ['if (i - start != 6 ||', 'if (i - start < 6 ||'],
	'step too far when searching for imports': ['default: skip = 6;', 'default: skip = 7;'],
	'walk children first to last': [
		'u32 target = module_at(s, index)->edges[i].target;',
		'u32 target = module_at(s, index)->edges[module_at(s, index)->edge_count - 1 - i].target;',
	],
}
const source = readFileSync(path.join(here, 'native/solgraph.c'), 'utf8')
let wrong = 0
for (const [name, [from, to, survives = false]] of Object.entries(mutants)) {
	if (source.split(from).length !== 2) throw new Error(`Mutant "${name}" must match exactly once`)
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'solgraph-mutant-')))
	const copy = path.join(root, 'experiments/PORT-4361')
	for (const file of ['index.js', 'graph.js', 'build.mjs', 'package.json', 'native', 'test']) {
		cpSync(path.join(here, file), path.join(copy, file), { recursive: true })
	}
	symlinkSync(realpathSync(path.join(here, 'node_modules')), path.join(copy, 'node_modules'))
	symlinkSync(realpathSync(packages), path.join(root, 'packages'))
	writeFileSync(
		path.join(copy, 'native/solgraph.c'),
		source.replace(from, () => to),
	)
	const build = path.join(copy, 'build.mjs')
	writeFileSync(build, readFileSync(build, 'utf8').replace(' -Werror', ' -w')) // a mutant may leave dead code
	execFileSync(process.execPath, ['build.mjs', process.arch], { cwd: copy, stdio: ['ignore', 'ignore', 'inherit'] })
	const run = spawnSync(process.execPath, ['--test', 'test/parity.test.mjs', 'test/live.test.mjs'], {
		cwd: copy,
		encoding: 'utf8',
	})
	const survived = run.status === 0
	const failed = [...run.stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map(([, title]) => title)
	if (survived !== survives) wrong++
	console.log(
		`${survived === survives ? 'ok ' : 'BAD'} ${name}: ${survived ? 'tests pass' : `caught by ${failed.length}: ${failed[0]}`}`,
	)
}
process.exitCode = wrong ? 1 : 0
