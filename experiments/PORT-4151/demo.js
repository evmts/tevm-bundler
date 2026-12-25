/** Two moments of the same edit, side by side. Run: node experiments/PORT-4151/demo.js */
import { compileToday, newEngine } from './host.js'
import { entry, textAt, typed } from './scenario.js'

const engine = newEngine()
engine.setFile(entry, textAt(0))
engine.artifacts(entry)

const describe = (artifacts) => {
	const abi = artifacts.MyGovernor.abi
	const mine = abi.find((x) => x.name === 'payGrant')
	const inputs = mine?.inputs.map((x) => `${x.internalType} ${x.name}`).join(', ')
	return `${abi.length} ABI entries; payGrant ${mine ? `(${inputs})` : 'is not there'}`
}
const moments = {
	'signature typed, body half way': typed.indexOf('revert GrantTooLarge({req') + 'revert GrantTooLarge({req'.length,
	'function finished': typed.length,
}
for (const [label, n] of Object.entries(moments)) {
	const text = textAt(n)
	console.log(`\n${label}: ...${JSON.stringify(typed.slice(Math.max(0, n - 50), n))}`)
	let started = performance.now()
	let today
	try {
		today = describe(compileToday(entry, new Map([[entry, text]])).artifacts)
	} catch (e) {
		today = `no types (${e.message}); the TypeScript plugin serves \`export {}\``
	}
	console.log(`  today   ${(performance.now() - started).toFixed(1).padStart(7)} ms  ${today}`)
	started = performance.now()
	engine.setFile(entry, text)
	const { artifacts, exact, reasons } = engine.artifacts(entry)
	console.log(`  engine  ${(performance.now() - started).toFixed(1).padStart(7)} ms  ${describe(artifacts)}`)
	console.log(`          exact: ${exact}${exact ? '' : ` (${reasons[0].split('/').pop()})`}`)
}
