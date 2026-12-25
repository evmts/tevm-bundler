/** The same app and the same edits, on today's plugin and on the experiment. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConfig, createProject, watchApp } from '../lib/watchApp.js'

const template = fileURLToPath(new URL('./app', import.meta.url))
// The plugin that ships today only works when webpack runs inside the project.
const home = process.cwd()

for (const engine of /** @type {const} */ (['current', 'live'])) {
	const directory = await createProject(`demo-${engine}`, template)
	process.chdir(directory)
	const watcher = await watchApp(createConfig(directory, engine, `./entry-${engine}.js`))
	const first = await watcher.nextBuild(0)
	if (first.hasErrors()) throw new Error(first.toString('errors-only'))
	await watcher.settle()
	let page = watcher.load()
	/** @type {any[]} */
	const events = []
	const open = async () => {
		page = watcher.load()
		const app = await page.start()
		page.connectLiveChain?.(app.chain, { onSwap: (e) => events.push(e), onRefuse: (e) => events.push(e) })
		return app
	}
	let app = await open()
	await app.deposit(1000n)
	await app.deposit(1000n)
	console.log(`\n${engine}: two deposits of 1000, total is ${await app.read('total')}`)

	const fees = join(directory, 'contracts/Fees.sol')
	const vault = join(directory, 'contracts/Vault.s.sol')
	const steps = [
		['raise the fee in an imported library', fees, (s) => s.replace('/ 100', '/ 10')],
		[
			'append a variable and a function',
			vault,
			(s) =>
				s
					.replace('uint256 public immutable cap;', 'uint256 public immutable cap;\n    uint256 public visits;')
					.replace('function deposit', 'function visit() external { visits++; }\n\n    function deposit'),
		],
		[
			'insert a variable before existing ones',
			vault,
			(s) => s.replace('uint256 public total;', 'uint256 public epoch;\n    uint256 public total;'),
		],
	]
	for (const [title, file, change] of steps) {
		const source = await readFile(file, 'utf8')
		const result = await watcher.edit(file, change(source), page)
		await page.settled?.()
		const event = events.pop()
		console.log(`  ${title}: ${result.outcome}${event ? ` (${event.status})` : ''} in ${result.ms.toFixed(0)} ms`)
		for (const reason of event?.reasons ?? []) console.log(`    ${reason}`)
		if (result.outcome === 'reload') app = await open()
		const total = await app.read('total')
		const credited = await app.deposit(1000n)
		console.log(`    total ${total}, cap ${await app.read('cap')}, a new deposit of 1000 credits ${credited}`)
	}
	await watcher.close()
	process.chdir(home)
}
