'use strict'
/**
 * Tells whether a linux-arm-gnueabihf wrapper package can work once installed. Needs no ARM machine.
 *
 *   node wrapper-gate.cjs <extracted package directory>
 *
 * Prints the facts and the problems as JSON. The exit code is 1 when there is a problem.
 */
const fs = require('fs')
const path = require('path')

/** Official Node 22 for armv7l, the last such line, needs glibc 2.28 itself. A higher need shuts out its users. */
const GLIBC_CEILING = [2, 28]
/** A Raspberry Pi 5 kernel can use 16 KiB pages, and segments must be aligned to at least that. */
const PAGE_CEILING = 0x4000
const CPU_ARCH = { 6: 'v6', 7: 'v6KZ', 8: 'v6T2', 9: 'v6K', 10: 'v7', 14: 'v8-A' }

const readText = (bytes, offset) => bytes.toString('latin1', offset, bytes.indexOf(0, offset))

/** Reads the public "aeabi" build attributes: the CPU, FPU and calling convention the code needs. */
const readAttributes = (section) => {
	const tags = {}
	let at = 0
	const number = () => {
		let value = 0
		for (let shift = 0; ; shift += 7) {
			const byte = section[at++]
			value |= (byte & 0x7f) << shift
			if (byte < 0x80) return value
		}
	}
	if (section[0] !== 0x41 || readText(section, 5) !== 'aeabi') return tags
	at = 5 + 'aeabi'.length + 1
	const isFileScope = section[at] === 1
	const end = at + section.readUInt32LE(at + 1)
	at += 5
	while (isFileScope && at < end) {
		const tag = number()
		const isText = tag === 4 || tag === 5 || (tag > 32 && tag % 2 === 1)
		if (isText) at = section.indexOf(0, at) + 1
		else tags[tag] = number()
		if (tag === 32) at = section.indexOf(0, at) + 1
	}
	return tags
}

const readElf = (bytes) => {
	const isElf = bytes.length > 52 && bytes.readUInt32BE(0) === 0x7f454c46
	if (!isElf) return { kind: 'not an ELF file' }
	const machine = bytes.readUInt16LE(18)
	if (bytes[4] !== 1 || bytes[5] !== 1 || machine !== 40) {
		return { kind: `ELF class ${bytes[4]}, machine ${machine}` }
	}
	const flags = bytes.readUInt32LE(36)
	const table = (offset, size, count, read) => Array.from({ length: count }, (_, i) => read(offset + i * size))
	const segments = table(bytes.readUInt32LE(28), bytes.readUInt16LE(42), bytes.readUInt16LE(44), (at) => ({
		type: bytes.readUInt32LE(at),
		offset: bytes.readUInt32LE(at + 4),
		address: bytes.readUInt32LE(at + 8),
		size: bytes.readUInt32LE(at + 16),
		flags: bytes.readUInt32LE(at + 24),
		align: bytes.readUInt32LE(at + 28),
	}))
	const sections = table(bytes.readUInt32LE(32), bytes.readUInt16LE(46), bytes.readUInt16LE(48), (at) => ({
		type: bytes.readUInt32LE(at + 4),
		offset: bytes.readUInt32LE(at + 16),
		size: bytes.readUInt32LE(at + 20),
	}))
	const loads = segments.filter(({ type }) => type === 1)
	const offsetOf = (address) => {
		const home = loads.find((load) => address >= load.address && address < load.address + load.size)
		return address - home.address + home.offset
	}
	const dynamic = segments.find(({ type }) => type === 2)
	const entries = table(dynamic.offset, 8, dynamic.size / 8, (at) => [
		bytes.readUInt32LE(at),
		bytes.readUInt32LE(at + 4),
	])
	const entryOf = (tag) => (entries.find((entry) => entry[0] === tag) || [])[1]
	const names = offsetOf(entryOf(5))

	const versions = []
	let need = entryOf(0x6ffffffe) === undefined ? 0 : offsetOf(entryOf(0x6ffffffe))
	for (let left = entryOf(0x6fffffff) || 0; left > 0; left--) {
		let item = need + bytes.readUInt32LE(need + 8)
		for (let n = bytes.readUInt16LE(need + 2); n > 0; n--) {
			versions.push(readText(bytes, names + bytes.readUInt32LE(item + 8)))
			item += bytes.readUInt32LE(item + 12)
		}
		need += bytes.readUInt32LE(need + 12)
	}
	const symbols = sections.find(({ type }) => type === 11)
	const symbolNames = table(symbols.offset, 16, symbols.size / 16, (at) => ({
		name: readText(bytes, names + bytes.readUInt32LE(at)),
		isDefined: bytes.readUInt16LE(at + 14) !== 0,
	}))
	const attributes = sections.find(({ type }) => type === 0x70000003)
	const tags =
		attributes === undefined ? {} : readAttributes(bytes.slice(attributes.offset, attributes.offset + attributes.size))
	const stack = segments.find(({ type }) => type === 0x6474e551)
	return {
		kind: 'ELF32 ARM',
		isHardFloat: flags >>> 24 === 5 && (flags & 0x400) !== 0,
		cpu: CPU_ARCH[tags[6]] || `attribute ${tags[6]}`,
		needsNeon: (tags[12] || 0) > 0,
		needed: entries.filter(([tag]) => tag === 1).map(([, value]) => readText(bytes, names + value)),
		glibc: versions
			.filter((name) => name.startsWith('GLIBC_'))
			.map((name) => name.slice(6).split('.').map(Number))
			.sort((a, b) => a[0] - b[0] || a[1] - b[1])
			.pop(),
		pageAlign: Math.min(...loads.map(({ align }) => align)),
		hasExecutableStack: stack === undefined || (stack.flags & 1) !== 0,
		registersAddon: symbolNames.some(({ name, isDefined }) => isDefined && name === 'napi_register_module_v1'),
	}
}

