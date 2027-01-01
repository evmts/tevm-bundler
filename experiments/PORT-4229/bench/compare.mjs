import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadSolc, ts } from '../src/deps.mjs'
import { createPositions } from '../src/rpc.mjs'
import { applyEdits } from '../src/workspace.mjs'
import { positionOf } from './lspClient.mjs'
import { addConfigNextToSources, addScale, createProject, fixture } from './setup.mjs'
import { buildExtensionServer, experimentServer, LspSubject, TsPluginSubject } from './subjects.mjs'

/**
 * Runs the same developer tasks, on the same project and through the same client, against every subject.
 * Usage: node compare.mjs [--rounds=12] [--scale=0,60] [--only=live] [--json=file]
 */
const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1] ?? fallback
const rounds = Number(option('rounds', '12'))
const scales = option('scale', '0,60').split(',').map(Number)
const only = option('only')
const TIMEOUT = 8_000

const read = (root, name) => readFileSync(path.join(root, name), 'utf8')
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const percentile = (values, p) =>
	[...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)]
const summary = (values) =>
	values.length
		? {
				median: Math.round(median(values)),
				p95: Math.round(percentile(values, 0.95)),
				min: Math.round(Math.min(...values)),
				n: values.length,
			}
		: 'never'
const key = ({ file, line, character }) => `${path.basename(file)}:${line + 1}:${character + 1}`
const attempt = async (run) => {
	try {
		return await run()
	} catch (error) {
		return { failed: error.message.split('\n')[0].slice(0, 90) }
	}
}

/** Independent judge: compiles every contract with solc and type checks the TypeScript with the generated ABIs. */
const compiles = (root, texts) => {
	const sources = Object.fromEntries(
		[...texts].filter(([file]) => file.endsWith('.sol')).map(([file, content]) => [file, { content }]),
	)
	const settings = { outputSelection: { '*': { '*': ['abi'] } } }
	const output = JSON.parse(loadSolc().compile(JSON.stringify({ language: 'Solidity', sources, settings })))
	const errors = (output.errors ?? []).filter(({ severity }) => severity === 'error').map(({ message }) => message)
	if (errors.length) return { ok: false, errors }
	const members = new Map()
	for (const contracts of Object.values(output.contracts)) {
		for (const [name, { abi }] of Object.entries(contracts)) members.set(name, new Set(abi.map((item) => item.name)))
	}
	const app = texts.get(path.join(root, 'src/app.ts'))
	const source = ts.createSourceFile('app.ts', app, ts.ScriptTarget.Latest, true)
	const missing = []
	const visit = (node) => {
		if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const owner = node.expression.expression.getText().toLowerCase()
			const contract = [...members.keys()].find((name) => name.toLowerCase() === owner)
			if (contract && !members.get(contract).has(node.name.text)) missing.push(`${contract}.${node.name.text}`)
		}
		ts.forEachChild(node, visit)
	}
	visit(source)
	return { ok: !missing.length, errors: missing }
}

