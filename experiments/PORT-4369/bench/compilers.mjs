/**
 * Whole-program `tsc --noEmit` on a file that imports one contract, for several compilers.
 * Run it with TypeScript 7 as well, because a faster checker narrows the gap.
 *
 *   node bench/compilers.mjs --tsc <path to tsc> [--tsc <another>] [--artifacts file.json] [--rounds 10]
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { generateDeclarations } from '../src/index.js'
import { compileMarket } from '../test/support/artifacts.mjs'
import { loadReference, repository } from '../test/support/dependencies.mjs'

const { values: options } = parseArgs({
	options: {
		tsc: { type: 'string', multiple: true },
		artifacts: { type: 'string' },
		rounds: { type: 'string', default: '10' },
	},
})
if (!options.tsc?.length) throw new Error('Pass at least one --tsc')

const artifacts = options.artifacts ? JSON.parse(readFileSync(options.artifacts, 'utf8')) : compileMarket(true)
const name = /** @type {string} */ (Object.keys(artifacts)[0])
const reader = artifacts[name].abi.find((item) => /view|pure/.test(item.stateMutability)).name
const variants = {
	today: (await loadReference())(artifacts, 'dts', true, '@tevm/contract'),
	ahead: generateDeclarations(artifacts, true, '@tevm/contract'),
	floor: `import type { Contract } from '@tevm/contract'\nexport declare const ${name}: any\nexport type Unused = Contract<'X', readonly []>\n`,
}
const contractTypes = createRequire(path.join(repository, 'packages/unplugin/package.json')).resolve('@tevm/contract')
const root = mkdtempSync(path.join(os.tmpdir(), 'port-4369-tsc-'))
for (const [variant, declarations] of Object.entries(variants)) {
	const directory = path.join(root, variant)
	mkdirSync(directory)
	writeFileSync(path.join(directory, 'Contract.d.ts'), declarations)
	writeFileSync(
		path.join(directory, 'user.ts'),
		`import { ${name} } from './Contract.js'\nexport const used = ${name}.withAddress('0x01').read.${reader}.functionName\n`,
	)
	writeFileSync(
		path.join(directory, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: {
				strict: true,
				noEmit: true,
				skipLibCheck: true,
				module: 'nodenext',
				target: 'es2022',
				lib: ['es2022', 'dom'],
				types: [],
				paths: { '@tevm/contract': [contractTypes.replace(/\.c?js$/, '')] },
			},
			files: ['user.ts'],
		}),
	)
}

const seconds = (text) => Number(/([\d.]+)s/.exec(text)?.[1])
const samples = Object.fromEntries(options.tsc.map((tsc) => [tsc, { today: [], ahead: [], floor: [] }]))
const names = /** @type {const} */ (['today', 'ahead', 'floor'])
for (let round = -1; round < Number(options.rounds); round++) {
	for (const tsc of options.tsc) {
		for (const variant of round % 2 ? names : names.toReversed()) {
			const start = performance.now()
			const { stdout, status } = spawnSync(
				process.execPath,
				[tsc, '-p', path.join(root, variant), '--extendedDiagnostics'],
				{
					encoding: 'utf8',
				},
			)
			const wallMs = performance.now() - start
			if (status !== 0) throw new Error(`${tsc} ${variant}: ${stdout.slice(0, 600)}`)
			const row = (label) => /** @type {string} */ (new RegExp(`^${label}:\\s+(.*)$`, 'm').exec(stdout)?.[1])
			if (round < 0) continue
			samples[tsc][variant].push({
				wallMs,
				checkMs: seconds(row('Check time')) * 1000,
				instantiations: row('Instantiations'),
			})
		}
	}
}
const summary = (values) => {
	const sorted = [...values].sort((a, b) => a - b)
	const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))])
	return `${at(0.5)} [${at(0.1)}-${at(0.9)}]`
}
console.log(`${name}, ${options.rounds} rounds on ${process.platform}-${process.arch}: median ms [p10-p90]`)
for (const tsc of options.tsc) {
	console.log(spawnSync(process.execPath, [tsc, '--version'], { encoding: 'utf8' }).stdout.trim())
	for (const variant of names) {
		const runs = samples[tsc][variant]
		console.log(
			`  ${variant}  check ${summary(runs.map((run) => run.checkMs))}  wall ${summary(runs.map((run) => run.wallMs))}  instantiations ${runs[0].instantiations}`,
		)
	}
}
