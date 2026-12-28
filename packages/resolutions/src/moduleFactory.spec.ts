import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPromise } from 'effect/Effect'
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

	it.each([true, false])('names the import that cannot be resolved (sync %s)', async (sync) => {
		const missing = new Fixture('nonexistent')
		await expect(
			runPromise(moduleFactory(missing.entrypoint(), missing.rawCode(), {}, missing.libs(), fao, sync)),
		).rejects.toThrow('Could not resolve import @non-existent-package/contracts/Token.sol')
	})

	it.each([true, false])('reads absolute imports into the graph (sync %s)', async (sync) => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tevm-graph-')))
		try {
			const entry = join(dir, 'src/Entry.sol')
			const target = join(dir, 'other/Target.sol')
			mkdirSync(join(dir, 'other'))
			writeFileSync(target, 'pragma solidity ^0.8.17;\ncontract Target {}')
			const source = `pragma solidity ^0.8.17;\nimport "${target}";\ncontract Entry is Target {}`

			const modules = await runPromise(moduleFactory(entry, source, {}, [], fao, sync))

			expect([...modules.keys()]).toEqual([entry, target])
			expect(modules.get(entry)?.importedIds).toEqual([target])
			expect(modules.get(target)?.rawCode).toContain('contract Target {}')
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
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
