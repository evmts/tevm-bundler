import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inspectMacho } from '../bench/inspectMacho.mjs'

const words = (...values) => {
	const buffer = Buffer.alloc(values.length * 4)
	for (const [i, value] of values.entries()) buffer.writeUInt32LE(value, i * 4)
	return buffer
}

/** A header with a minimum version, a symbol table, and optionally a signature. No code. */
const addon = ({ cpu, minimum, symbol, signed }) => {
	const strings = Buffer.from(`\0${symbol}\0`)
	const commands = [
		words(0x32, 24, 1, (minimum[0] << 16) | (minimum[1] << 8), 0, 0),
		...(signed ? [words(0x1d, 16, 0, 0)] : []),
	]
	const size = commands.reduce((total, { length }) => total + length, 0) + 24
	return Buffer.concat([
		words(0xfeedfacf, cpu, 3, 6, commands.length + 1, size, 0, 0),
		...commands,
		words(0x2, 24, 0, 0, 32 + size, strings.length),
		strings,
	])
}

test('reports each architecture, minimum macOS, signature and entry point', () => {
	const x64 = addon({ cpu: 0x01000007, minimum: [13, 5], symbol: '_napi_register_module_v1', signed: false })
	const arm64 = addon({ cpu: 0x0100000c, minimum: [11, 0], symbol: '_other', signed: true })
	const intel = { arch: 'x64', loadable: true, minimumMacOS: '13.5', signed: false, napiEntryPoint: true }
	const apple = { arch: 'arm64', loadable: true, minimumMacOS: '11.0', signed: true, napiEntryPoint: false }
	assert.deepEqual(inspectMacho(x64), [intel])

	// The universal header is big-endian.
	const slices = [0x01000007, 3, 48, x64.length, 0, 0x0100000c, 0, 48 + x64.length, arm64.length, 0]
	const header = words(0xcafebabe, 2, ...slices).swap32()
	assert.deepEqual(inspectMacho(Buffer.concat([header, x64, arm64])), [intel, apple])
})

test('rejects files that are not 64-bit Mach-O', () => {
	assert.throws(() => inspectMacho(readFileSync(new URL('../package.json', import.meta.url))), /Not a 64-bit Mach-O/)
	assert.throws(() => inspectMacho(Buffer.alloc(0)), /Not a 64-bit Mach-O/)
})
