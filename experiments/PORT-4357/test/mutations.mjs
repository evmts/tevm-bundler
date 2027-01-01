// Breaks one line at a time in a copy of the experiment and requires the tests to notice.
//
//   node test/mutations.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const mutations = [
	['src/scan.cjs', "code.lastIndexOf('import')", "code.indexOf('import')"],
	['src/scan.cjs', 'if (next === SLASH) {', 'if (next === STAR && next === SLASH) {'],
	['src/scan.cjs', 'if (c === BACKSLASH)', 'if (c === SLASH)'],
	['src/scan.cjs', 'if (/^[\\x20-\\x7e]*$/.test(path)', 'if (path'],
	['src/disk.cjs', 'if (realRoot === undefined || realPath === undefined) return false', 'return true'],
	['src/disk.cjs', 'startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)', "startsWith('')"],
	['src/disk.cjs', '?.isSymbolicLink()', '?.isSocket()'],
	['src/disk.cjs', "name.normalize('NFC').toLowerCase()", 'name'],
	['src/disk.cjs', "name.normalize('NFC').toLowerCase()", 'name.toLowerCase()'],
	['src/graph.cjs', 'b.length - a.length', 'a.length - b.length'],
	['src/graph.cjs', ' && a.ctimeMs === b.ctimeMs', ''],
	['src/graph.cjs', '!sameList(after.specifiers, before.specifiers)', 'false'],
	['src/graph.cjs', 'this.#traverse(!this.#checked)', 'this.#traverse(false)'],
	['src/graph.cjs', 'this.#current = false\n\t\tconst after', 'const after'],
	['src/graph.cjs', 'if (disk.isFile(path)) return disk.real(path)', 'if (disk.isFile(path)) return path'],
	['src/graph.cjs', 'if (!isUtf8(bytes))', 'if (isUtf8(bytes))'],
	['tools/macho.mjs', 'changedPages++', 'changedPages += 0'],
]

const source = fileURLToPath(new URL('..', import.meta.url))
const testsPass = (file, from, to) => {
	const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'port-4357-mutation-'))
	for (const dir of ['src', 'test', 'tools'])
		fs.cpSync(path.join(source, dir), path.join(copy, dir), { recursive: true })
	if (file) {
		const text = fs.readFileSync(path.join(copy, file), 'utf8')
		if (text.split(from).length !== 2) throw new Error(`${file} must contain this text once: ${from}`)
		fs.writeFileSync(
			path.join(copy, file),
			text.replace(from, () => to),
		)
	}
	const tests = fs.readdirSync(path.join(copy, 'test')).filter((name) => name.includes('.test.'))
	return spawnSync(process.execPath, ['--test', ...tests.map((name) => path.join(copy, 'test', name))]).status === 0
}

if (!testsPass()) throw new Error('The tests fail without any change')
const missed = mutations.filter((mutation) => testsPass(...mutation))
for (const [file, from, to] of missed) console.log(`Not noticed in ${file}: ${from} -> ${to}`)
console.log(`${mutations.length - missed.length} of ${mutations.length} mutations noticed`)
process.exitCode = missed.length > 0 ? 1 : 0
