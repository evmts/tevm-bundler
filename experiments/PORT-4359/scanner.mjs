// Direct access to the WebAssembly scan, for checks and benchmarks.
import { readFileSync } from 'node:fs'

/** Returns a function from source bytes to import ranges, or undefined for a malformed source. */
export const loadScanner = (file) => {
	const core = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports
	return (bytes) => {
		const at = core.reserve(bytes.length)
		new Uint8Array(core.memory.buffer).set(bytes, at)
		const count = core.scan(bytes.length)
		if (count < 0) return undefined
		return Array.from(new Uint32Array(core.memory.buffer, core.records(bytes.length), count * 2))
	}
}
