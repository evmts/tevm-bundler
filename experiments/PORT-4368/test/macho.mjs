/**
 * Static checks of a macOS arm64 build, for machines that cannot run it.
 *
 *   node test/macho.mjs <binary>
 *
 * Apple Silicon kills an unsigned process, so the ad-hoc signature that the linker writes is
 * what makes the package start at all. This recomputes every page hash in it. It does not
 * prove that the binary runs.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const file = readFileSync(process.argv[2])
assert.equal(file.readUInt32LE(0), 0xfeedfacf, '64-bit Mach-O')
assert.equal(file.readUInt32LE(4), 0x0100000c, 'arm64')
assert.equal(file.readUInt32LE(12), 2, 'an executable, not a library')

const text = (offset) => file.toString('utf8', offset, file.indexOf(0, offset))
const version = (n) => `${n >> 16}.${(n >> 8) & 255}`
const report = { bytes: file.length, libraries: [] }
let signature
for (let i = 0, at = 32; i < file.readUInt32LE(16); i++) {
	const command = file.readUInt32LE(at)
	if (command === 0x32) report.minimumMacOS = version(file.readUInt32LE(at + 12))
	if (command === 0xc) report.libraries.push(text(at + file.readUInt32LE(at + 8)))
	if (command === 0x1d) signature = file.readUInt32LE(at + 8)
	at += file.readUInt32LE(at + 4)
}
assert.ok(signature, 'LC_CODE_SIGNATURE')
assert.equal(file.readUInt32BE(signature), 0xfade0cc0, 'embedded signature')
const directory = signature + file.readUInt32BE(signature + 16)
assert.equal(file.readUInt32BE(directory), 0xfade0c02, 'code directory')
const field = (offset) => file.readUInt32BE(directory + offset)
report.signature = field(12) & 2 ? 'ad-hoc' : 'identity'
const [hashes, pages, limit] = [field(16), field(28), field(32)]
const [size, type, pageSize] = [file[directory + 36], file[directory + 37], 1 << file[directory + 39]]
assert.equal(type, 2, 'SHA-256 page hashes')
assert.equal(limit, signature, 'the signature covers everything before it')
for (let page = 0; page < pages; page++) {
	const actual = createHash('sha256')
		.update(file.subarray(page * pageSize, Math.min((page + 1) * pageSize, limit)))
		.digest()
	const at = directory + hashes + page * size
	assert.ok(actual.equals(file.subarray(at, at + size)), `hash of page ${page}`)
}
report.verifiedPages = pages
console.log(JSON.stringify(report))
