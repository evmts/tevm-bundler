/**
 * End-to-end test of the bundler pipeline with nothing mocked except `process.cwd()`:
 *
 *   project on disk -> config (tsconfig + remappings.txt) -> import resolution
 *   -> solc -> runtime codegen -> file system cache -> executable ES module
 *
 * The generated module is written to disk and imported, so the test proves the output
 * runs against the real `@tevm/contract`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { tevmUnplugin } from './tevmUnplugin.js'

const packageDirectory = fileURLToPath(new URL('..', import.meta.url))

const files = {
	'tsconfig.json': JSON.stringify({ compilerOptions: { plugins: [{ name: '@tevm/ts-plugin' }] } }),
	'remappings.txt': '@utils/=vendor/utils/\n',
	'vendor/utils/Math.sol': `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
library Math {
	function add(uint256 a, uint256 b) internal pure returns (uint256) { return a + b; }
}
`,
	'contracts/Owned.sol': `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Owned {
	address public owner;
	event OwnerChanged(address indexed previous, address indexed next);
	constructor() { owner = msg.sender; }
}
`,
	'contracts/Counter.s.sol': `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Math} from "@utils/Math.sol";
import "./Owned.sol";
/// @notice Counts things
contract Counter is Owned {
	uint256 public count;
	/// @notice Adds to the count
	function increment(uint256 by) external returns (uint256) {
		count = Math.add(count, by);
		return count;
	}
}
`,
	'contracts/Token.sol': `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Token {
	function balanceOf(address who) external pure returns (uint256) { return who == address(0) ? 0 : 1; }
}
`,
	'contracts/Sidecar.sol': 'contract Sidecar {}',
	'contracts/Sidecar.sol.ts': 'export const Sidecar = {}',
	'contracts/Broken.sol': 'pragma solidity ^0.8.20;\ncontract Broken { function (',
}

describe('bundler pipeline e2e', { timeout: 120_000 }, () => {
	let project: string

	const startPlugin = async () => {
		const plugin = (tevmUnplugin as any)({})
		const context = { addWatchFile: vi.fn() }
		await plugin.buildStart.call(context)
		return { plugin, context, load: (id: string): Promise<string> => plugin.load.call(context, id) }
	}

	const importGenerated = async (name: string, code: string) => {
		const out = join(project, 'out', name)
		mkdirSync(dirname(out), { recursive: true })
		writeFileSync(out, code)
		return import(/* @vite-ignore */ pathToFileURL(out).href)
	}

	beforeAll(() => {
		// The project lives under this package so the generated module resolves `@tevm/contract`.
		// `tmp/` is ignored by git and biome.
		const parent = join(packageDirectory, 'tmp')
		mkdirSync(parent, { recursive: true })
		project = mkdtempSync(join(parent, 'e2e-'))
		for (const [file, content] of Object.entries(files)) {
			mkdirSync(dirname(join(project, file)), { recursive: true })
			writeFileSync(join(project, file), content)
		}
		vi.spyOn(process, 'cwd').mockReturnValue(project)
	})

	afterAll(() => {
		vi.restoreAllMocks()
		rmSync(project, { recursive: true, force: true })
	})

	const inProject = async (sources: Record<string, string>, run: (root: string) => Promise<void>) => {
		const root = mkdtempSync(join(project, 'remappings-only-'))
		for (const [file, content] of Object.entries(sources)) {
			mkdirSync(dirname(join(root, file)), { recursive: true })
			writeFileSync(join(root, file), content)
		}
		const cwd = vi.mocked(process.cwd).mockReturnValue(root)
		try {
			await run(root)
		} finally {
			cwd.mockReturnValue(project)
		}
	}

	it('compiles remapped imports when remappings.txt is the only config', async () => {
		const sources = Object.fromEntries(Object.entries(files).filter(([name]) => name !== 'tsconfig.json'))
		await inProject(sources, async (root) => {
			const { context, load } = await startPlugin()
			const code = await load(join(root, 'contracts/Counter.s.sol'))
			const { Counter } = await importGenerated('RemappingsOnly.mjs', code)

			expect(Counter.write.increment(2n)).toMatchObject({ functionName: 'increment', args: [2n] })
			expect(Counter.bytecode).toMatch(/^0x[0-9a-f]+$/)
			expect(context.addWatchFile).toHaveBeenCalledWith(join(root, 'vendor/utils/Math.sol'))
		})
	})

	it('fails the build when the only config is a malformed remappings.txt', async () => {
		await inProject({ 'remappings.txt': 'not-a-remapping\n' }, async () => {
			await expect(startPlugin()).rejects.toThrow('InvalidRemappingsError')
		})
	})

	it('compiles a script with relative and remapped imports into a runnable contract module', async () => {
		const { plugin, context, load } = await startPlugin()
		const id = join(project, 'contracts/Counter.s.sol')
		expect(plugin.loadInclude(id)).toBe(true)

		const code = await load(id)
		const { Counter } = await importGenerated('Counter.mjs', code)

		expect(Counter.name).toBe('Counter')
		expect(Counter.humanReadableAbi).toEqual(
			expect.arrayContaining([
				'function count() view returns (uint256)',
				'function increment(uint256 by) returns (uint256)',
				'function owner() view returns (address)',
				'event OwnerChanged(address indexed previous, address indexed next)',
			]),
		)
		// `.s.sol` files include bytecode
		expect(Counter.bytecode).toMatch(/^0x[0-9a-f]+$/)
		expect(Counter.deployedBytecode).toMatch(/^0x[0-9a-f]+$/)

		// action creators produced by the real @tevm/contract
		expect(Counter.read.count()).toMatchObject({ functionName: 'count', abi: expect.any(Array) })
		expect(Counter.write.increment(2n)).toMatchObject({ functionName: 'increment', args: [2n] })
		const address = `0x${'11'.repeat(20)}` as const
		expect(Counter.withAddress(address).read.owner()).toMatchObject({ functionName: 'owner', to: address })

		// every project file in the import graph is watched, including the remapped library
		const watched = context.addWatchFile.mock.calls.map(([file]) => file).sort()
		expect(watched).toEqual(
			['contracts/Counter.s.sol', 'contracts/Owned.sol', 'vendor/utils/Math.sol'].map((file) => join(project, file)),
		)
	})

	it('omits bytecode for plain .sol files', async () => {
		const { load } = await startPlugin()
		const code = await load(join(project, 'contracts/Token.sol'))
		const { Token } = await importGenerated('Token.mjs', code)
		expect(Token.humanReadableAbi).toEqual(['function balanceOf(address who) pure returns (uint256)'])
		expect(Token.bytecode).toBeUndefined()
		expect(code).not.toMatch(/bytecode/)
	})

	it('writes the cache on a cold build and a new build reuses it without compiling', async () => {
		const { default: solc } = await import('solc')
		const compile = vi.spyOn(solc, 'compile')
		const id = join(project, 'contracts/Owned.sol')

		const cold = await (await startPlugin()).load(id)
		expect(compile).toHaveBeenCalledTimes(1)
		// The cache writes metadata after the artifacts. Wait for the complete entry.
		const metadataPath = join(project, '.tevm', 'contracts', 'Owned.sol', 'metadata.json')
		await vi.waitFor(() => expect(JSON.parse(readFileSync(metadataPath, 'utf8'))).toHaveProperty('artifactsHash'), {
			timeout: 5_000,
		})

		// a second build starts from a fresh plugin and resolves from the cache on disk
		const warm = await (await startPlugin()).load(id)
		expect(warm).toBe(cold)
		expect(compile).toHaveBeenCalledTimes(1)
		compile.mockRestore()
	})

	it('skips Solidity files that have a hand-written runtime sidecar', async () => {
		const { plugin } = await startPlugin()
		expect(plugin.loadInclude(join(project, 'contracts/Sidecar.sol'))).toBe(false)
		expect(plugin.loadInclude(join(project, 'contracts/Counter.ts'))).toBe(false)
	})

	it('redirects an import with a runtime sidecar to that sidecar', async () => {
		const importer = join(project, 'contracts/entry.ts')
		const sidecar = join(project, 'contracts/Sidecar.sol.ts')
		const webpack = (tevmUnplugin as any)({}, { framework: 'webpack' })

		// webpack and Rspack contexts have no `resolve`, so relative and absolute specifiers are resolved directly
		expect(await webpack.resolveId.call({}, './Sidecar.sol', importer)).toBe(sidecar)
		expect(await webpack.resolveId.call({}, join(project, 'contracts/Sidecar.sol'), undefined)).toBe(sidecar)
		expect(await webpack.resolveId.call({}, './Token.sol', importer)).toBeNull()
		expect(await webpack.resolveId.call({}, './Sidecar.sol?raw', importer)).toBeNull()
		expect(await webpack.resolveId.call({}, 'contracts/Sidecar.sol', importer)).toBeNull()

		// Rollup and Vite contexts resolve aliases and packages first
		const vite = (tevmUnplugin as any)({}, { framework: 'vite' })
		const resolve = vi.fn().mockResolvedValue({ id: join(project, 'contracts/Sidecar.sol'), external: false })
		expect(await vite.resolveId.call({ resolve }, '@contracts/Sidecar.sol', importer, { isEntry: false })).toBe(sidecar)
		expect(resolve).toHaveBeenCalledWith('@contracts/Sidecar.sol', importer, { isEntry: false, skipSelf: true })
		resolve.mockResolvedValue({ id: sidecar, external: false })
		expect(await vite.resolveId.call({ resolve }, './Sidecar.sol', importer)).toBeNull()
		resolve.mockResolvedValue({ id: join(project, 'contracts/Sidecar.sol'), external: true })
		expect(await vite.resolveId.call({ resolve }, './Sidecar.sol', importer)).toBeNull()
		resolve.mockResolvedValue(null)
		expect(await vite.resolveId.call({ resolve }, './Sidecar.sol', importer)).toBeNull()
	})

	it('lets a .sol.d.ts declaration keep the import on the Solidity file', async () => {
		writeFileSync(join(project, 'contracts/Token.sol.d.ts'), 'export {}')
		const plugin = (tevmUnplugin as any)({}, { framework: 'webpack' })
		expect(await plugin.resolveId.call({}, './Token.sol', join(project, 'contracts/entry.ts'))).toBeNull()
	})

	it('redirects sidecar imports in the default esbuild namespace', async () => {
		const plugin = (tevmUnplugin as any)({}, { framework: 'esbuild' })
		const importer = join(project, 'contracts/entry.ts')
		// unplugin would put a path returned from `resolveId` in its own namespace, where esbuild cannot load it
		expect(await plugin.resolveId.call({}, './Sidecar.sol', importer)).toBeNull()

		const onResolve = vi.fn()
		const resolve = vi.fn()
		plugin.esbuild.setup({ onResolve, resolve })
		const [{ filter }, callback] = onResolve.mock.calls[0] as any
		expect(filter.test('./Sidecar.sol')).toBe(true)
		expect(filter.test('./Sidecar.sol.ts')).toBe(false)

		const args = { path: './Sidecar.sol', importer, namespace: 'file', resolveDir: join(project, 'contracts') }
		const resolved = { path: join(project, 'contracts/Sidecar.sol'), namespace: 'file', external: false, errors: [] }
		resolve.mockResolvedValue(resolved)
		expect(await callback(args)).toEqual({ path: join(project, 'contracts/Sidecar.sol.ts') })
		// the nested resolve must not re-enter the callback
		expect(await callback({ ...args, pluginData: resolve.mock.calls[0]?.[1].pluginData })).toBeUndefined()
		expect(resolve).toHaveBeenCalledTimes(1)

		resolve.mockResolvedValue({ ...resolved, path: join(project, 'contracts/Token.sol') })
		expect(await callback(args)).toBeUndefined()
		resolve.mockResolvedValue({ ...resolved, external: true })
		expect(await callback(args)).toBeUndefined()
		resolve.mockResolvedValue({ ...resolved, errors: [{ text: 'not found' }] })
		expect(await callback(args)).toBeUndefined()
	})

	it('redirects only the two contract entry points from sibling projects', async () => {
		const plugin = (tevmUnplugin as any)({}, { framework: 'rollup' })
		const sibling = `${project}-shared/Token.sol`
		const resolve = vi.fn().mockResolvedValue({ id: '/app/runtime.mjs', external: false })
		for (const id of ['@tevm/contract', 'tevm/contract']) {
			expect(await plugin.resolveId.call({ resolve }, id, sibling, { isEntry: false })).toEqual({
				id: '/app/runtime.mjs',
				external: false,
			})
			expect(resolve).toHaveBeenCalledWith(id, join(project, 'package.json'), { isEntry: false, skipSelf: true })
		}

		expect(await plugin.resolveId.call({ resolve }, '@tevm/contract', join(project, 'Token.sol'))).toBeNull()
		expect(
			await plugin.resolveId.call({ resolve }, '@tevm/contract', join(sibling, 'node_modules', 'dep', 'Token.sol')),
		).toBeNull()
		expect(resolve).toHaveBeenCalledTimes(2)
		resolve.mockResolvedValue(null)
		expect(await plugin.resolveId.call({ resolve }, '@tevm/contract', sibling)).toContain('contract')
	})

	it.each(['@tevm/contract-next-142', '@tevm/contract/package.json', 'tevm/contract/helpers'])(
		'leaves %s to the host',
		async (id) => {
			const plugin = (tevmUnplugin as any)({}, { framework: 'rollup' })
			expect(await plugin.resolveId.call({}, id, join(dirname(project), 'other', 'Token.sol'))).toBeNull()
		},
	)

	it('preserves esbuild resolution conditions and external dependencies on sibling imports', async () => {
		const plugin = (tevmUnplugin as any)({}, { framework: 'esbuild' })
		const onResolve = vi.fn()
		const resolve = vi.fn()
		plugin.esbuild.setup({ onResolve, resolve })
		const [{ filter }, callback] = onResolve.mock.calls.find(([options]) => options.filter.test('tevm/contract')) as any
		expect(filter.test('@tevm/contract')).toBe(true)
		expect(filter.test('@tevm/contract-next-142')).toBe(false)
		const args = {
			path: '@tevm/contract',
			importer: `${project}-shared/Token.sol`,
			kind: 'import-statement',
			namespace: 'file',
			resolveDir: `${project}-shared`,
		}
		expect(await plugin.resolveId.call({}, args.path, args.importer)).toBeNull()
		const module = { path: join(project, 'runtime.mjs'), namespace: 'file', external: false, errors: [] }
		resolve.mockResolvedValue(module)
		expect(await callback(args)).toEqual(module)
		expect(resolve).toHaveBeenCalledWith(args.path, expect.objectContaining({ kind: args.kind, resolveDir: project }))
		expect(await callback({ ...args, pluginData: resolve.mock.calls[0]?.[1].pluginData })).toBeUndefined()
		expect(await callback({ ...args, importer: join(project, 'Token.sol') })).toBeUndefined()
		expect(resolve).toHaveBeenCalledTimes(1)
		resolve.mockResolvedValue({ ...module, external: true })
		expect(await callback({ ...args, path: 'tevm/contract' })).toMatchObject({ external: true })
		resolve.mockResolvedValue({ errors: [{ text: 'not installed in project' }] })
		expect(await callback(args)).toBeUndefined()
	})

	it('registers imported sources even when their first compilation fails', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		try {
			await inProject(
				{
					'tevm.config.json': '{}',
					'Box.sol': 'pragma solidity ^0.8.20; import "./Base.sol"; contract Box is Base {}',
					'Base.sol': 'pragma solidity ^0.8.20; contract Base { function (',
					'Other.sol': 'pragma solidity ^0.8.20; contract Other {uint public value;}',
				},
				async (root) => {
					const { plugin, load, context } = await startPlugin()
					const other = { addWatchFile: vi.fn() }
					await Promise.all([
						expect(load(join(root, 'Box.sol'))).rejects.toThrow('Compilation failed'),
						expect(plugin.load.call(other, join(root, 'Other.sol'))).resolves.toContain('Other'),
					])
					expect(context.addWatchFile).toHaveBeenCalledWith(join(root, 'Base.sol'))
					expect(context.addWatchFile).not.toHaveBeenCalledWith(join(root, 'Other.sol'))
					expect(other.addWatchFile.mock.calls).toEqual([[join(root, 'Other.sol')]])
				},
			)
		} finally {
			error.mockRestore()
		}
	})

	it('fails the build on a Solidity compile error', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		const { load } = await startPlugin()
		await expect(load(join(project, 'contracts/Broken.sol'))).rejects.toThrow('Compilation failed')
		expect(JSON.stringify(error.mock.calls)).toContain('ParserError')
		error.mockRestore()
	})
})
