// Breaks and repairs an imported contract while esbuild watches.
//   node demo/watch.mjs              this experiment
//   node demo/watch.mjs maintained   the maintained plugin
import { setTimeout as sleep } from 'node:timers/promises'
import { liveSolidity } from '../src/index.mjs'
import { createProject, entrySource, esbuild, esbuildOptions, loadMaintained, sol, write } from '../test/helpers.mjs'

const root = createProject({
	'c/Owned.sol': sol('contract Owned { address public owner; }'),
	'c/Counter.sol': sol('import "./Owned.sol"; contract Counter is Owned { uint256 public count; }'),
	'src/app.js': entrySource(['../c/Counter.sol']),
})
process.chdir(root)
console.warn = () => {}
console.error = () => {}

const maintained = process.argv[2] === 'maintained'
const context = await esbuild.context({
	...esbuildOptions(root),
	plugins: [
		maintained ? (await loadMaintained())() : liveSolidity(),
		{
			name: 'print',
			setup: (build) =>
				build.onEnd(async ({ errors, outputFiles }) => {
					const messages = await esbuild.formatMessages(errors.slice(0, 1), { kind: 'error', color: false })
					console.log(
						errors.length
							? messages.join('').slice(0, 600)
							: `built: ${outputFiles[0].text.match(/function \w+\(\)[^"]*/g)}`,
					)
				}),
		},
	],
})
await context.watch()
await sleep(4000)
for (const [step, body] of [
	['break Owned.sol', 'contract Owned { address public owner = "nobody"; }'],
	['repair Owned.sol and rename its getter', 'contract Owned { address public admin; }'],
]) {
	console.log(`\n--- ${step}`)
	write(root, { 'c/Owned.sol': sol(body) })
	await sleep(4000)
}
await context.dispose()
