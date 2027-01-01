// Demo: shows what each design tells a developer about one project. Writes nothing.
// Usage: node doctor.mjs <project-dir> <contracts-dir>
import path from 'node:path'
import { evidence, improved, today } from './src/arms.mjs'
import { listSolidity, SourceStore, unresolved } from './src/graph.mjs'

const [project = '.', contracts = 'src'] = process.argv.slice(2)
const dir = path.resolve(project)
process.chdir(dir)
const entries = listSolidity(path.join(dir, contracts))
const show = (text) => String(text).replaceAll(`${dir}/`, '').replaceAll(dir, '.')

for (const [name, run] of Object.entries({ today, improved, evidence })) {
	const store = new SourceStore()
	const start = performance.now()
	const { graph, messages, diagnostics, fixes } = run(dir, entries, store)
	const ms = (performance.now() - start).toFixed(0)
	console.log(
		`\n=== ${name} (${ms} ms, ${graph ? `${unresolved(graph, store).length} unresolved imports` : 'build stopped'})`,
	)
	for (const m of messages ?? []) console.log(show(m))
	const lines = [...new Set((diagnostics ?? []).map((d) => show(`${d.file}:${d.line}:${d.column}  ${d.message}`)))]
	for (const line of lines.slice(0, 20)) console.log(line)
	if (lines.length > 20) console.log(`... and ${lines.length - 20} more`)
	if (fixes?.length) {
		console.log('Repairs proven by the imports in this project (remappings.txt):')
		for (const f of fixes) {
			if (f.replaces) console.log(show(`- ${f.prefix}=${f.replaces}`))
			console.log(show(`+ ${f.prefix}=${f.target}    # ${f.specs.length} distinct import(s)`))
		}
	}
}
