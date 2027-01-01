// Turns source names from compiler output into relative output paths that stay inside the output
// directory and are valid on Windows, whatever system wrote the input.

const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows rejects control characters in names
const UNSAFE = /[<>:"|?*%\u0000-\u001f]/g

const percent = (char) => `%${char.codePointAt(0).toString(16).toUpperCase().padStart(2, '0')}`

const segment = (text) => {
	if (text === '') return '%'
	if (/^\.+$/.test(text)) return text.replace(/\./g, '%2E')
	const safe = text.replace(UNSAFE, percent).replace(/[. ]$/, percent)
	return DEVICE.test(safe) ? percent(safe[0]) + safe.slice(1) : safe
}

/** `contracts/A.sol` stays as it is. `../A.sol`, `C:/A.sol` and `/A.sol` cannot leave the directory. */
export const outputPath = (name) => name.replace(/\\/g, '/').split('/').map(segment).join('/')

/**
 * Assigns one path to every name. Two names that differ only in case would overwrite each other on a
 * case-insensitive disk, so later ones get a numbered suffix.
 */
export const outputPaths = (names) => {
	const taken = new Set()
	const paths = new Map()
	for (const name of names) {
		const base = outputPath(name)
		let path = base
		for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base}%~${n}`
		taken.add(path.toLowerCase())
		paths.set(name, path)
	}
	return paths
}
