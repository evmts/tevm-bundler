// bun bench/import.js: what importing one .sol file costs in a fresh Bun process, original vs candidate.
import { cpSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const plugins = {
	'original bunPluginTevm': `import { bunPluginTevm } from '${resolve(root, '../../packages/bun/dist/index.js')}'; const p = bunPluginTevm({})`,
	'candidate nativeSolidity': `import { nativeSolidity } from '${root}/src/plugin.js'; const p = nativeSolidity()`,
}
const ROUNDS = 7
for (const [name, setup] of Object.entries(plugins)) {
	const cold = []
	const warm = []
	for (let i = 0; i < ROUNDS; i++) {
		const dir = mkdtempSync(join(tmpdir(), 'port-4145-import-'))
		cpSync(join(root, 'fixtures/Kitchen.sol'), join(dir, 'Kitchen.s.sol'))
		symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'))
		await Bun.write(
			join(dir, 'run.js'),
			`import { plugin } from 'bun'; ${setup}; await plugin(p); const t = performance.now(); await import('./Kitchen.s.sol'); await Bun.write('time', String(performance.now() - t))`,
		)
		// The first process compiles; the second finds the on-disk cache.
		for (const list of [cold, warm]) {
			const run = Bun.spawnSync([process.execPath, 'run.js'], { cwd: dir, stdout: 'ignore', stderr: 'pipe' })
			if (run.exitCode) throw new Error(run.stderr.toString())
			list.push(Number(await Bun.file(join(dir, 'time')).text()))
		}
	}
	const show = (list) => {
		const s = list.sort((a, b) => a - b)
		return `median ${s[ROUNDS >> 1].toFixed(0)} ms (${s[0].toFixed(0)}-${s[ROUNDS - 1].toFixed(0)})`
	}
	console.log(`${name.padEnd(26)} cold cache ${show(cold)}, warm cache ${show(warm)}`)
}
