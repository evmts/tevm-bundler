// Reads a .node file and lists what would stop Node from loading it on an Apple Silicon Mac.
// Works on any system, so a release job can check the Mac binary without a Mac.
//
//   node tools/macho.mjs <file.node> [--max-macos 11.0]
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const ARM64 = 0x0100000c
const COMMANDS = {
	SYMTAB: 0x2,
	LOAD_DYLIB: 0xc,
	LOAD_WEAK_DYLIB: 0x80000018,
	CODE_SIGNATURE: 0x1d,
	BUILD_VERSION: 0x32,
}
const version = (n) => `${n >>> 16}.${(n >>> 8) & 0xff}`
const cString = (bytes, offset) => bytes.toString('utf8', offset, bytes.indexOf(0, offset))

/** The arm64 image of a thin or universal file. */
function arm64Image(file) {
	if (file.length < 32) return undefined
	if (file.readUInt32BE(0) === 0xcafebabe) {
		for (let i = 0; i < file.readUInt32BE(4); i++) {
			const entry = 8 + i * 20
			if (file.readUInt32BE(entry) === ARM64) {
				const offset = file.readUInt32BE(entry + 8)
				return file.subarray(offset, offset + file.readUInt32BE(entry + 12))
			}
		}
		return undefined
	}
	return file.readUInt32LE(0) === 0xfeedfacf && file.readUInt32LE(4) === ARM64 ? file : undefined
}

/** Compares every page with the hash that the kernel checks when it maps the page. */
function readSignature(image, offset) {
	const superBlob = image.subarray(offset)
	for (let i = 0; i < superBlob.readUInt32BE(8); i++) {
		const directory = superBlob.subarray(superBlob.readUInt32BE(12 + i * 8 + 4))
		if (directory.readUInt32BE(0) !== 0xfade0c02) continue
		const [flags, hashes, pages, limit] = [12, 16, 28, 32].map((at) => directory.readUInt32BE(at))
		const [size, type, , pageBits] = directory.subarray(36, 40)
		if (type !== 2) throw new Error(`Unsupported hash type ${type} in the code signature`)
		let changedPages = 0
		for (let page = 0; page < pages; page++) {
			const start = page << pageBits
			const hash = createHash('sha256')
				.update(image.subarray(start, Math.min(start + (1 << pageBits), limit)))
				.digest()
			const at = hashes + page * size
			if (!hash.subarray(0, size).equals(directory.subarray(at, at + size))) changedPages++
		}
		return { kind: flags & 2 ? 'ad-hoc' : 'identity', pages, changedPages }
	}
	throw new Error('The code signature has no code directory')
}

function registersModule(image, symbols, count, strings) {
	for (let i = 0; i < count; i++) {
		const entry = symbols + i * 16
		const defined = (image[entry + 4] & 0x0e) !== 0
		if (defined && cString(image, strings + image.readUInt32LE(entry)) === '_napi_register_module_v1') return true
	}
	return false
}

/** @param {Buffer} file */
export function inspect(file) {
	const image = arm64Image(file)
	if (!image) return { arm64: false }
	const info = {
		arm64: true,
		bytes: image.length,
		minMacOS: undefined,
		libraries: [],
		signature: undefined,
		napiEntry: false,
	}
	let at = 32
	for (let i = 0; i < image.readUInt32LE(16); i++) {
		const command = image.readUInt32LE(at)
		const field = (n) => image.readUInt32LE(at + n)
		if (command === COMMANDS.BUILD_VERSION) info.minMacOS = version(field(12))
		if (command === COMMANDS.LOAD_DYLIB || command === COMMANDS.LOAD_WEAK_DYLIB)
			info.libraries.push(cString(image, at + field(8)))
		if (command === COMMANDS.CODE_SIGNATURE) info.signature = readSignature(image, field(8))
		if (command === COMMANDS.SYMTAB) info.napiEntry = registersModule(image, field(8), field(12), field(16))
		at += field(4)
	}
	return info
}

const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0

/** @returns {string[]} reasons the file cannot load, empty when none was found */
export function problems(info, maxMacOS = '11.0') {
	if (!info.arm64) return ['It holds no arm64 Mach-O image']
	const found = []
	if (!info.signature) found.push('It has no code signature, which arm64 macOS requires')
	else if (info.signature.changedPages > 0)
		found.push(`${info.signature.changedPages} pages differ from the code signature`)
	if (!info.napiEntry) found.push('It does not define napi_register_module_v1')
	if (info.minMacOS && newer(info.minMacOS, maxMacOS))
		found.push(`It needs macOS ${info.minMacOS}, newer than ${maxMacOS}`)
	for (const library of info.libraries) {
		if (!/^\/(?:usr\/lib|System\/Library)\//.test(library))
			found.push(`It links to ${library}, which is not part of macOS`)
	}
	return found
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'max-macos': { type: 'string' } } })
	if (positionals.length !== 1) throw new Error('Usage: node tools/macho.mjs <file.node> [--max-macos 11.0]')
	const info = inspect(fs.readFileSync(positionals[0]))
	const found = problems(info, values['max-macos'])
	console.log(JSON.stringify({ ...info, problems: found }, null, '\t'))
	process.exitCode = found.length > 0 ? 1 : 0
}
