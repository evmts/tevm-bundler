/**
 * One measurement in a fresh process: node bench/cell.mjs <arm> <file> [edits] [project directory]
 *
 * Arms: `solc` is today's pipeline, `solar` is that pipeline with Solar's WebAssembly build in place
 * of solc, and `interfaces` is this experiment. The time to import the repository pipeline is left
 * out of `load` and `first`, because it runs from unbundled source here and would flatter the
 * experiment. Its CPU time and memory are part of `cpu` and `rss`.
 */
import { globSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [arm = '', target = '', edits = '0', project] = process.argv.slice(2)
const file = resolve(target)
/** Unsaved text of the target. @type {string | undefined} */
let buffer
const read = (/** @type {string} */ path) =>
	path === file && buffer !== undefined ? buffer : readFileSync(path, 'utf8')

const clock = () => performance.now()
const timed = (/** @type {() => unknown} */ run) => {
	const start = clock()
	run()
	return clock() - start
}

/** @type {(path: string) => string | undefined} */
let generate
const cpuBefore = process.cpuUsage()
const beforeLoad = clock()
let load
if (arm === 'interfaces') {
	const { createSession } = await import('../src/index.mjs')
	const session = createSession({ readFile: read })
	generate = (path) => session.generate(path, 'dts').code
	load = clock() - beforeLoad
} else {
	if (arm === 'solar') process.env.SOLC_MODULE = process.env.SOLAR_SOLJSON
	const require = createRequire(join(process.env.DEPS_DIR ?? fileURLToPath(new URL('..', import.meta.url)), 'noop.js'))
	const compiler = require(process.env.SOLC_MODULE ?? 'solc')
	// Solar starts lazily. A version query does the remaining start-up work.
	compiler.version()
	load = clock() - beforeLoad
	const { compile, emit } = await import('./reference.mjs')
	generate = (path) => emit(compile(compiler, path, { read }).artifacts, 'dts')
}

const original = readFileSync(file, 'utf8')
let bytes = 0
const first = timed(() => {
	bytes = generate(file)?.length ?? 0
})
const edited = Array.from({ length: Number(edits) }, (_, i) => {
	// A changed comment and a new function: enough to defeat any cache keyed on content.
	buffer = `${original.replace(/\}\s*$/, `function edited${i}(uint256 value) external pure returns (uint256) { return value + ${i}; }\n}\n`)}`
	return timed(() => generate(file))
})
buffer = undefined
let modules = 0
const all = project
	? timed(() => {
			for (const name of globSync('**/*.sol', { cwd: project })) {
				const path = resolve(project, name)
				if (!statSync(path).isFile()) continue
				try {
					if (generate(path)) modules++
				} catch {
					// Files that need another compiler version fail in every arm.
				}
			}
		})
	: undefined
const cpu = process.cpuUsage(cpuBefore)
console.log(
	JSON.stringify({
		arm,
		load,
		first,
		edited,
		all,
		modules,
		bytes,
		cpu: (cpu.user + cpu.system) / 1000,
		rss: process.resourceUsage().maxRSS / 1024,
	}),
)
