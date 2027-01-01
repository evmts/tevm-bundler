// Runs one arm of the comparison once, in its own process: node arm.mjs TASK ARM OUTFILE [PIPELINE]
// TASK is `bundle` (esbuild over app/main.mjs) or `gen` (write a .sol.ts beside every contract).
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { improvedPlugin, createResolver } from './improved-plugin.mjs'

const [task, arm, outfile, pipeline] = process.argv.slice(2)
const cwd = process.cwd()
const packages = process.env.PORT_PACKAGES
// The original pipeline prints every solc warning in full. No arm should be timed on that.
if (arm === 'original') Object.assign(console, { log() {}, warn() {} })

if (task === 'gen' && arm === 'original') {
	// tevm-gen calls `compile` on the namespace of `solc`, which Node leaves without named exports,
	// so on Node it stops with "solc.compile is not a function". Supply the names and change nothing else.
	const real = createRequire(`${packages}/ts-plugin/package.json`).resolve('solc')
	const source = `import solc from ${JSON.stringify(pathToFileURL(real).href)}
		export const { compile, version } = solc; export default solc`
	const url = `data:text/javascript,${encodeURIComponent(source)}`
	registerHooks({
		resolve: (id, context, next) =>
			id === 'solc' && context.parentURL?.includes('/ts-plugin/') ? { url, shortCircuit: true } : next(id, context),
	})
	process.argv = [process.argv[0], 'tevm-gen', cwd]
	await import(pathToFileURL(`${packages}/ts-plugin/dist/bin/tevm-gen.js`).href)
} else if (task === 'gen') {
	const resolve = await createResolver(pipeline, cwd)
	const write = async (file) => writeFileSync(join(cwd, `${file}.ts`), (await resolve(`./${file}`, 'Ts', true)).code)
	await Promise.all(globSync('src/**/*.sol', { cwd }).map(write))
} else {
	const plugins = {
		original: async () =>
			(await import(pathToFileURL(`${packages}/esbuild/dist/index.js`).href)).esbuildPluginTevm({}),
		improved: () => improvedPlugin(pipeline),
		tevmc: async () =>
			(await import('../plugin/index.mjs')).esbuildPluginTevmc({ executable: process.env.TEVMC, quiet: true }),
		// Contracts already compiled: what esbuild and @tevm/contract cost whatever the compiler is.
		floor: () => ({
			name: 'floor',
			setup: (build) =>
				build.onLoad({ filter: /\.sol$/ }, ({ path }) => ({
					contents: readFileSync(join(process.env.PORT_FLOOR, path.slice(cwd.length + 1).replaceAll('/', '+'))),
					resolveDir: cwd,
				})),
		}),
	}
	const { build } = createRequire(`${cwd}/package.json`)('esbuild')
	await build({
		entryPoints: ['app/main.mjs'],
		bundle: true,
		format: 'cjs',
		platform: 'node',
		outfile,
		plugins: [await plugins[arm]()],
		logLevel: 'error',
	})
}
