import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createProject } from './bench/setup.mjs'
import { SolidityIndex } from './src/index.mjs'
import { Workspace } from './src/workspace.mjs'

/** Five steps of one editing session on the fixture. Run: node experiments/PORT-4229/demo.mjs */
const root = createProject()
const file = (name) => path.join(root, name)
const app = file('src/app.ts')
const shop = file('contracts/Shop.sol')
const workspace = new Workspace({ root, Index: SolidityIndex })
const clean = readFileSync(shop, 'utf8')
const typescript = readFileSync(app, 'utf8')
const show = (name, offset) => {
	const before = workspace.text(name).slice(0, offset).split('\n')
	return `${path.relative(root, name)}:${before.length}:${before.at(-1).length + 1}`
}

console.log('1. TypeScript errors at start:', workspace.tsDiagnostics(app).length)

const call = typescript.indexOf('write.credit') + 7
const [definition] = workspace.definition(app, call)
console.log(`2. ${show(app, call)} shop.write.credit is defined at ${show(definition.file, definition.s)}`)

workspace.setText(
	shop,
	clean
		.replace('calldata fee) external', 'calldata fee, uint256 tip) external')
		.replace('order.price.cut(order.fee);', 'order.price.cut(order.fee'),
)
console.log('3. unsaved edit: new parameter on placeOrder, settle() left unfinished')
for (const { message } of workspace.index.unit(shop).errors) console.log(`   Solidity: ${message}`)
for (const { s, message } of workspace.tsDiagnostics(app))
	console.log(`   ${show(app, s)} ${message.split('\n').at(-1).trim()}`)
workspace.setText(shop, clean)

const edits = workspace.rename(app, call, 'deposit')
console.log(
	'4. rename credit to deposit:',
	[...edits].map(([name, list]) => `${path.basename(name)} ${list.length}`).join(', '),
)

try {
	workspace.rename(app, call, 'settle')
} catch (error) {
	console.log(`5. rename credit to settle: refused, ${error.message}`)
}
