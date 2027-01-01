/**
 * Before/after on the same input. Run: node experiments/PORT-4151/bench.js
 *
 * `today` is `resolveArtifactsSync`. `best on stack` is the strongest design that keeps `solc` in the loop: sources
 * already loaded, only the entry's `abi` and `userdoc` selected, and the last good output kept while `solc` rejects
 * the text. File reading and import resolution are left out of it, which favors it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { compileToday, newEngine, openzeppelin, solc } from './host.js'
import { entry, textAt, typed } from './scenario.js'

const time = (f) => {
	const start = performance.now()
	const value = f()
	return { ms: performance.now() - start, value }
}
const summary = (samples) => {
	const s = [...samples].sort((a, b) => a - b)
	const at = (q) => Number(s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(3))
	return { n: s.length, p50: at(0.5), p95: at(0.95), max: at(1) }
}
const show = (label, value) => console.log(label.padEnd(46), JSON.stringify(value))
const attempt = (f) => {
	try {
		return f()
	} catch {
		return undefined
	}
}
const has = (artifacts, name) => artifacts?.MyGovernor?.abi.some((x) => x.name === name) ?? false

console.log(`node ${process.version}, ${cpus()[0].model}, solc ${solc.version()}`)

// ---- 1. typing three declarations into a contract, one keystroke at a time ----
const engine = newEngine()
engine.setFile(entry, textAt(0))
const coldEngine = time(() => engine.artifacts(entry))
const base = compileToday(entry, new Map([[entry, textAt(0)]]))
const files = Object.keys(base.modules).length
const input = structuredClone(base.solcInput)
input.settings.outputSelection = { [entry]: { '*': ['abi', 'userdoc'] } }
const bestOnStack = (text) => {
	// Imports of the scenario never change, so the already rewritten specifiers can be reused.
	const rewritten = text.replaceAll('from "../', `from "${openzeppelin}/`)
	input.sources[entry].content = rewritten
	const output = JSON.parse(solc.compile(JSON.stringify(input)))
	return output.errors?.some((e) => e.severity === 'error') ? undefined : output.contracts[entry]
}

const names = ['GrantTooLarge', 'grants', 'payGrant']
const latency = { today: [], stack: [], engine: [] }
const typesPresent = { today: 0, engine: 0 }
const firstSeen = { today: {}, engine: {} }
let accepted = 0
let agreed = 0
let exactWhenAccepted = 0
for (let n = 0; n <= typed.length; n++) {
	const text = textAt(n)
	const mine = time(() => {
		engine.setFile(entry, text)
		return engine.artifacts(entry)
	})
	const theirs = time(() => attempt(() => compileToday(entry, new Map([[entry, text]])).artifacts))
	const stack = time(() => attempt(() => bestOnStack(text)))
	latency.engine.push(mine.ms)
	latency.today.push(theirs.ms)
	latency.stack.push(stack.ms)
	typesPresent.engine += Number(has(mine.value.artifacts, 'propose'))
	typesPresent.today += Number(has(theirs.value, 'propose'))
	if (Boolean(stack.value) !== Boolean(theirs.value)) throw new Error(`the two solc baselines disagree at ${n}`)
	for (const name of names) {
		if (has(mine.value.artifacts, name)) firstSeen.engine[name] ??= n
		if (has(theirs.value, name)) firstSeen.today[name] ??= n
	}
	if (theirs.value) {
		accepted++
		exactWhenAccepted += Number(mine.value.exact)
		agreed += Number(JSON.stringify(mine.value.artifacts) === JSON.stringify(theirs.value))
	}
}
console.log(`\n1. typing ${typed.length} characters into MyGovernor (${files} files in the import closure)`)
show('today, ms per keystroke', summary(latency.today))
show('best on stack, ms per keystroke', summary(latency.stack))
show('engine, ms per keystroke', summary(latency.engine))
show('engine, first query with nothing loaded, ms', Number(coldEngine.ms.toFixed(1)))
show('keystrokes with types present: today', `${typesPresent.today}/${typed.length + 1}`)
show('keystrokes with types present: engine', `${typesPresent.engine}/${typed.length + 1}`)
show('states solc accepts / engine identical / exact', `${accepted} / ${agreed} / ${exactWhenAccepted}`)
show('new name first visible at character: today', firstSeen.today)
show('new name first visible at character: engine', firstSeen.engine)

// ---- 2. edits that move more than one body ----
const governor = `${openzeppelin}/governance/Governor.sol`
const original = readFileSync(governor, 'utf8')
const edit = (i) => original.replace(/\}\s*$/, `    function added${i}() public pure {}\n}\n`)
const shared = { today: [], engine: [] }
for (let i = 0; i < 15; i++) {
	shared.engine.push(
		time(() => {
			engine.setFile(governor, edit(i))
			return engine.artifacts(entry)
		}).ms,
	)
	const overlay = new Map([
		[entry, textAt(typed.length)],
		[governor, edit(i)],
	])
	shared.today.push(time(() => compileToday(entry, overlay)).ms)
	const added = engine.artifacts(entry).artifacts
	if (!has(added, `added${i}`)) throw new Error('the edit did not reach the entry')
}
console.log('\n2. adding a function to the shared base contract Governor.sol, then asking for MyGovernor')
show('today, ms', summary(shared.today))
show('engine, ms', summary(shared.engine))

// ---- 3. a whole library with an empty cache ----
const corpus = readdirSync(openzeppelin, { recursive: true })
	.filter((f) => f.endsWith('.sol'))
	.map((f) => `${openzeppelin}/${f}`)
	.filter((f) => /^(?:abstract contract|contract|library|interface) /m.test(readFileSync(f, 'utf8')))
const all = { today: [], batch: [], engine: [] }
const loaded = {}
for (let round = 0; round < 3; round++) {
	all.today.push(time(() => corpus.map((f) => Object.assign(loaded, compileToday(f).solcInput.sources))).ms)
	const settings = { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } }
	all.batch.push(
		time(() => JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: loaded, settings })))).ms,
	)
	all.engine.push(
		time(() => {
			const fresh = newEngine()
			return corpus.map((f) => fresh.artifacts(f))
		}).ms,
	)
}
console.log(`\n3. types for all ${corpus.length} OpenZeppelin files, no cache, 3 rounds`)
show('today (one solc run per entry), ms', summary(all.today))
show('best on stack (one solc run for all), ms', summary(all.batch))
show('engine, ms', summary(all.engine))

// ---- 4. adverse size ----
const big = `pragma solidity ^0.8.0;\ncontract Big {\n${Array.from({ length: 4000 }, (_, i) => `  function f${i}(uint256 a) external pure returns (uint256) { return a + ${i}; }`).join('\n')}\n}`
const bigEngine = newEngine()
const bigCold = time(() => {
	bigEngine.setFile('/big.sol', big)
	return bigEngine.artifacts('/big.sol')
}).ms
const bigEdits = []
for (let i = 0; i < 15; i++) {
	const text = big.replace('return a + 7;', `return a + 7 + ${i};`)
	bigEdits.push(
		time(() => {
			bigEngine.setFile('/big.sol', text)
			return bigEngine.artifacts('/big.sol')
		}).ms,
	)
}
console.log(`\n4. one generated file of ${(big.length / 1024).toFixed(0)} KiB and 4000 functions`)
show('today, ms', summary([0, 1, 2].map(() => time(() => compileToday('/big.sol', new Map([['/big.sol', big]]))).ms)))
show('engine cold, ms', Number(bigCold.toFixed(1)))
show('engine per body edit, ms', summary(bigEdits))
