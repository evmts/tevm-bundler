/** Shows what an editor displays for contracts/Market.sol with today's declarations and with these. */

import { generateDeclarations } from './src/index.js'
import { compileMarket } from './test/support/artifacts.mjs'
import { loadReference, ts } from './test/support/dependencies.mjs'
import { openEditor } from './test/support/typescript.mjs'

const artifacts = compileMarket(true)
const source = `import { Market } from './Contract.sol'
Market.write.buy(1n, '0x00')
Market.deploy('0x00', 250)
Market.write.fill([{ maker: '0x00', offered: [{ token: '0x00', amount: 1n }], expiry: 1 }])
Market.write.fill(['not an order'])
`
const variants = {
	"today's declarations": (await loadReference())(artifacts, 'dts', true, '@tevm/contract'),
	'ahead-of-time declarations': generateDeclarations(artifacts, true, '@tevm/contract'),
}
const oneLine = (text) => text.replace(/\s+/g, ' ').slice(0, 170)

for (const [name, declarations] of Object.entries(variants)) {
	const { service, user } = openEditor(declarations, source)
	const call = source.indexOf('.buy(') + 1
	const help = service.getSignatureHelpItems(user, call + 4, undefined)?.items ?? []
	const hover = service.getQuickInfoAtPosition(user, call)
	const problems = service.getSemanticDiagnostics(user)
	console.log(`\n${name}`)
	for (const item of help) {
		const parameters = item.parameters.map((parameter) => ts.displayPartsToString(parameter.displayParts)).join(', ')
		console.log(`  buy( shows     ${oneLine(parameters)}`)
	}
	console.log(`  hover on buy   ${oneLine(ts.displayPartsToString(hover?.documentation)) || '(no documentation)'}`)
	console.log(`  errors         ${problems.length ? '' : 'none'}`)
	for (const { start, messageText } of problems) {
		const line = source.slice(0, start).split('\n').length
		console.log(`    line ${line}: ${oneLine(ts.flattenDiagnosticMessageText(messageText, ' '))}`)
	}
}
