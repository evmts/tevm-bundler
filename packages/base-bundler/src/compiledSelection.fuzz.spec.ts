import { resolve } from 'node:path'
import { defaultConfig } from '@tevm/config'
import { runPromise, runSync } from 'effect/Effect'
import solc from 'solc'
import { expect, it } from 'vitest'
import { bundler } from './bundler.js'
import { createCompileFingerprint } from './createCompileFingerprint.js'
import { hasCurrentImports } from './hasCurrentImports.js'
import { resolveCacheKey } from './resolveCacheKey.js'
import { logger, probe, snapshot } from './testing-utils.probe.js'
import { files } from './testing-utils.project.js'

const seed = Number(process.env['TEST_SEED'] ?? 20261227) >>> 0
const rng = (stream: number) => {
	let state = (seed + stream) >>> 0
	return (n: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * n)
	}
}
const samples = (stream: number, check: (pick: (n: number) => number) => void | Promise<void>) => async () => {
	const pick = rng(stream)
	for (let i = 0; i < 40; i++) {
		try {
			await check(pick)
		} catch (cause) {
			throw new Error(`TEST_SEED=${seed} stream=${stream} sample=${i}`, { cause })
		}
	}
}
const compiler = solc as Parameters<typeof createCompileFingerprint>[1]
const absolute = (path: string) => resolve(path).replaceAll('\\', '/')
it(
	'reordering generated remappings preserves the compiled selection',
	samples(1, (pick) => {
		const pairs = Array.from({ length: 2 + pick(10) }, (_, i) => [`pkg${i}/`, `vendor/${pick(20)}/`])
		const config = { ...defaultConfig, remappings: Object.fromEntries(pairs) }
		const other = { ...config, remappings: Object.fromEntries([...pairs].reverse()) }
		const ast = Boolean(pick(2))
		const bytes = Boolean(pick(2))
		expect(createCompileFingerprint(config, compiler, ast, bytes)).toBe(
			createCompileFingerprint(other, compiler, ast, bytes),
		)
	}),
)
it(
	'generated library precedence and glob lists survive serialization exactly',
	samples(2, (pick) => {
		const libs = Array.from({ length: 1 + pick(10) }, () => `lib-${pick(20)}`)
		const jsonAsConst = libs.map((name) => `${name}/*.json`)
		const fp = createCompileFingerprint({ ...defaultConfig, libs, jsonAsConst }, compiler, false, false)
		expect(JSON.parse(fp).config).toMatchObject({ libs, jsonAsConst })
	}),
)
it(
	'one changed remapped target invalidates the identity regardless of its position',
	samples(3, (pick) => {
		const count = 2 + pick(8)
		const remappings = Object.fromEntries(Array.from({ length: count }, (_, i) => [`lib${i}/`, `vendor/${i}/`]))
		const changed = { ...remappings, [`lib${pick(count)}/`]: 'next/' }
		expect(createCompileFingerprint({ ...defaultConfig, remappings }, compiler, false, true)).not.toBe(
			createCompileFingerprint({ ...defaultConfig, remappings: changed }, compiler, false, true),
		)
	}),
)
it(
	'local aliases and their absolute paths converge for generated project layouts',
	samples(4, (pick) => {
		const root = absolute(`project-${pick(20)}`)
		const file = `${Array.from({ length: 1 + pick(4) }, () => `folder ${pick(20)}`).join('/')}/Name${pick(100)}.sol`
		const expected = `${root}/${file}`
		expect(resolveCacheKey(`./${file}`, root)).toBe(expected)
		expect(resolveCacheKey(expected, absolute('other'))).toBe(expected)
	}),
)
it(
	'generated scoped package names are always resolved before lookup',
	samples(5, (pick) => {
		const pkg = `@scope${pick(7)}/package${pick(9)}/File${pick(50)}.sol`
		expect(resolveCacheKey(pkg, absolute('project'))).toBeUndefined()
	}),
)
it(
	'generated local import lists agree in both modes until one target changes',
	samples(6, async (pick) => {
		const id = absolute('project/Entry.sol')
		const names = Array.from({ length: 1 + pick(7) }, (_, i) => `Item${i}_${pick(100)}`)
		const rawCode = names
			.map((name) => (pick(2) ? `import "./${name}.sol";` : `import {${name}} from "./${name}.sol";`))
			.join('\n')
		const importedIds = names.map((name) => absolute(`project/${name}.sol`))
		const graph = { [id]: { id, rawCode, code: null, importedIds } }
		expect(runSync(hasCurrentImports(graph, defaultConfig, true))).toBe(true)
		expect(await runPromise(hasCurrentImports(graph, defaultConfig, false))).toBe(true)
		importedIds[pick(names.length)] = absolute('project/Old.sol')
		expect(runSync(hasCurrentImports(graph, defaultConfig, true))).toBe(false)
		expect(await runPromise(hasCurrentImports(graph, defaultConfig, false))).toBe(false)
	}),
)
it(
	'generated contract collections publish exactly one ESM binding per cached artifact',
	samples(7, async (pick) => {
		const n = 1 + pick(7)
		const value = snapshot(
			...Array.from({ length: n }, () => ({ bytecode: { object: `60${pick(256).toString(16).padStart(2, '0')}` } })),
		)
		const client = bundler(defaultConfig, logger(), files, solc, probe(value), 'tevm/contract')
		const args = ['./Entry.sol', absolute('project'), false, true] as const
		const code = (await client.resolveEsmModule(...args)).code
		expect(client.resolveEsmModuleSync(...args).code).toBe(code)
		expect(Array.from(code.matchAll(/export const (Item\d+) = createContract/g), (m) => m[1])).toEqual(
			Object.keys(value.artifacts),
		)
	}),
)
it(
	'generated creation and runtime objects stay in their respective CommonJS configuration slots',
	samples(8, (pick) => {
		const creation = `60${pick(256).toString(16).padStart(2, '0')}`
		const deployed = `61${pick(65536).toString(16).padStart(4, '0')}`
		const value = snapshot({ bytecode: { object: creation }, deployedBytecode: { object: deployed } })
		const client = bundler(defaultConfig, logger(), files, solc, probe(value), 'tevm/contract')
		const code = client.resolveCjsModuleSync('./Entry.sol', absolute('project'), false, true).code
		const config = code.split('module.exports.Item0')[0]!
		expect(config).toContain(`"bytecode": "0x${creation}"`)
		expect(config).toContain(`"deployedBytecode": "0x${deployed}"`)
	}),
)
