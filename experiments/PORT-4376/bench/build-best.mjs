/** node bench/build-best.mjs <built tevm-bundler checkout> <output file> */
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [repo = '', outfile = ''] = process.argv.slice(2).map((p) => path.resolve(p))
const plugin = `${repo}/packages/unplugin/`
const { build } = createRequire(`${repo}/node_modules/.pnpm/node_modules/`)('esbuild')
const solcVersion = createRequire(plugin)('solc').version()
await build({
	entryPoints: [fileURLToPath(new URL('./best-entry.mjs', import.meta.url))],
	outfile,
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	mainFields: ['module', 'main'],
	minify: true,
	// The original graph imports both eagerly. Neither is needed to answer a .sol import from the disk cache, and the
	// AST library is not needed for .sol imports at all.
	plugins: [
		{
			name: 'no-eager-imports',
			setup: (/** @type {any} */ b) => {
				b.onResolve({ filter: /^solc(-typed-ast)?$/ }, (/** @type {{ path: string }} */ a) => ({
					path: a.path,
					namespace: 'stub',
				}))
				b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = {}' }))
			},
		},
	],
	alias: {
		effect: createRequire(`${repo}/packages/config/`)
			.resolve('effect/package.json')
			.replace(/[\\/]package\.json$/, ''),
	},
	nodePaths: [`${plugin}node_modules`, `${repo}/packages/config/node_modules`],
	define: {
		'process.env.SOLC_VERSION': JSON.stringify(solcVersion),
		'process.env["SOLC_VERSION"]': JSON.stringify(solcVersion),
	},
	banner: {
		js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
	},
	logLevel: 'warning',
})
console.log(`${outfile} for solc ${solcVersion}`)
process.exit(0)
