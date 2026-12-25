// FREEBSD_ADDON=<freebsd .node> ORIGINAL_ADDON=<linux .node> node --test test/native-abi.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { problems, readAbi } from '../native-abi.mjs'

const { FREEBSD_ADDON, ORIGINAL_ADDON } = process.env
const skip = !FREEBSD_ADDON && 'set FREEBSD_ADDON to a tevm_resolutions_rs.freebsd-x64.node file'
const load = () => readFileSync(FREEBSD_ADDON)

/** Replaces an equal-length name in the ELF string table. */
const patched = (from, to) => {
	const bytes = load()
	const at = bytes.indexOf(`\0${from}\0`, 0, 'latin1')
	assert.ok(at >= 0 && from.length === to.length)
	bytes.write(to, at + 1, 'latin1')
	return problems(readAbi(bytes))
}

test('the cross-built addon needs nothing newer than FreeBSD 14', { skip }, () => {
	assert.deepEqual(problems(readAbi(load())), [])
})

test('a symbol from FreeBSD 15 raises the oldest release', { skip }, () => {
	assert.deepEqual(patched('FBSD_1.6', 'FBSD_1.8'), ['FBSD_1.8 is not in FreeBSD 14'])
})

test('an unstable library or a missing entry point is reported', { skip }, () => {
	assert.deepEqual(patched('libthr.so.3', 'libsys.so.7'), ['libsys.so.7 is not a stable base library'])
	assert.deepEqual(patched('napi_register_module_v1', 'napi_register_module_v0'), ['no Node-API entry point'])
})

test('an addon for Linux is not a FreeBSD addon', { skip: !ORIGINAL_ADDON && 'set ORIGINAL_ADDON' }, () => {
	assert.ok(problems(readAbi(readFileSync(ORIGINAL_ADDON))).some((problem) => problem.startsWith('GLIBC_')))
})

test('a file that is not ELF is refused', () => {
	assert.throws(() => readAbi(Buffer.from('{"main":"tevm_resolutions_rs.freebsd-x64.node"}'.padEnd(80))), /not a/)
})
