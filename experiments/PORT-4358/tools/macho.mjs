// Reads the parts of a Mach-O file that decide whether a given Mac can load it.
//
//   node tools/macho.mjs <file.node> [required-arch]
//
// With a required arch (x64 or arm64) the exit code is 1 unless the file has a slice for it. That
// makes it usable as a check before a platform package is published.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const FAT_MAGIC = 0xcafebabe
const MACHO_64_LITTLE_ENDIAN = 0xcffaedfe
const ARCHITECTURES = new Map([
	[0x01000007, 'x64'],
	[0x0100000c, 'arm64'],
])
const LC_SYMTAB = 0x2
const LC_LOAD_DYLIB = 0xc
const LC_CODE_SIGNATURE = 0x1d
const LC_VERSION_MIN_MACOSX = 0x24
const LC_BUILD_VERSION = 0x32

const version = (packed) => `${packed >>> 16}.${(packed >>> 8) & 0xff}`

const cString = (bytes, start) => bytes.toString('latin1', start, bytes.indexOf(0, start))

const readSlice = (bytes) => {
	if (bytes.length < 32 || bytes.readUInt32BE(0) !== MACHO_64_LITTLE_ENDIAN) return undefined
	const slice = {
		arch: ARCHITECTURES.get(bytes.readUInt32LE(4)) ?? 'other',
		bytes: bytes.length,
		signed: false,
		minimumMacOS: undefined,
		libraries: [],
		imports: [],
	}
	let at = 32
	for (let i = bytes.readUInt32LE(16); i > 0; i--) {
		const command = bytes.readUInt32LE(at) & 0x7fffffff
		if (command === LC_VERSION_MIN_MACOSX) slice.minimumMacOS = version(bytes.readUInt32LE(at + 8))
		else if (command === LC_BUILD_VERSION) slice.minimumMacOS = version(bytes.readUInt32LE(at + 12))
		else if (command === LC_CODE_SIGNATURE) slice.signed = true
		else if (command === LC_LOAD_DYLIB) slice.libraries.push(cString(bytes, at + bytes.readUInt32LE(at + 8)))
		else if (command === LC_SYMTAB) {
			const symbols = bytes.readUInt32LE(at + 8)
			const strings = bytes.readUInt32LE(at + 16)
			for (let s = bytes.readUInt32LE(at + 12) - 1; s >= 0; s--) {
				const symbol = symbols + s * 16
				// An external symbol (N_EXT) of undefined type (N_UNDF) is bound at load time.
				if ((bytes[symbol + 4] & 0xef) === 1) slice.imports.push(cString(bytes, strings + bytes.readUInt32LE(symbol)))
			}
		}
		at += bytes.readUInt32LE(at + 4)
	}
	return slice
}

/** Returns one entry per architecture slice, or an empty array if the bytes are not Mach-O. */
export const readMachO = (bytes) => {
	if (bytes.length < 8) return []
	if (bytes.readUInt32BE(0) !== FAT_MAGIC) return [readSlice(bytes)].filter(Boolean)
	return Array.from({ length: bytes.readUInt32BE(4) }, (_, i) => {
		const offset = bytes.readUInt32BE(8 + i * 20 + 8)
		return readSlice(bytes.subarray(offset, offset + bytes.readUInt32BE(8 + i * 20 + 12)))
	}).filter(Boolean)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [file, required] = process.argv.slice(2)
	const slices = readMachO(readFileSync(file))
	for (const { imports, ...slice } of slices) {
		const napi = imports.filter((name) => name.startsWith('_napi_')).length
		console.log(JSON.stringify({ ...slice, napiImports: napi, otherImports: imports.length - napi }))
	}
	if (slices.length === 0) console.log('not a Mach-O file')
	if (required && !slices.some(({ arch }) => arch === required)) {
		console.error(`missing a slice for ${required}`)
		process.exitCode = 1
	}
}
