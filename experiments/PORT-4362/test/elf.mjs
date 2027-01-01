// A small ELF64 reader. It answers the questions that decide where an addon can be loaded.
import { readFileSync } from 'node:fs'

const TAGS = {
	needed: 1n,
	strtab: 5n,
	symtab: 6n,
	init: 12n,
	soname: 14n,
	relr: 36n,
	initArray: 25n,
	verneed: 0x6ffffffen,
}
const MACHINES = { 62: 'x64', 183: 'arm64' }

export const inspectElf = (path) => {
	const file = readFileSync(path)
	if (file.readUInt32BE(0) !== 0x7f454c46 || file[4] !== 2 || file[5] !== 1) throw new Error(`${path} is not ELF64 LE`)
	const u64 = (offset) => file.readBigUInt64LE(offset)
	const at = (offset) => Number(u64(offset))
	const segments = Array.from({ length: file.readUInt16LE(56) }, (_, n) => {
		const base = at(32) + n * file.readUInt16LE(54)
		return {
			type: file.readUInt32LE(base),
			flags: file.readUInt32LE(base + 4),
			offset: at(base + 8),
			address: at(base + 16),
			size: at(base + 32),
			memory: at(base + 40),
			align: at(base + 48),
		}
	})
	const loads = segments.filter(({ type }) => type === 1)
	const toOffset = (address) => {
		const segment = loads.find((s) => address >= s.address && address < s.address + s.size)
		if (!segment) throw new Error(`address ${address} is not in the file`)
		return address - segment.address + segment.offset
	}
	const dynamic = segments.find(({ type }) => type === 2)
	const entries = []
	for (let base = dynamic?.offset ?? file.length; base < file.length && u64(base) !== 0n; base += 16) {
		entries.push([u64(base), at(base + 8)])
	}
	const first = (tag) => entries.find(([t]) => t === tag)?.[1]
	const strings = toOffset(first(TAGS.strtab))
	const text = (offset) => file.toString('latin1', strings + offset, file.indexOf(0, strings + offset))
	// The string table directly follows the symbol table in lld and GNU ld output, or comes before it.
	const symbols = toOffset(first(TAGS.symtab))
	const hash = first(4n)
	const count = hash === undefined ? Math.floor((strings - symbols) / 24) : file.readUInt32LE(toOffset(hash) + 4)
	const names = { imports: [], exports: [] }
	for (let n = 1; n < count; n++) {
		const base = symbols + n * 24
		names[file.readUInt16LE(base + 6) === 0 ? 'imports' : 'exports'].push(text(file.readUInt32LE(base)))
	}
	return {
		arch: MACHINES[file.readUInt16LE(18)] ?? 'other',
		needed: entries.filter(([tag]) => tag === TAGS.needed).map(([, value]) => text(value)),
		imports: names.imports.sort(),
		exports: names.exports.sort(),
		align: Math.min(...loads.map(({ align }) => align)),
		writableAndExecutable: loads.some(({ flags }) => (flags & 3) === 3),
		hasThreadLocals: segments.some(({ type }) => type === 7),
		executableStack: segments.some(({ type, flags }) => type === 0x6474e551 && (flags & 1) === 1),
		hasInitializers: first(TAGS.initArray) !== undefined || first(TAGS.init) !== undefined,
		hasPackedRelocations: first(TAGS.relr) !== undefined,
		hasVersionedImports: first(TAGS.verneed) !== undefined,
	}
}
