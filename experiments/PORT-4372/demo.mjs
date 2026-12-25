/**
 * What a developer sees in an editor for `contracts/Exchange.sol`, today and with this experiment.
 *
 *   BASELINE_NODE=... node demo.mjs
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import ts from 'typescript'
import { compile, loadBaseline, PACKAGE, resolved, root } from './support/fixtures.mjs'
import { check } from './support/project.mjs'

const contracts = compile('Exchange.sol')
const baseline = loadBaseline()
const generators = {
	'Today (@tevm/runtime-rs)': (kind) => baseline(contracts, kind, false),
	'Resolved (this experiment)': (kind) => resolved(contracts, kind, false, PACKAGE),
}
const text = `import { Exchange } from './c'
Exchange.write.fill(order, 1n)
Exchange.read.quote([[order]], '0x01020304')
type Address = Parameters<typeof Exchange.read.filled>[0]
declare const order: { maker: Address; legs: { token: Address; amount: bigint }[]; expiry: number; side: number }
`

for (const [title, generate] of Object.entries(generators)) {
	console.log(`\n=== ${title} ===`)
	const files = { 'c.d.ts': generate('dts'), 'use.ts': text }
	const { program, diagnostics } = check(files, ['use.ts'])
	const checker = program.getTypeChecker()
	const file = program.getSourceFiles().find(({ fileName }) => fileName.endsWith('use.ts'))
	const call = file.statements[1].expression
	const signature = checker.getResolvedSignature(call)
	console.log('hover on Exchange.write.fill:')
	console.log(
		`  (${signature
			.getParameters()
			.map((p) => `${p.name}: …`)
			.join(', ')})`,
	)
	const docs = ts.displayPartsToString(
		checker.getSymbolAtLocation(call.expression.name).getDocumentationComment(checker),
	)
	console.log(docs === '' ? '  no documentation' : docs.replace(/^/gm, '  '))
	console.log('quote() called with one order where Solidity wants two:')
	const wrong = diagnostics.find(({ line }) => line === 2)
	console.log(`  ${wrong ? wrong.message.split('\n').pop().trim() : 'accepted by TypeScript'}`)
	const module = { exports: {} }
	try {
		const require = createRequire(path.join(root, 'demo.mjs'))
		new Function('module', 'require', generate('cjs'))(module, require)
		const { args } = module.exports.Exchange.write.report('0x0000000000000000000000000000000000000001', 'reason')
		console.log(`import, then Exchange.write.report(maker, 'reason'):\n  ${JSON.stringify(args)}`)
	} catch (error) {
		console.log(`import of the generated module:\n  throws ${error.name}: ${error.message.split('\n')[0]}`)
	}
}
