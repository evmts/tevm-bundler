/**
 * Maps a solc byte range to an esbuild location in the file the user wrote.
 *
 * solc reports UTF-8 byte offsets into the source it was given, whose import paths were
 * rewritten to absolute paths. Rewriting never changes the number of lines, so the line is
 * exact. On a rewritten line the column is recovered from the shared prefix and suffix.
 *
 * @param {string} file
 * @param {string} original source on disk
 * @param {string} compiled source given to solc
 * @param {number} start
 * @param {number} end
 */
export const toLocation = (file, original, compiled, start, end) => {
	if (start < 0) return { file, line: 1, column: 0, length: 0, lineText: original.split('\n', 1)[0] ?? '' }
	const bytes = Buffer.from(compiled)
	const lineStart = start === 0 ? 0 : bytes.lastIndexOf(10, start - 1) + 1
	let line = 0
	for (let i = bytes.indexOf(10); i !== -1 && i < lineStart; i = bytes.indexOf(10, i + 1)) line++
	const newline = bytes.indexOf(10, lineStart)
	const compiledLine = bytes.subarray(lineStart, newline === -1 ? bytes.length : newline)
	const originalLine = Buffer.from(original.split('\n')[line] ?? '')

	let prefix = 0
	while (
		prefix < compiledLine.length &&
		prefix < originalLine.length &&
		compiledLine[prefix] === originalLine[prefix]
	) {
		prefix++
	}
	const delta = compiledLine.length - originalLine.length
	const project = (/** @type {number} */ column) =>
		column <= prefix ? column : Math.min(originalLine.length, Math.max(prefix, column - delta))
	const column = project(start - lineStart)
	const length = Math.max(0, project(Math.min(end - lineStart, compiledLine.length)) - column)
	return { file, line: line + 1, column, length, lineText: originalLine.toString().replace(/\r$/, '') }
}
