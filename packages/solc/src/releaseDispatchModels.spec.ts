import { expect, it, vi } from 'vitest'
import { createSolc, releases } from './index.js'

const backend = vi.hoisted(() => ({
	version: undefined as unknown,
	compile: () => 'bundled',
	loadRemoteVersion: vi.fn((id: string, done: (error: null, value: unknown) => void) => {
		done(null, { compile: () => id })
	}),
}))
vi.mock('solc', () => ({ default: backend }))

it('only a callable exact version selects the bundled backend for every supported release', async () => {
	const versions = Object.keys(releases) as (keyof typeof releases)[]
	expect(versions.length).toBeGreaterThan(1)
	for (const version of versions) {
		const id = releases[version]
		const suffix = id.slice(1)
		const exact = `${suffix}.Emscripten.clang`
		const cases: [unknown, boolean][] = [
			[undefined, false],
			[null, false],
			[exact, false],
			[() => undefined, false],
			[() => suffix, false],
			[() => `${suffix}0.Emscripten.clang`, false],
			[() => exact, true],
		]
		let downloaded = false
		for (const [metadata, local] of cases) {
			backend.version = metadata
			backend.loadRemoteVersion.mockClear()
			const compiler = await createSolc(version)
			expect(compiler.compile('{}'), version).toBe(local ? 'bundled' : id)
			expect(backend.loadRemoteVersion).toHaveBeenCalledTimes(local || downloaded ? 0 : 1)
			downloaded ||= !local
		}
	}
})
