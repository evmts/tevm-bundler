import { existsSync, readFileSync } from 'node:fs'
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flip, runPromise, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { moduleFactory } from './moduleFactory.js'
import type { FileAccessObject } from './types.js'

const fao: FileAccessObject = {
	existsSync: existsSync,
	readFile: readFile,
	readFileSync: readFileSync,
	exists: async (file: string) => {
		try {
			await access(file)
			return true
		} catch (_e) {
			return false
		}
	},
}

class Fixture {
	constructor(public readonly name: string) {}
	dir = () => join(__dirname, 'fixtures', this.name)
	entrypoint = () => join(this.dir(), 'Contract.sol')
	rawCode = () => readFileSync(this.entrypoint(), 'utf8')
	remappings = () => {
		if (existsSync(join(this.dir(), 'remappings.json'))) {
			return JSON.parse(readFileSync(join(this.dir(), 'remappings.json'), 'utf8'))
		}
		return {}
	}
	libs = () => {
		if (existsSync(join(this.dir(), 'lib'))) {
			return [join(this.dir(), 'lib')]
		}
		return []
	}
}
const fixtures = {
	basic: new Fixture('basic'),
	withlib: new Fixture('withlib'),
	withremappings: new Fixture('withremappings'),
	noimports: new Fixture('noimports'),
	circular: new Fixture('circular'),
	unusualpaths: new Fixture('unusualpaths'),
	multilevel: new Fixture('multilevel'),
	withcomments: new Fixture('withcomments'),
	differentpragma: new Fixture('differentpragma'),
}

const absolutePathToNormalize = join(__dirname, '..', '..', '..')

describe('moduleFactory', () => {
	const cases: Array<Array<keyof typeof fixtures>> = [
		['basic'],
		['withlib'],
		['withremappings'],
		['noimports'],
		// ['circular'],
		['unusualpaths'],
		['multilevel'],
		['withcomments'],
		['differentpragma'],
	]

	it.each(cases)('should resolve correctly for case %s', async (testCase: keyof typeof fixtures) => {
		let runSyncronously = true
		let modules = await runPromise(
			moduleFactory(
				fixtures[testCase].entrypoint(),
				fixtures[testCase].rawCode(),
				fixtures[testCase].remappings(),
				fixtures[testCase].libs(),
				fao,
				runSyncronously,
			),
		)
		expect([...modules.keys()].map((key) => key.replace(absolutePathToNormalize, ''))).toMatchSnapshot()
		expect(
			JSON.stringify(modules.get(fixtures[testCase].entrypoint()), null, 2).replaceAll(absolutePathToNormalize, ''),
		).toMatchSnapshot()
		runSyncronously = false
		modules = await runPromise(
			moduleFactory(
				fixtures[testCase].entrypoint(),
				fixtures[testCase].rawCode(),
				fixtures[testCase].remappings(),
				fixtures[testCase].libs(),
				fao,
				runSyncronously,
			),
		)
		expect([...modules.keys()].map((key) => key.replace(absolutePathToNormalize, ''))).toMatchSnapshot()
		expect(
			JSON.stringify(modules.get(fixtures[testCase].entrypoint()), null, 2).replaceAll(absolutePathToNormalize, ''),
		).toMatchSnapshot()
	})

	it.each([true, false])('distinguishes missing local and absolute imports (sync %s)', async (sync) => {
		const dir = await mkdtemp(join(tmpdir(), 'tevm-missing-import-'))
		try {
			const entry = join(dir, 'Entry.sol')
			const absolute = join(dir, 'Missing.sol').replaceAll('\\', '/')
			for (const [path, tag] of [
				['./Missing.sol', 'ReadFileError'],
				[absolute, 'CouldNotResolveImportError'],
			] as const) {
				const source = `pragma solidity ^0.8.17;\nimport "${path}";\n`
				const failure = flip(moduleFactory(entry, source, {}, [], fao, sync))
				const error = sync ? runSync(failure) : await runPromise(failure)
				expect(error._tag).toBe(tag)
				expect(error.message).toContain('Missing.sol')
			}
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	it.each([true, false])('should resolve and read an absolute import from disk (sync %s)', async (sync) => {
		// Use the real path so the expected ID holds where the temporary directory is a symlink, as on macOS.
		const dir = await realpath(await mkdtemp(join(tmpdir(), 'tevm-resolutions-')))
		try {
			const entry = join(dir, 'Contract.sol')
			const dependency = join(dir, 'Dependency.sol').replaceAll('\\', '/')
			const dependencyCode = 'pragma solidity ^0.8.17;\n\ncontract Dependency {}\n'
			const entryCode = `pragma solidity ^0.8.17;\n\nimport "${dependency}";\n\ncontract Main {}\n`
			await writeFile(dependency, dependencyCode)

			const modules = await runPromise(moduleFactory(entry, entryCode, {}, [], fao, sync))

			expect([...modules.keys()]).toEqual([entry, dependency])
			expect(modules.get(entry)?.importedIds).toEqual([dependency])
			expect(modules.get(dependency)).toEqual({
				id: dependency,
				rawCode: dependencyCode,
				code: dependencyCode,
				importedIds: [],
			})
		} finally {
			await rm(dir, { recursive: true, force: true })
		}
	})

	it('should keep the original pragma when rewriting imports in the basic fixture', async () => {
		const basicFixture = new Fixture('basic')

		const modules = await runPromise(
			moduleFactory(
				basicFixture.entrypoint(),
				basicFixture.rawCode(),
				basicFixture.remappings(),
				basicFixture.libs(),
				fao,
				false,
			),
		)

		const mainModule = modules.get(basicFixture.entrypoint())
		expect(mainModule?.code).not.toBe(mainModule?.rawCode)
		expect(mainModule?.code).toContain('pragma solidity >0.8.16;')
	})
})

it.each([true, false])('retains the supplied entry ID for back edges (sync %s)', async (sync) => {
	const dir = join(__dirname, 'fixtures', 'circular')
	const entry = `${dir}/nested/../ContractA.sol`
	const other = join(dir, 'ContractB.sol').replaceAll('\\', '/')
	const graph = await runPromise(
		moduleFactory(entry, readFileSync(join(dir, 'ContractA.sol'), 'utf8'), {}, [], fao, sync),
	)
	expect(graph.size).toBe(2)
	expect(graph.get(entry)?.importedIds).toEqual([other])
	expect(graph.get(other)?.importedIds).toEqual([entry])
	expect(graph.get(other)?.code).toContain(JSON.stringify(entry))
})
