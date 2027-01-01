import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { inspect, problems } from '../tools/macho.mjs'
import support from './support.cjs'

const dir = support.project({
	'addon.c': 'int napi_register_module_v1(void) { return 0; }\n',
	'other.c': 'int other(void) { return 0; }\n',
})

/** Links a small library for arm64 macOS with Apple's linker, or with lld on other systems. */
function link(source, ...flags) {
	const out = path.join(dir, `${source}-${flags.length}.node`)
	const cross = process.platform === 'darwin' ? [] : ['-fuse-ld=lld', '-nostdlib']
	const target = flags.some((flag) => flag.startsWith('--target')) ? [] : ['--target=arm64-apple-macos11.0']
	execFileSync('clang', [...target, ...cross, '-dynamiclib', ...flags, '-o', out, path.join(dir, source)], {
		stdio: 'pipe',
	})
	return fs.readFileSync(out)
}

let addon
let skip = false
try {
	addon = link('addon.c')
} catch {
	skip = 'needs clang that can link for arm64 macOS'
}

test('a loadable file has no problems', { skip }, () => {
	const info = inspect(addon)
	assert.deepEqual(problems(info), [])
	assert.equal(info.minMacOS, '11.0')
	assert.equal(info.signature.kind, 'ad-hoc')
	assert.ok(info.signature.pages > 0)
})

test('each defect is named', { skip }, () => {
	const changed = Buffer.from(addon)
	changed[changed.length >> 2] ^= 1
	assert.match(problems(inspect(changed)).join(), /1 pages differ/)

	const x64 = Buffer.from(addon)
	x64.writeUInt32LE(0x01000007, 4)
	assert.match(problems(inspect(x64)).join(), /no arm64/)
	assert.match(problems(inspect(Buffer.from('\x7fELF'.padEnd(64)))).join(), /no arm64/)
	assert.match(problems(inspect(Buffer.alloc(0))).join(), /no arm64/)

	assert.match(problems(inspect(link('other.c'))).join(), /does not define napi/)
	assert.match(problems(inspect(link('addon.c', '-Wl,-no_adhoc_codesign'))).join(), /no code signature/)
	assert.match(problems(inspect(link('addon.c', '--target=arm64-apple-macos15.0', '-O1'))).join(), /needs macOS 15\.0/)
})
