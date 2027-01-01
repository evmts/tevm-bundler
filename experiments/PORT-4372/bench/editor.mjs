/**
 * Editor latency: type one line in a file that uses a contract, then ask for diagnostics and for
 * completions after `Contract.read.`. Each edit makes the language service build a new program and
 * checker, as tsserver does, so nothing the checker resolved before the edit is reused.
 *
 *   BASELINE_NODE=... node bench/editor.mjs [edits] [contract,contract,...]
 */
import { readFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { compile, loadCorpus, root } from '../support/fixtures.mjs'
import { consumer, options } from '../support/project.mjs'
import { loadVariants, summary } from '../support/variants.mjs'

const EDITS = Number(process.argv[2] ?? 30)
const groups = process.argv[3]
	? [process.argv[3].split(',')]
	: [['ERC20'], ['Pool'], ['ERC20', 'Governor', 'Pool', 'Safe', 'SwapRouter']]
const corpus = { ...compile('Exchange.sol'), ...loadCorpus() }

const open = (generate, names) => {
	const at = (name) => path.join(root, '__virtual__', name)
	const files = new Map(names.map((name) => [at(`${name}.sol.d.ts`), generate(name, corpus[name])]))
	const main = at('use.ts')
	let text = consumer(corpus, names, 5)
	let version = 0
	const service = ts.createLanguageService({
		getScriptFileNames: () => [main],
		getScriptVersion: (file) => (file === main ? String(version) : '0'),
		getScriptSnapshot: (file) => {
			const source =
				file === main ? text : (files.get(file) ?? (ts.sys.fileExists(file) ? readFileSync(file, 'utf8') : undefined))
			return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source)
		},
		getCurrentDirectory: () => root,
		getCompilationSettings: () => options,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		fileExists: (file) => file === main || files.has(file) || ts.sys.fileExists(file),
		readFile: (file) => files.get(file) ?? ts.sys.readFile(file),
		directoryExists: (name) => name === at('').replace(/\/$/, '') || ts.sys.directoryExists(name),
		getDirectories: ts.sys.getDirectories,
	})
	const timed = (run) => {
		const cpu = process.cpuUsage()
		const start = performance.now()
		run()
		const wall = performance.now() - start
		const { user, system } = process.cpuUsage(cpu)
		return { wall, cpu: (user + system) / 1000 }
	}
	return {
		diagnose: () => {
			version++
			text += `export const edit${version} = ${version}\n`
			return timed(() => {
				const found = service.getSemanticDiagnostics(main)
				if (found.length > 0) throw new Error(ts.flattenDiagnosticMessageText(found[0].messageText, '\n'))
			})
		},
		complete: () => {
			const before = text
			version++
			text += `${names[0]}.read.`
			const result = timed(() => {
				const list = service.getCompletionsAtPosition(main, text.length, {})
				if (generate !== variants.floor && !(list?.entries.length > 0)) throw new Error('No completions')
			})
			version++
			text = before
			return result
		},
	}
}

const variants = loadVariants()
for (const names of groups) {
	const editors = Object.entries(variants).map(([label, generate]) => ({
		label,
		editor: open(generate, names),
		edit: [],
		cpu: [],
		complete: [],
	}))
	for (const { editor } of editors) for (let i = 0; i < 3; i++) editor.diagnose()
	for (let i = 0; i < EDITS; i++) {
		// Rotating the order spreads drift in machine load over every variant.
		for (let j = 0; j < editors.length; j++) {
			const { editor, edit, cpu, complete } = editors[(i + j) % editors.length]
			const result = editor.diagnose()
			edit.push(result.wall)
			cpu.push(result.cpu)
			complete.push(editor.complete().wall)
		}
	}
	console.log(`\n${names.join(' + ')}: ms per edit, ${EDITS} interleaved edits, load ${loadavg()[0].toFixed(1)}`)
	console.table(
		Object.fromEntries(
			editors.map(({ label, edit, cpu, complete }) => {
				const { median, p25, p75, p90 } = summary(edit)
				return [
					label,
					{ diagnostics: median, p25, p75, p90, cpu: summary(cpu).median, completions: summary(complete).median },
				]
			}),
		),
	)
}
