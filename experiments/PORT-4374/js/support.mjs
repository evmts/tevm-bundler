import { readdirSync } from 'node:fs'
import path from 'node:path'

/** First four bytes of keccak256 as a number, from an established library. */
export const loadSelector = async (module = '@noble/hashes/sha3.js') => {
	const { keccak_256 } = await import(module)
	return (signature) => new DataView(keccak_256(new TextEncoder().encode(signature)).buffer).getUint32(0)
}

export const TEST_CODE = /^(tests?|mocks?|examples?|script|node_modules)$/i

/** Solidity files below `dir`, except in directories whose name matches `skip`. */
export const solidityFiles = (dir, skip = /^node_modules$/) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(dir, entry.name)
		if (entry.isDirectory()) return skip.test(entry.name) ? [] : solidityFiles(file, skip)
		return entry.isFile() && entry.name.endsWith('.sol') ? [file] : []
	})
