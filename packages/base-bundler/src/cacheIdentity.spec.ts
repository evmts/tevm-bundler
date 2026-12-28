/**
 * A cached module may only be reused when everything that determined it is unchanged: every file in
 * the import graph, the import resolution config, the requested outputs, and the compiler.
 *
 * Uses the real compiler, resolver, runtime generator and file system cache. Expectations come from
 * the Solidity fixtures (function names and literals), never from another bundler run.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig, type ResolvedCompilerConfig } from '@tevm/config'
import solc from 'solc'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bundler } from './bundler.js'

import { createCompileFingerprint } from './createCompileFingerprint.js'

const fao = {
	existsSync,
	readFileSync,
	readFile: (path: string, encoding: BufferEncoding) => readFile(path, { encoding }),
	writeFileSync,
	writeFile,
	statSync,
	stat,
	mkdirSync,
	mkdir,
	exists: (path: string) =>
		access(path).then(
			() => true,
			() => false,
		),
}

type Mode = 'async' | 'sync'
type Outputs = { ast?: boolean; bytecode?: boolean }

let workspace: string
let entry: string

const write = (path: string, body: string) => {
	const file = join(workspace, path)
	mkdirSync(dirname(file), { recursive: true })
	writeFileSync(file, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n${body}\n`)
	return file
}

/** A fresh bundler, as in a new process, over the cache directory shared by the whole test. */
const open = (config: Partial<ResolvedCompilerConfig> = {}, solcVersion = solc.version()) => {
	const cache = createCache('.tevm', fao, workspace)
	const writes: Array<Promise<unknown>> = []
	const errors: unknown[] = []
	let compiles = 0
	const resolved = bundler(
		{ ...defaultConfig, ...config },
		{ info: () => {}, log: () => {}, warn: () => {}, error: (message: unknown) => errors.push(message) } as any,
		fao,
		{
			...solc,
			version: () => solcVersion,
			compile: (input: string) => {
				compiles += 1
				return solc.compile(input)
			},
		} as any,
		{
			...cache,
			// async resolution does not await this write, so keep it to know when the cache is warm
			writeArtifacts: (...args: Parameters<typeof cache.writeArtifacts>) => {
				const pending = cache.writeArtifacts(...args)
				writes.push(pending)
				return pending
			},
		},
		'@tevm/contract',
	)
	return async (
		mode: Mode,
		{ ast = false, bytecode = false }: Outputs = {},
		modulePath = entry,
		basedir = workspace,
	) => {
		const compilesBefore = compiles
		const result =
			mode === 'async'
				? await resolved.resolveCjsModule(modulePath, basedir, ast, bytecode)
				: resolved.resolveCjsModuleSync(modulePath, basedir, ast, bytecode)
		await Promise.all(writes)
		// readCache reports a broken cache through the logger and then recompiles
		expect(errors).toEqual([])
		const module = { exports: {} as Record<string, any> }
		new Function('require', 'module', result.code)(() => ({ createContract: (contract: unknown) => contract }), module)
		return { ...result, contract: module.exports['Entry'], compiled: compiles - compilesBefore }
	}
}

const ID_CONTRACT = 'contract Entry { function id() external pure returns (uint32) { return 0x11223344; } }'

const astOutputs = [
	['AST and bytecode', { ast: true, bytecode: true }],
	['AST alone', { ast: true, bytecode: false }],
] as const

/** Checks public solc output against the fixture, not against another bundler run. */
const expectAstOutputs = (result: { solcInput?: any; solcOutput?: any; asts?: any }, bytecode: boolean) => {
	const { evm, metadata } = result.solcOutput.contracts[entry].Entry
	const source: string = result.solcInput.sources[entry].content
	expect(metadata).toEqual(expect.any(String))
	for (const code of [evm.bytecode, evm.deployedBytecode]) {
		// The first instruction maps to the whole contract definition.
		const [start, length] = code.sourceMap.split(';')[0].split(':').map(Number)
		expect(source.slice(start, start + length)).toBe(ID_CONTRACT)
		if (bytecode) expect(code.object).toContain('11223344')
		else expect(code).not.toHaveProperty('object')
	}
	const parsed = JSON.parse(metadata)
	expect(parsed.settings.compilationTarget).toEqual({ [entry]: 'Entry' })
	expect(parsed.output.abi).toMatchObject([{ name: 'id' }])
	expect(result.asts?.[entry]?.nodeType).toBe('SourceUnit')
}

beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), 'tevm-cache-identity-'))
	entry = join(workspace, 'Entry.sol')
})

afterEach(() => {
	rmSync(workspace, { recursive: true, force: true })
})

