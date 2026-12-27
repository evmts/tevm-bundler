import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { flip, runPromise, runSync } from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { moduleFactory } from './index.js'
import type { FileAccessObject } from './types.js'
import { scanSolidityImports } from './utils/scanSolidityImports.js'

const access: FileAccessObject = {
	readFileSync,
	existsSync,
	readFile: (name, encoding) => readFile(name, { encoding }),
	exists: async (name) => existsSync(name),
}
const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
let workspace: string
const id = (name: string) => path.join(workspace, name).replaceAll('\\', '/')
function write(name: string, code: string) {
	const filename = id(name)
	mkdirSync(path.dirname(filename), { recursive: true })
	writeFileSync(filename, code)
	return filename
}
const unit = (name: string, body: string) => write(name, header + body)
const entry = (body: string) => unit('app/src/Main.sol', body)

async function resolveWorkspace(main: string, mappings: Record<string, string> = {}, libs: string[] = []) {
	const text = readFileSync(main, 'utf8')
	const sync = runSync(moduleFactory(main, text, mappings, libs, access, true))
	const graph = await runPromise(moduleFactory(main, text, mappings, libs, access, false))
	expect([...graph]).toEqual([...sync])
	for (const [key, mod] of graph) {
		expect(mod.id).toBe(key)
		expect(mod.rawCode).toBe(readFileSync(key, 'utf8'))
		expect(scanSolidityImports(mod.code ?? '').map((edge) => edge.path)).toEqual(mod.importedIds)
	}
	return graph
}

beforeEach(() => {
	workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'tevm-resolution-')))
})
afterEach(() => {
	rmSync(workspace, { recursive: true, force: true })
})

describe('offline project resolution', () => {
	it('finds a scoped package in the nearest node_modules before workspace copies', async () => {
		const main = entry('import "@demo/token/Token.sol";')
		unit('node_modules/@demo/token/Token.sol', 'contract Outer {}')
		const inner = unit('app/node_modules/@demo/token/Token.sol', 'contract Inner {}')
		const graph = await resolveWorkspace(main)
		expect(graph.get(main)?.importedIds).toEqual([inner])
		expect(graph.size).toBe(2)
	})

	it('resolves a package entry declared in its manifest and follows a relative sibling', async () => {
		const main = entry('import "sol-fixture-package";')
		write('node_modules/sol-fixture-package/package.json', JSON.stringify({ main: 'src/Public.sol' }))
		const api = unit('node_modules/sol-fixture-package/src/Public.sol', 'import "./Detail.sol";')
		const detail = unit('node_modules/sol-fixture-package/src/Detail.sol', 'library Detail {}')
		const graph = await resolveWorkspace(main)
		expect(graph.get(main)?.importedIds).toEqual([api])
		expect(graph.get(api)?.importedIds).toEqual([detail])
	})

	it('honors the configured search order when library directories overlap', async () => {
		const main = entry('import "widgets/Item.sol";')
		const older = unit('old/widgets/Item.sol', 'contract Old {}')
		const newer = unit('new/widgets/Item.sol', 'contract New {}')
		const first = await resolveWorkspace(main, {}, [id('old'), id('new')])
		const second = await resolveWorkspace(main, {}, [id('new'), id('old')])
		expect(first.get(main)?.importedIds).toEqual([older])
		expect(second.get(main)?.importedIds).toEqual([newer])
	})

	it('an explicit package mapping overrides both node_modules and library search', async () => {
		const main = entry('import "widgets/Item.sol";')
		unit('node_modules/widgets/Item.sol', 'contract Installed {}')
		unit('lib/widgets/Item.sol', 'contract Library {}')
		const local = unit('vendor/Item.sol', 'contract Local {}')
		const graph = await resolveWorkspace(main, { 'widgets/': id('vendor') + '/' }, [id('lib')])
		expect(graph.get(main)?.importedIds).toEqual([local])
	})

	it('nested bare imports follow the dependency directory hierarchy', async () => {
		const main = entry('import "tools/Tool.sol";')
		const tool = unit('node_modules/tools/Tool.sol', 'import "detail/Version.sol";')
		unit('node_modules/detail/Version.sol', 'contract Global {}')
		const privateVersion = unit('node_modules/tools/node_modules/detail/Version.sol', 'contract Local {}')
		const graph = await resolveWorkspace(main)
		expect(graph.get(tool)?.importedIds).toEqual([privateVersion])
	})

	it('preserves original aliases and comments when rewriting a non-ASCII project path', async () => {
		const main = entry('import { Unit as U } from /* source */ "vendor/Unit.sol";')
		const target = unit('café 🍵/Unit.sol', 'contract Unit {}')
		const graph = await resolveWorkspace(main, { 'vendor/': id('café 🍵') + '/' })
		expect(graph.get(main)?.importedIds).toEqual([target])
		expect(graph.get(main)?.code).toContain('import { Unit as U } from /* source */')
		expect(graph.get(main)?.code).toContain('\\u00e9')
	})

	it('replays compiler-ready source units without the original mapping table', async () => {
		const main = entry('import "@vendor/Factory.sol";')
		const factory = unit('vendor/Factory.sol', 'import "@shared/Base.sol";')
		const base = unit('shared/Base.sol', 'contract Base {}')
		const graph = await resolveWorkspace(main, { '@vendor/': id('vendor') + '/', '@shared/': id('shared') + '/' })
		expect(graph.get(factory)?.importedIds).toEqual([base])
		for (const filename of [main, factory, base]) {
			const code = graph.get(filename)?.code
			if (!code) throw new Error('Missing compiled fixture: ' + filename)
			writeFileSync(filename, code)
		}
		const replayed = await resolveWorkspace(main)
		for (const [filename, mod] of graph) {
			expect(replayed.get(filename)?.code).toBe(mod.code)
			expect(replayed.get(filename)?.importedIds).toEqual(mod.importedIds)
		}
	})

	it('a missing third-party package can be added and resolved without restarting the process', async () => {
		const main = entry('import "fixture-missing-sol-lib/Fresh.sol";')
		const source = readFileSync(main, 'utf8')
		const error = await runPromise(flip(moduleFactory(main, source, {}, [], access, false)))
		expect(error._tag).toBe('CouldNotResolveImportError')
		expect(error.message).toContain(main)
		const target = unit('node_modules/fixture-missing-sol-lib/Fresh.sol', 'contract Fresh {}')
		expect((await resolveWorkspace(main)).get(main)?.importedIds).toEqual([target])
	})
})
