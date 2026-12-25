'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const tool = path.resolve(__dirname, '../tools/macho.mjs')
const CPU = { x64: 0x01000007, arm64: 0x0100000c }

// The smallest Mach-O image that declares a minimum macOS version and one library.
const image = (arch, [major, minor]) => {
	const library = Buffer.alloc(56)
	library.writeUInt32LE(0xc, 0)
	library.writeUInt32LE(library.length, 4)
	library.writeUInt32LE(24, 8)
	library.write('/usr/lib/libSystem.B.dylib', 24)
	const build = Buffer.alloc(24)
	build.writeUInt32LE(0x32, 0)
	build.writeUInt32LE(build.length, 4)
	build.writeUInt32LE((major << 16) | (minor << 8), 12)
	const header = Buffer.alloc(32)
	header.writeUInt32LE(0xfeedfacf, 0)
	header.writeUInt32LE(CPU[arch], 4)
	header.writeUInt32LE(2, 16)
	return Buffer.concat([header, library, build])
}

const universal = (...slices) => {
	const header = Buffer.alloc(8 + slices.length * 20)
	header.writeUInt32BE(0xcafebabe, 0)
	header.writeUInt32BE(slices.length, 4)
	let offset = header.length
	slices.forEach((slice, i) => {
		header.writeUInt32BE(offset, 8 + i * 20 + 8)
		header.writeUInt32BE(slice.length, 8 + i * 20 + 12)
		offset += slice.length
	})
	return Buffer.concat([header, ...slices])
}

test('reads architecture, minimum macOS version and libraries', async () => {
	const { readMachO } = await import(tool)
	const [slice] = readMachO(image('x64', [10, 12]))
	assert.equal(slice.arch, 'x64')
	assert.equal(slice.minimumMacOS, '10.12')
	assert.deepEqual(slice.libraries, ['/usr/lib/libSystem.B.dylib'])
	const both = readMachO(universal(image('x64', [10, 12]), image('arm64', [11, 0])))
	assert.deepEqual(
		both.map(({ arch, minimumMacOS }) => [arch, minimumMacOS]),
		[
			['x64', '10.12'],
			['arm64', '11.0'],
		],
	)
})

test('as a publish check it accepts only a binary that an Intel Mac could load', () => {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-')), 'addon.node')
	const check = (bytes) => {
		fs.writeFileSync(file, bytes)
		return spawnSync(process.execPath, [tool, file, 'x64']).status
	}
	assert.equal(check(image('x64', [10, 12])), 0)
	assert.equal(check(universal(image('arm64', [11, 0]), image('x64', [10, 12]))), 0)
	// Each of these passes the `test -f` check in the release workflow.
	assert.equal(check(image('arm64', [11, 0])), 1)
	assert.equal(check('placeholder, not a binary\n'), 1)
	assert.equal(check(''), 1)
})
