import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fao } from './fao.js'
import { adapter, type NativeResult, native } from './testing-utils.adapter.js'

const root = process.cwd()
const id = join(root, 'Badge.sol')
const importer = join(root, 'entry.ts')
const args = { importer, path: './Badge.sol', namespace: 'file', resolveDir: root, kind: 'import-statement' }
const file: NativeResult = { path: id, namespace: 'file', external: false, errors: [] }
const suffixes = ['.ts', '.js', '.mjs', '.cjs', '.d.ts']
// Bit positions reflect the documented preference, not the probe order observed in tests.
const chosen = (mask: number) =>
	mask & 1 ? `${id}.ts` : mask & 2 ? `${id}.js` : mask & 4 ? `${id}.mjs` : mask & 8 ? `${id}.cjs` : null
afterEach(() => {
	vi.restoreAllMocks()
})

it('all 32 runtime and declaration subsets agree across hostless, alias and native adapter paths', async () => {
	const active = new Set<string>()
	vi.spyOn(fao, 'existsSync').mockImplementation((p) => active.has(p))
	const host = adapter('vite')
	const direct = adapter('rspack')
	const build = native(async () => file)
	for (let mask = 0; mask < 32; mask++) {
		active.clear()
		for (const [i, suffix] of suffixes.entries()) if (mask & (1 << i)) active.add(id + suffix)
		const expected = chosen(mask)
		expect(direct.loadInclude(id), String(mask)).toBe(expected === null)
		expect(await direct.resolveId.call({}, args.path, importer)).toBe(expected)
		expect(await host.resolveId.call({ resolve: async () => ({ id }) }, '@ui/Badge.sol', importer)).toBe(expected)
		expect((await build.sidecar.invoke(args))?.path ?? null).toBe(expected)
	}
})
it('every one-bit edit of the 32 sidecar inventories is observed by an existing adapter', async () => {
	let mask = 0
	vi.spyOn(fao, 'existsSync').mockImplementation((p) =>
		suffixes.some((suffix, index) => p === id + suffix && Boolean(mask & (1 << index))),
	)
	const plugin = adapter('webpack')
	for (let start = 0; start < 32; start++) {
		for (let bit = 0; bit < 5; bit++) {
			mask = start
			expect(await plugin.resolveId.call({}, id)).toBe(chosen(start))
			mask ^= 1 << bit
			expect(await plugin.resolveId.call({}, id)).toBe(chosen(mask))
		}
	}
})
it('all 32 native result states agree with the eligible-file decision table', async () => {
	let response = file
	let present = false
	const hooks = native(async () => response)
	vi.spyOn(fao, 'existsSync').mockImplementation((p) => present && p === `${id}.js`)
	for (let bits = 0; bits < 32; bits++) {
		present = Boolean(bits & 1)
		response = {
			path: bits & 2 ? id : `${id}.js`,
			errors: bits & 4 ? [{}] : [],
			namespace: bits & 8 ? 'virtual' : 'file',
			external: Boolean(bits & 16),
		}
		expect(await hooks.sidecar.invoke(args), String(bits)).toEqual(bits === 3 ? { path: `${id}.js` } : undefined)
	}
})
it('both contract entry spellings have matching host and native decisions for six importer classes', async () => {
	const dirs: [string, boolean][] = [
		['', true],
		[importer, false],
		['src/index.ts', false],
		[`${root}-docs/index.ts`, true],
		[`${root}-docs/node_modules/ui/index.ts`, false],
		[`${root}-docs/node_modules_copy/index.ts`, true],
	]
	const plugin = adapter('rollup')
	const host = { resolve: async () => ({ id: 'project-package' }) }
	const build = native(async () => file)
	for (const path of ['tevm/contract', '@tevm/contract']) {
		for (const [from, eligible] of dirs) {
			expect(await plugin.resolveId.call(host, path, from)).toEqual(eligible ? { id: 'project-package' } : null)
			expect(await build.contract.invoke({ ...args, path, importer: from })).toEqual(eligible ? file : undefined)
		}
	}
})
it('host resolution results control eligibility independently of the absolute input sidecar', async () => {
	const plugin = adapter('rollup')
	for (const path of [id, `${id}.js`, `${id}?raw`]) {
		for (const external of [false, true, 'relative', undefined]) {
			for (const exists of [true, false]) {
				vi.spyOn(fao, 'existsSync').mockImplementation((p) => exists && p === `${id}.ts`)
				const host = { resolve: async () => (external === undefined ? { id: path } : { id: path, external }) }
				expect(await plugin.resolveId.call(host, id, importer)).toBe(
					path === id && !external && exists ? `${id}.ts` : null,
				)
			}
		}
	}
})