const run = async (subject, scale) => {
	const root = createProject({
		prepare: (dir) => {
			addConfigNextToSources(dir)
			if (scale) {
				const extra = addScale(dir, scale)
				const ledger = path.join(dir, 'contracts/Ledger.sol')
				const last = `Module${scale - 1}`
				writeFileSync(
					ledger,
					readFileSync(ledger, 'utf8')
						.replace('import "./ILedger.sol";\n', (line) => line + extra)
						.replace('balances[account] += amount;', `balances[account] += amount + ${last}.step0(amount, 1);`),
				)
			}
		},
	})
	const files = [
		'src/app.ts',
		'contracts/Shop.sol',
		'contracts/Ledger.sol',
		'contracts/ILedger.sol',
		'contracts/lib/Fees.sol',
	]
	const file = Object.fromEntries(files.map((name) => [path.basename(name), path.join(root, name)]))
	const text = Object.fromEntries(files.map((name) => [path.basename(name), read(root, name)]))
	const app = file['app.ts']
	const shop = file['Shop.sol']
	const result = { subject: subject.name, scale }

	const begun = performance.now()
	const started = await attempt(() => subject.start(root))
	if (started?.failed || !subject.alive()) {
		subject.stop()
		return { ...result, started: false, reason: started?.failed ?? 'exited' }
	}
	subject.open(app, text['app.ts'])
	subject.open(shop, text['Shop.sol'])
	const ready = await attempt(() => subject.definition(app, positionOf(text['app.ts'], 'shop = Shop', 0, 8)))
	result.started = subject.alive()
	result.readyMs = Math.round(performance.now() - begun)
	if (ready?.failed) result.reason = ready.failed

	// 1. Navigation on valid code.
	const inApp = (needle, delta) => positionOf(text['app.ts'], needle, 0, delta)
	const inShop = (needle, delta) => positionOf(text['Shop.sol'], needle, 0, delta)
	const expectOne = (found, expected) =>
		found?.failed
			? found.failed
			: found.length === 1 && key(found[0]) === expected
				? 'correct'
				: found.map(key).join(' ') || 'nothing'
	const creditAt = `Shop.sol:${inShop('function credit', 0).line + 1}:14`
	const baseCreditAt = `Ledger.sol:${positionOf(text['Ledger.sol'], 'function credit').line + 1}:14`
	result.tsToSolidity = expectOne(await attempt(() => subject.definition(app, inApp('write.credit', 7))), creditAt)
	result.solidityToSolidity = expectOne(
		await attempt(() => subject.definition(shop, inShop('super.credit', 7))),
		baseCreditAt,
	)
	const expected = []
	for (const [name, content] of Object.entries(text)) {
		for (const match of content.matchAll(/\bcredit\b/g)) {
			const before = content.slice(0, match.index)
			expected.push(
				key({ file: name, line: before.split('\n').length - 1, character: match.index - before.lastIndexOf('\n') - 1 }),
			)
		}
	}
	const references = await attempt(() => subject.references(shop, inShop('function credit', 9)))
	const listed = new Set(references?.failed ? [] : references.map(key))
	result.references = `${expected.filter((item) => listed.has(item)).length}/${expected.length} found, ${[...listed].filter((item) => !expected.includes(item)).length} wrong`

	// 2. Rename across languages from the TypeScript call, judged by solc.
	const renameStart = performance.now()
	const edits = await attempt(() => subject.rename(app, inApp('write.credit', 7), 'deposit'))
	const renameMs = performance.now() - renameStart
	if (!edits || edits.failed) result.rename = edits?.failed ?? 'not offered'
	else {
		const texts = new Map(Object.entries(file).map(([name, full]) => [full, text[name]]))
		if (scale)
			for (let i = 0; i < scale; i++)
				texts.set(path.join(root, `contracts/modules/Module${i}.sol`), read(root, `contracts/modules/Module${i}.sol`))
		for (const { file: target, edits: list } of edits) {
			const positions = createPositions(texts.get(target))
			const plain = list.map(({ range }) => ({
				s: positions.offset(range.start),
				e: positions.offset(range.end),
				newText: 'deposit',
			}))
			texts.set(target, applyEdits(texts.get(target), plain))
		}
		const verdict = compiles(root, texts)
		result.rename = verdict.ok ? `compiles, ${Math.round(renameMs)} ms` : `BREAKS THE PROJECT: ${verdict.errors[0]}`
	}

	// 3. Representative edit: an unsaved signature change that solc accepts must reach the TypeScript caller.
	const clean = text['Shop.sol']
	const withParameter = (n) =>
		clean.replace('Fees.Schedule calldata fee) external', `Fees.Schedule calldata fee, uint256 tip${n}) external`)
	const isTypeError = (messages) => messages.some((message) => message.includes('is not assignable'))
	const latencies = []
	for (let i = 0; i < rounds; i++) {
		if (!subject.alive()) break
		const elapsed = await attempt(() =>
			subject.waitForErrors(app, isTypeError, TIMEOUT, () => subject.edit(shop, withParameter(i))),
		)
		if (!elapsed || elapsed.failed) break
		latencies.push(elapsed)
		const cleared = await attempt(() =>
			subject.waitForErrors(
				app,
				(m) => !m.length,
				TIMEOUT,
				() => subject.edit(shop, clean),
			),
		)
		if (!cleared || cleared.failed) {
			result.stuck = true
			break
		}
	}
	result.callerErrorMs = summary(latencies)

	// 4. Negative control: a body edit that keeps the ABI must not produce caller errors.
	const quiet = clean.replace('id = orders.length;', 'id = orders.length + 0;')
	const noise = await attempt(() =>
		subject.waitForErrors(
			app,
			(m) => m.length > 0,
			1_000,
			() => subject.edit(shop, quiet),
		),
	)
	result.falseCallerErrorOnBodyEdit = Boolean(noise && !noise.failed)

	// 5. Adverse: the same signature change while another body is unfinished.
	if (subject.alive()) {
		const broken = withParameter('Late').replace(
			'uint256 fee = order.price.cut(order.fee);',
			'uint256 fee = order.price.',
		)
		const elapsed = await attempt(() =>
			subject.waitForErrors(app, isTypeError, TIMEOUT / 2, () => subject.edit(shop, broken)),
		)
		result.callerErrorWhileBrokenMs = elapsed && !elapsed.failed ? Math.round(elapsed) : 'never'
	}

	// 6. Adverse: type a new function one character at a time. Ask for definitions after every keystroke.
	if (!subject.alive()) {
		result.diedOnUnfinishedBody = true
		await attempt(() => subject.start(root))
		subject.open(app, text['app.ts'])
		subject.open(shop, clean)
		await attempt(() => subject.definition(app, inApp('write.credit', 7)))
	}
	const anchor = '    function getOrder('
	const typed =
		'    function refund(uint256 id) external onlyOwner {\n        Order storage order = orders[id];\n        credit(order.buyer, order.price);\n    }\n\n'
	const at = clean.indexOf(anchor)
	const typing = {
		keystrokes: 0,
		tsToSolidity: 0,
		solidityToSolidity: 0,
		newCode: 0,
		newCodeAsked: 0,
		slowestMs: 0,
		times: [],
	}
	let falseErrors = 0
	const watch = ({ diagnostics }) => {
		if (diagnostics.some(({ severity }) => severity === 1)) falseErrors++
		return false
	}
	if (subject.client) subject.client.waitForDiagnostics(app, watch, 120_000)
	await attempt(async () => subject.edit(shop, clean))
	await new Promise((resolve) => setTimeout(resolve, 1_500))
	falseErrors = 0
	if (!subject.savesOnEdit) {
		for (let i = 1; i <= typed.length; i++) {
			if (!subject.alive()) break
			const now = clean.slice(0, at) + typed.slice(0, i) + clean.slice(at)
			const start = performance.now()
			subject.edit(shop, now)
			typing.keystrokes++
			const shift = positionOf(now, 'function credit').line + 1
			const fromTs = await attempt(() => subject.definition(app, inApp('write.credit', 7)))
			const fromSolidity = await attempt(() => subject.definition(shop, positionOf(now, 'super.credit', 0, 7)))
			const elapsed = performance.now() - start
			typing.times.push(elapsed)
			if (expectOne(fromTs, `Shop.sol:${shift}:14`) === 'correct') typing.tsToSolidity++
			if (expectOne(fromSolidity, baseCreditAt) === 'correct') typing.solidityToSolidity++
			// Once the new call is on screen, navigating from it is what the developer does next.
			const call = typed.indexOf('credit(')
			if (i > call + 6 && i < typed.lastIndexOf('}')) {
				typing.newCodeAsked++
				const position = createPositions(now).position(at + call + 2)
				const fromNew = await attempt(() => subject.definition(shop, position))
				if (expectOne(fromNew, `Shop.sol:${shift}:14`) === 'correct') typing.newCode++
			}
		}
	}
	const total = typed.length
	result.typing = subject.savesOnEdit
		? 'not applicable: needs a saved file'
		: {
				survivedKeystrokes: subject.alive() ? `${total}/${total}` : `died at ${typing.keystrokes}/${total}`,
				tsToSolidity: `${typing.tsToSolidity}/${total}`,
				solidityToSolidity: `${typing.solidityToSolidity}/${total}`,
				fromUnfinishedCode: `${typing.newCode}/${typing.newCodeAsked || 'none reached'}`,
				falseCallerErrors: falseErrors,
				answerMs: summary(typing.times),
			}
	result.aliveAtEnd = subject.alive()
	subject.stop()
	return result
}