const checkWrapper = (directory) => {
	const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
	const facts = { package: `${manifest.name}@${manifest.version}`, main: manifest.main }
	const problems = []
	const require = (isMet, problem) => {
		if (!isMet) problems.push(problem)
	}
	require((manifest.os || []).join() === 'linux' && (manifest.cpu || []).join() === 'arm', 'os/cpu must be linux/arm')
	require((manifest.libc || []).join() ===
		'glibc', 'libc is not ["glibc"], so package managers also install this on musl hosts, where it cannot load')
	const binary = path.join(directory, manifest.main || '')
	if (!manifest.main || !fs.existsSync(binary)) {
		problems.push(`the binary ${manifest.main} is missing, so every load fails`)
		return { ok: false, facts, problems }
	}
	const bytes = fs.readFileSync(binary)
	Object.assign(facts, { bytes: bytes.length }, readElf(bytes))
	if (facts.kind !== 'ELF32 ARM') {
		problems.push(`the binary is not a 32-bit ARM library: ${facts.kind}`)
		return { ok: false, facts, problems }
	}
	const [major, minor] = facts.glibc || [2, 0]
	require(facts.isHardFloat, 'the binary does not use the hard-float EABI')
	require(['v6', 'v6K', 'v6KZ', 'v6T2', 'v7'].includes(facts.cpu), `the binary needs an ARM ${facts.cpu} CPU`)
	require(!facts.needsNeon, 'the binary needs NEON, which ARMv7 does not guarantee')
	require(major < GLIBC_CEILING[0] ||
		(major === GLIBC_CEILING[0] &&
			minor <=
				GLIBC_CEILING[1]), `the binary needs glibc ${major}.${minor}, more than Node 22 itself (${GLIBC_CEILING.join('.')})`)
	require(facts.pageAlign >= PAGE_CEILING, `segments are aligned to ${facts.pageAlign} bytes, less than a 16 KiB page`)
	require(!facts.hasExecutableStack, 'the binary asks for an executable stack')
	require(facts.registersAddon, 'the binary does not export napi_register_module_v1')
	facts.runsOnArmv6 = facts.cpu !== 'v7'
	return { ok: problems.length === 0, facts, problems }
}

module.exports = { checkWrapper }

if (require.main === module) {
	const result = checkWrapper(path.resolve(process.argv[2] || '.'))
	console.log(JSON.stringify(result, null, '\t'))
	process.exitCode = result.ok ? 0 : 1
}
