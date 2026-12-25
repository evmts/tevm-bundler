/**
 * Reports which Macs a native addon can load on, from its Mach-O headers, on any host.
 *
 *   node bench/inspectMacho.mjs <file.node>...
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** @type {Record<number, string>} */
const ARCHITECTURES = { 16777223: 'x64', 16777228: 'arm64' }
/** @param {number} value */
const version = (value) => `${value >>> 16}.${(value >>> 8) & 0xff}`

/** @param {Buffer} file @param {number} base */
const inspectSlice = (file, base) => {
	if (file.length < base + 32 || file.readUInt32LE(base) !== 0xfeedfacf) throw new Error('Not a 64-bit Mach-O file')
	const slice = {
		arch: ARCHITECTURES[file.readUInt32LE(base + 4)] ?? 'unknown',
		loadable: [6, 8].includes(file.readUInt32LE(base + 12)),
		minimumMacOS: 'unknown',
		signed: false,
		napiEntryPoint: false,
	}
	let offset = base + 32
	for (let i = 0; i < file.readUInt32LE(base + 16); i++) {
		const command = file.readUInt32LE(offset)
		if (command === 0x24) slice.minimumMacOS = version(file.readUInt32LE(offset + 8))
		if (command === 0x32) slice.minimumMacOS = version(file.readUInt32LE(offset + 12))
		if (command === 0x1d) slice.signed = true
		if (command === 0x2) {
			const strings = base + file.readUInt32LE(offset + 16)
			const names = file.subarray(strings, strings + file.readUInt32LE(offset + 20)).toString('latin1')
			slice.napiEntryPoint = names.includes('\0_napi_register_module_v1\0')
		}
		offset += file.readUInt32LE(offset + 4)
	}
	return slice
}

/** @param {Buffer} file */
export const inspectMacho = (file) => {
	if (file.length < 8) throw new Error('Not a 64-bit Mach-O file')
	if (file.readUInt32BE(0) !== 0xcafebabe) return [inspectSlice(file, 0)]
	return Array.from({ length: file.readUInt32BE(4) }, (_, i) => inspectSlice(file, file.readUInt32BE(8 + i * 20 + 8)))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	for (const name of process.argv.slice(2)) {
		const file = readFileSync(name)
		console.log(JSON.stringify({ name, bytes: file.length, slices: inspectMacho(file) }))
	}
}