const outdir = mkdtempSync(path.join(process.env.PORT_4229_TMP ?? os.tmpdir(), 'port-4229-build-'))
const shipped = await buildExtensionServer(outdir, { repaired: false })
const repaired = await buildExtensionServer(outdir, { repaired: true })
const subjects = {
	shipped: () => new LspSubject('extension today, as built', [shipped, '--stdio']),
	repaired: () => new LspSubject('extension today, start-up repaired', [repaired, '--stdio']),
	plugin: () => new TsPluginSubject(),
	solc: () => new LspSubject('best on current stack (solc index)', [experimentServer, '--index=solc']),
	live: () => new LspSubject('candidate (live index)', [experimentServer]),
}
console.log(
	`fixture ${fixture}\nnode ${process.version}, ${os.cpus().length} x ${os.cpus()[0].model}, load ${os.loadavg()[0].toFixed(2)}`,
)
const results = []
for (const scale of scales) {
	for (const [name, create] of Object.entries(subjects)) {
		if (only && !only.split(',').includes(name)) continue
		if (scale && name === 'shipped') continue
		const result = await run(create(), scale)
		results.push(result)
		console.log(JSON.stringify(result, null, 1))
	}
}
console.log(`load at end ${os.loadavg()[0].toFixed(2)}`)
if (option('json')) writeFileSync(option('json'), JSON.stringify(results, null, '\t'))
process.exit(0)
