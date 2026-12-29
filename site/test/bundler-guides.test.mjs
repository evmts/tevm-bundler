import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const guide = (name) => readFileSync(new URL(`../src/pages/guides/${name}.mdx`, import.meta.url), 'utf8')

const codeBlock = (source, label) => {
	const start = source.indexOf(`[${label}]\n`)
	assert.notEqual(start, -1, `missing code block: ${label}`)
	const end = source.indexOf('\n```', start)
	assert.notEqual(end, -1, `unterminated code block: ${label}`)
	return source.slice(start, end)
}

const requiredPackages = {
	rollup: [
		'@tevm/rollup-plugin',
		'@tevm/ts-plugin',
		'@tevm/contract',
		'rollup',
		'@rollup/plugin-node-resolve',
		'rollup-plugin-esbuild',
		'esbuild',
		'viem@2.46.0',
	],
	vite: [
		'@tevm/vite-plugin',
		'@tevm/ts-plugin',
		'@tevm/contract',
		'vite',
		'@vitejs/plugin-react',
		'vitest',
		'react',
		'react-dom',
		'viem@2.46.0',
		'tevm@1.0.0-next.149',
	],
	webpack: [
		'@tevm/webpack-plugin',
		'@tevm/ts-plugin',
		'@tevm/contract',
		'webpack',
		'webpack-cli',
		'ts-loader',
		'typescript',
		'tevm@1.0.0-next.149',
		'viem@2.46.0',
	],
}

for (const [name, packages] of Object.entries(requiredPackages)) {
	test(`${name} guide installs every package its example uses`, () => {
		const installed = new Set(
			guide(name)
				.split('\n')
				.filter((line) => line.startsWith('npm install '))
				.flatMap((line) => line.split(' ').slice(2)),
		)
		assert.deepEqual(
			packages.filter((pkg) => !installed.has(pkg)),
			[],
		)
	})
}

test('both webpack configs transpile TypeScript without type-checking', () => {
	const source = guide('webpack')
	for (const label of ['webpack.config.js', 'webpack.config.mjs']) {
		assert.match(codeBlock(source, label), /loader: 'ts-loader',[\s\S]*transpileOnly: true/)
	}
})

test('Next.js instructions do not rely on tsc loading the ts-plugin', () => {
	const source = guide('webpack')
	assert.doesNotMatch(source, /where the Tevm ts-plugin is loaded/)
	assert.match(source, /next build --webpack/)
})

test('Vite SSR example transforms the contracts package', () => {
	const source = guide('vite')
	const ssr = source.slice(source.indexOf('## SSR and pre-bundling'))
	assert.match(ssr, /noExternal: \['@my-org\/contracts'\]/)
})

test('Rollup config transforms TypeScript', () => {
	assert.match(codeBlock(guide('rollup'), 'rollup.config.ts'), /plugins: \[.*esbuild\(\)/)
})

test('Next.js uses the generator shipped with the installed plugin', () => {
	const source = guide('webpack')
	assert.match(source, /npx tevm-gen \. 'src\/\*\*\/\*\.sol'/)
	assert.doesNotMatch(source, /the `tevm` CLI's codegen/)
})

test('declaration-only sidecars leave Solidity compilation enabled', () => {
	for (const name of ['webpack', 'rollup']) {
		const source = guide(name).replace(/\s+/g, ' ')
		assert.match(
			source,
			/declaration-only `[^`]*\.sol\.d\.ts` supplies types and leaves (Solidity )?compilation enabled/,
		)
	}
})

test('memory client guides explain the overrides before installation', () => {
	for (const name of ['webpack', 'vite']) {
		const source = guide(name)
		const setup = source.indexOf('/getting-started#optional-local-execution')
		assert.ok(setup >= 0 && setup < source.indexOf('npm install'))
	}
})
