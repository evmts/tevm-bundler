/**
 * Bundles today's pipeline and TypeScript plugin from this repository's source, unmodified, so
 * that the benchmark compares against the code at this commit and not a published build.
 *
 *   node bench/build-baseline.mjs --repo <tevm-bundler> --modules <node_modules>
 *
 * Writes `<modules>/.solmap-baseline/{pipeline,ts-plugin}.cjs`, next to the dependencies they load.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { option, root } from './lib.mjs'

const repo = resolve(option('--repo') ?? join(root, '..', '..'))
const modules = resolve(option('--modules') ?? join(repo, 'node_modules'))
const { build } = createRequire(join(modules, 'x.js'))('esbuild')
const packages = join(repo, 'packages')

const alias = Object.fromEntries(
	['base-bundler', 'bundler-cache', 'compiler', 'config', 'effect', 'resolutions', 'runtime', 'solc'].map((name) => {
		const entry = ['index.js', 'index.ts'].map((file) => join(packages, name, 'src', file)).find(existsSync)
		return [`@tevm/${name}`, entry]
	}),
)
const options = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	mainFields: ['module', 'main'],
	nodePaths: [modules],
	alias,
	external: ['typescript', 'typescript/*', 'solc'],
	logLevel: 'error',
	define: { 'import.meta.url': '__importMetaUrl' },
	banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
}
const outdir = join(modules, '.solmap-baseline')
await build({
	...options,
	entryPoints: { 'ts-plugin': join(packages, 'ts-plugin/src/index.ts') },
	outdir,
	outExtension: { '.js': '.cjs' },
})
await build({
	...options,
	stdin: {
		contents: `export { bundler } from '@tevm/base-bundler'
export { createCache } from '@tevm/bundler-cache'
export { resolveArtifactsSync } from '@tevm/compiler'
export { generateRuntime } from '@tevm/runtime'
export { runSync } from 'effect/Effect'`,
		resolveDir: modules,
	},
	outfile: join(outdir, 'pipeline.cjs'),
})
console.log(outdir)
