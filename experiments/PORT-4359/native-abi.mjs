// Reads which FreeBSD releases a native addon can load on, without running it.
//
//   node native-abi.mjs path/to/tevm_resolutions_rs.freebsd-x64.node [oldest release]
//
// FreeBSD libraries keep old symbol versions and add a new version namespace in
// a major release. An addon therefore needs the release that introduced its
// newest namespace, and every shared library it names must exist there.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RELEASE_OF = new Map([
	['FBSD_1.6', 13],
	['FBSD_1.7', 14],
	['FBSD_1.8', 15],
])
/** Libraries in the base system of every supported release, under the same soname. */
const BASE_LIBRARIES = new Set(['libc.so.7', 'libthr.so.3', 'libm.so.5', 'libgcc_s.so.1'])

const SHT_DYNSYM = 11
const SHT_DYNAMIC = 6
const SHT_GNU_VERNEED = 0x6ffffffe

/** Parses the dynamic linking tables of a little-endian ELF64 file. */
export const readAbi = (bytes) => {
	if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes[5] !== 1) {
		throw new Error('not a little-endian ELF64 file')
	}
	const table = Number(bytes.readBigUInt64LE(40))
	const sections = Array.from({ length: bytes.readUInt16LE(60) }, (_, i) => {
		const at = table + i * bytes.readUInt16LE(58)
		return {
			type: bytes.readUInt32LE(at + 4),
			offset: Number(bytes.readBigUInt64LE(at + 24)),
			size: Number(bytes.readBigUInt64LE(at + 32)),
			link: bytes.readUInt32LE(at + 40),
		}
	})
	const section = (type) => {
		const found = sections.find((candidate) => candidate.type === type)
		if (!found) throw new Error(`no ELF section of type ${type}`)
		const strings = sections[found.link].offset
		const text = (at) => bytes.toString('latin1', strings + at, bytes.indexOf(0, strings + at))
		return { ...found, text }
	}

	const dynamic = section(SHT_DYNAMIC)
	const needed = []
	for (let at = dynamic.offset; at < dynamic.offset + dynamic.size; at += 16) {
		if (bytes.readBigInt64LE(at) === 1n) needed.push(dynamic.text(Number(bytes.readBigUInt64LE(at + 8))))
	}

	const versionNeeds = section(SHT_GNU_VERNEED)
	const versions = new Set()
	for (let at = versionNeeds.offset, more = true; more; ) {
		let entry = at + bytes.readUInt32LE(at + 8)
		for (let count = bytes.readUInt16LE(at + 2); count > 0; count--) {
			versions.add(versionNeeds.text(bytes.readUInt32LE(entry + 8)))
			entry += bytes.readUInt32LE(entry + 12)
		}
		const next = bytes.readUInt32LE(at + 12)
		more = next !== 0
		at += next
	}

	const symbols = section(SHT_DYNSYM)
	const defined = []
	for (let at = symbols.offset; at < symbols.offset + symbols.size; at += 24) {
		if (bytes.readUInt16LE(at + 6) !== 0) defined.push(symbols.text(bytes.readUInt32LE(at)))
	}
	return { machine: bytes.readUInt16LE(18), needed, versions: [...versions].sort(), defined }
}

/** Lists the reasons why the addon cannot load on FreeBSD amd64 from `oldest` on. */
export const problems = ({ machine, needed, versions, defined }, oldest = 14) => [
	...(machine === 62 ? [] : [`ELF machine ${machine} is not x86-64`]),
	...(defined.includes('napi_register_module_v1') ? [] : ['no Node-API entry point']),
	...needed.filter((name) => !BASE_LIBRARIES.has(name)).map((name) => `${name} is not a stable base library`),
	...versions
		.filter(
			(name) =>
				!name.startsWith('FBSD_1.') || (RELEASE_OF.get(name) ?? (/^FBSD_1\.[0-5]$/.test(name) ? 0 : 99)) > oldest,
		)
		.map((name) => `${name} is not in FreeBSD ${oldest}`),
]

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const abi = readAbi(readFileSync(process.argv[2]))
	const found = problems(abi, Number(process.argv[3] ?? 14))
	console.log(JSON.stringify({ needed: abi.needed, versions: abi.versions, problems: found }, null, 2))
	process.exitCode = found.length > 0 ? 1 : 0
}