// Each case warms the cache through one code path and reads it back through the other.
describe.each([
	['async', 'sync'],
	['sync', 'async'],
] as const)('cache identity, %s write then %s read', (writer, reader) => {
	it.each(astOutputs)('returns source maps and metadata cold and warm with %s', async (_name, outputs) => {
		write('Entry.sol', ID_CONTRACT)

		const cold = await open()(writer, outputs)
		expect(cold.compiled).toBe(1)
		expectAstOutputs(cold, outputs.bytecode)

		for (const mode of [reader, writer]) {
			const warm = await open()(mode, outputs)
			expect(warm.compiled).toBe(0)
			expectAstOutputs(warm, outputs.bytecode)
			expect(warm.solcOutput).toEqual(cold.solcOutput)
			expect(warm.asts).toEqual(cold.asts)
			expect(warm.code).toBe(cold.code)
		}
	})

	it.each([
		['interface', 'interface Entry { function id() external; }'],
		['abstract contract', 'abstract contract Entry { function id() external virtual; }'],
	])('reuses a cached %s when bytecode is requested', async (_name, source) => {
		write('Entry.sol', source)

		const cold = await open()(writer, { bytecode: true })
		expect(cold.compiled).toBe(1)
		// solc emits an empty bytecode string for contracts that cannot be deployed.
		expect(cold.solcOutput?.contracts?.[entry]?.['Entry']).toMatchObject({ evm: { bytecode: { object: '' } } })
		for (const mode of [reader, writer]) {
			expect(await open()(mode, { bytecode: true })).toMatchObject({ compiled: 0, code: cold.code })
		}
	})

	it.each(astOutputs)('rejects a pre-v2 async entry with %s', async (_name, outputs) => {
		write('Entry.sol', ID_CONTRACT)
		const seed = await open()(writer, outputs)
		const cache = createCache('.tevm', fao, workspace)

		// Recreate the old async entry: real solc output for the old selection.
		const solcInput = {
			...seed.solcInput,
			settings: {
				outputSelection: {
					'*': {
						'*': [
							'abi',
							'userdoc',
							...(outputs.bytecode ? ['evm.bytecode.object', 'evm.deployedBytecode.object'] : []),
						],
						'': ['ast'],
					},
				},
			},
		}
		const legacy = {
			...cache.readArtifactsSync(entry),
			solcInput,
			solcOutput: JSON.parse(solc.compile(JSON.stringify(solcInput))),
		}
		expect(legacy.solcOutput.contracts[entry].Entry).not.toHaveProperty('metadata')

		const fingerprint = JSON.parse(createCompileFingerprint(defaultConfig, solc as any, true, outputs.bytecode))
		delete fingerprint.outputSelection.version
		const legacyFingerprint = JSON.stringify(fingerprint)
		cache.writeArtifactsSync(entry, legacy as any, legacyFingerprint)
		// The entry is otherwise valid, so only the fingerprint can reject it.
		expect(cache.readArtifactsSync(entry, legacyFingerprint)).toBeDefined()

		const rebuilt = await open()(reader, outputs)
		expect(rebuilt.compiled).toBe(1)
		expectAstOutputs(rebuilt, outputs.bytecode)

		expect(await open()(writer, outputs)).toMatchObject({ compiled: 0, code: rebuilt.code })
	})

	it('preserves bounded and alternative pragmas through imported code and the cache', async () => {
		const sources = {
			'Entry.sol': 'pragma solidity >=0.8.20 <=0.8.99;\nimport "./Base.sol";\ncontract Entry is Base {}',
			'Base.sol': 'pragma solidity >=0.7.0 <0.8.0 || ^0.8.20;\ncontract Base { function id() external {} }',
		}
		for (const [file, source] of Object.entries(sources)) {
			writeFileSync(join(workspace, file), `// SPDX-License-Identifier: MIT\n${source}\n`)
		}
		const resolve = open()
		const cold = await resolve(writer)
		expect(cold.contract.humanReadableAbi).toEqual(['function id()'])
		for (const [file, source] of Object.entries(sources)) {
			expect(cold.solcInput?.sources[join(workspace, file)]).toMatchObject({
				content: expect.stringContaining(source.slice(0, source.indexOf(';') + 1)),
			})
		}
		expect(await resolve(reader)).toMatchObject({ compiled: 0, code: cold.code })
	})

	it('keeps sibling projects apart when both import the same bare package path', async () => {
		const createProject = (name: string) => {
			write(`${name}/node_modules/dep/Token.sol`, `contract Entry { function from${name}() external {} }`)
			return { basedir: join(workspace, name), humanReadableAbi: [`function from${name}()`] }
		}
		const a = createProject('A')
		const b = createProject('B')
		const resolve = open()
		const load = (mode: Mode, basedir: string) => resolve(mode, {}, 'dep/Token.sol', basedir)

		// Cold: B must compile its own dependency even though A already cached the same import string.
		expect(await load(writer, a.basedir)).toMatchObject({
			compiled: 1,
			contract: { humanReadableAbi: a.humanReadableAbi },
		})
		expect(await load(reader, b.basedir)).toMatchObject({
			compiled: 1,
			contract: { humanReadableAbi: b.humanReadableAbi },
		})

		// Warm: both entries coexist and are readable through either code path without compiling.
		for (const mode of [reader, writer]) {
			for (const { basedir, humanReadableAbi } of [a, b]) {
				expect(await load(mode, basedir)).toMatchObject({ compiled: 0, contract: { humanReadableAbi } })
			}
		}
	})

	it('resolves a newly installed nearer dependency even when the outer copy still exists', async () => {
		write('node_modules/dep/Token.sol', 'contract Entry { function outer() external {} }')
		const basedir = join(workspace, 'app')
		mkdirSync(basedir)
		const resolve = open()
		const before = await resolve(writer, {}, 'dep/Token.sol', basedir)
		expect(before.contract.humanReadableAbi).toEqual(['function outer()'])
		write('app/node_modules/dep/Token.sol', 'contract Entry { function inner() external {} }')
		const after = await resolve(reader, {}, 'dep/Token.sol', basedir)
		expect(after.contract.humanReadableAbi).toEqual(['function inner()'])
		expect(after.compiled).toBe(1)
		expect(await resolve(writer, {}, 'dep/Token.sol', basedir)).toMatchObject({ compiled: 0, code: after.code })
	})
	it('recompiles an unchanged entry when only a transitive import changes', async () => {
		write('Entry.sol', 'import "./Middle.sol";\ncontract Entry is Middle {}')
		write('Middle.sol', 'import "./lib/Leaf.sol";\ncontract Middle is Leaf {}')
		const leafBody = (literal: string) =>
			`contract Leaf { function id() external pure returns (uint32) { return ${literal}; } }`
		// A whole second, because utimes cannot restore the sub-millisecond part of a natural mtime.
		const mtime = new Date('2024-01-01T00:00:00Z')
		const writeLeaf = (literal: string) => {
			const leaf = write('lib/Leaf.sol', leafBody(literal))
			utimesSync(leaf, mtime, mtime)
			const { mtimeMs, size } = statSync(leaf)
			return { mtimeMs, size }
		}
		const stamp = writeLeaf('0x11223344')
		const resolve = open()

		const before = await resolve(writer, { bytecode: true })
		expect(before.contract.deployedBytecode).toContain('11223344')
		expect(await resolve(reader, { bytecode: true })).toMatchObject({ compiled: 0, code: before.code })

		// Same ABI, same byte length and same mtime: only the content of the leaf tells them apart.
		expect(writeLeaf('0x55667788')).toEqual(stamp)

		const after = await resolve(reader, { bytecode: true })
		expect(after.compiled).toBe(1)
		expect(after.contract.deployedBytecode).toContain('55667788')
		expect(after.contract.deployedBytecode).not.toContain('11223344')
		expect(await resolve(writer, { bytecode: true })).toMatchObject({ compiled: 0, code: after.code })
	})

	it('recompiles unchanged sources when a remapping points at another dependency', async () => {
		write('Entry.sol', 'import "@dep/Token.sol";\ncontract Entry is Token {}')
		write('v1/Token.sol', 'contract Token { function fromV1() external {} }')
		write('v2/Token.sol', 'contract Token { function fromV2() external {} }')
		const remappings = (version: string) => ({
			'@dep/': `${join(workspace, version)}/`,
			'@unused/': `${join(workspace, 'unused')}/`,
		})

		const v1 = await open({ remappings: remappings('v1') })(writer)
		expect(v1.contract.humanReadableAbi).toEqual(['function fromV1()'])

		const v2 = await open({ remappings: remappings('v2') })(reader)
		expect(v2.contract.humanReadableAbi).toEqual(['function fromV2()'])

		// The longest prefix wins whatever the key order is, so reordering keys must stay a cache hit.
		const reordered = Object.fromEntries(Object.entries(remappings('v2')).reverse())
		expect(await open({ remappings: reordered })(writer)).toMatchObject({ compiled: 0, code: v2.code })
	})

	it('recompiles unchanged sources when the library search order changes', async () => {
		write('Entry.sol', 'import "dep/Token.sol";\ncontract Entry is Token {}')
		const first = dirname(dirname(write('first/dep/Token.sol', 'contract Token { function fromFirst() external {} }')))
		const second = dirname(
			dirname(write('second/dep/Token.sol', 'contract Token { function fromSecond() external {} }')),
		)

		const before = await open({ libs: [first, second] })(writer)
		expect(before.contract.humanReadableAbi).toEqual(['function fromFirst()'])

		// Unlike remapping keys, the order of libs is significant.
		const after = await open({ libs: [second, first] })(reader)
		expect(after.contract.humanReadableAbi).toEqual(['function fromSecond()'])
	})

	it('picks up a newly available earlier library without changing the search order', async () => {
		write('Entry.sol', 'import "dep/Token.sol";\ncontract Entry is Token {}')
		const config = { libs: [join(workspace, 'first'), join(workspace, 'second')] }
		write('second/dep/Token.sol', 'contract Token { function fromSecond() external {} }')
		const before = await open(config)(writer)
		expect(before.contract.humanReadableAbi).toEqual(['function fromSecond()'])
		expect(await open(config)(reader)).toMatchObject({ compiled: 0, code: before.code })

		// Every source tracked by the cache is still present and unchanged.
		const first = write('first/dep/Token.sol', 'contract Token { function fromFirst() external {} }')
		const after = await open(config)(reader)
		expect(after.compiled).toBe(1)
		expect(after.contract.humanReadableAbi).toEqual(['function fromFirst()'])
		expect(after.modules[entry]?.importedIds).toEqual([first])
		expect(await open(config)(writer)).toMatchObject({ compiled: 0, code: after.code })
	})

	it('checks transitive package imports relative to the importing module', async () => {
		write('Entry.sol', 'import "./sub/Base.sol";\ncontract Entry is Base {}')
		const base = write('sub/Base.sol', 'import "dep/Token.sol";\ncontract Base is Token {}')
		write('node_modules/dep/Token.sol', 'contract Token { function outer() external {} }')
		const before = await open()(writer)
		expect(before.contract.humanReadableAbi).toEqual(['function outer()'])

		const inner = write('sub/node_modules/dep/Token.sol', 'contract Token { function inner() external {} }')
		const after = await open()(reader)
		expect(after.compiled).toBe(1)
		expect(after.contract.humanReadableAbi).toEqual(['function inner()'])
		expect(after.modules[base]?.importedIds).toEqual([inner])
		expect(await open()(writer)).toMatchObject({ compiled: 0, code: after.code })
	})

	it('reports an unresolved import even when the previous package entry still exists', async () => {
		write('Entry.sol', 'import "dep";\ncontract Entry is Token {}')
		write('node_modules/dep/Token.sol', 'contract Token { function fromPackage() external {} }')
		const manifest = join(workspace, 'node_modules/dep/package.json')
		writeFileSync(manifest, JSON.stringify({ main: 'Token.sol' }))
		expect((await open()(writer)).contract.humanReadableAbi).toEqual(['function fromPackage()'])

		rmSync(manifest)
		await expect(open()(reader)).rejects.toThrow('Could not resolve import dep')
	})

	it('returns exactly the requested outputs when the cache was warmed with different ones', async () => {
		write('Entry.sol', 'contract Entry { function id() external pure returns (uint32) { return 0x11223344; } }')
		const resolve = open()

		const abiOnly = await resolve(writer)
		expect(abiOnly.contract).not.toHaveProperty('bytecode')
		expect(abiOnly.asts).toBeUndefined()

		const full = await resolve(reader, { ast: true, bytecode: true })
		expect(full.contract.deployedBytecode).toContain('11223344')
		expect(full.asts?.[entry]?.nodeType).toBe('SourceUnit')

		// Narrowing the request must not leak the AST and bytecode of the richer entry.
		const narrowed = await resolve(writer)
		expect(narrowed.contract).toEqual(abiOnly.contract)
		expect(narrowed.asts).toBeUndefined()
		expect(Object.keys(narrowed.solcOutput?.contracts?.[entry]?.['Entry'] ?? {}).sort()).toEqual(['abi', 'userdoc'])
	})

	it('recompiles unchanged sources when the compiler version changes', async () => {
		write('Entry.sol', 'contract Entry { function id() external {} }')

		expect((await open({}, '0.8.24+commit.e11b9ed9')(writer)).compiled).toBe(1)
		const upgraded = open({}, '0.8.25+commit.b61c2a91')
		expect((await upgraded(reader)).compiled).toBe(1)
		expect((await upgraded(writer)).compiled).toBe(0)
	})
})
