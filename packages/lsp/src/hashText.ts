/**
 * Hashes editor snapshot text to an unsigned 32-bit integer with the polynomial `hash * 31 + codeUnit`.
 *
 * `SolFile` reports the hash as the `mtimeMs` of the open document, so an unsaved edit
 * invalidates the bundler cache.
 *
 * Every intermediate value stays below 2^53, so the arithmetic is exact and `>>> 0` equals
 * reduction modulo 2^32.
 */
export const hashText = (text: string): number => {
	let hash = 0
	for (let i = 0; i < text.length; i++) {
		hash = (hash * 31 + text.charCodeAt(i)) >>> 0
	}
	return hash
}
