import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Effect, Logger } from 'effect'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createRequireEffect, fileExists, logAllErrors, parseJson, resolveAsync, resolveSync } from './index.js'
import { project } from './testing-utils.project.js'

let p: ReturnType<typeof project>
beforeEach(() => {
	p = project()
})
afterEach(() => {
	p.remove()
})

const run = (id: string) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const path = yield* resolveAsync(id, { basedir: p.root, extensions: ['.jsonc', '.json'] })
			const exists = yield* fileExists(path)
			if (!exists) throw new Error('resolved file disappeared')
			return yield* parseJson(readFileSync(path, 'utf8'))
		}),
	)
it('loads a real project configuration with comments and a nested trailing comma', async () => {
	p.put('config.jsonc', '{// tooling\n"compilerOptions":{"plugins":[{"name":"tevm"},],}}')
	expect(await run('./config')).toEqual({ compilerOptions: { plugins: [{ name: 'tevm' }] } })
})
it('a closer extension becomes visible without a process restart', async () => {
	p.put('profile.json', '{"source":"fallback"}')
	expect(await run('./profile')).toEqual({ source: 'fallback' })
	p.put('profile.jsonc', '{"source":"editor",}')
	expect(await run('./profile')).toEqual({ source: 'editor' })
})
it('removing a preferred config restores the fallback for an already used path', async () => {
	p.put('entry.json', 'true')
	const path = p.put('entry.jsonc', 'false')
	expect(await run('./entry')).toBe(false)
	rmSync(path)
	expect(await run('./entry')).toBe(true)
})
it('opens a dependency through its manifest, then resolves the file relative to that dependency', async () => {
	p.put('node_modules/inline/package.json', '{"main":"build/settings.json"}')
	p.put('node_modules/inline/build/settings.json', '{"key":"value"}')
	expect(await run('inline')).toEqual({ key: 'value' })
})
it('a rejected configuration can be edited and loaded on the next request', async () => {
	p.put('entry.jsonc', '{"enabled":}')
	await expect(run('./entry')).rejects.toThrow(/Failed to parse/)
	p.put('entry.jsonc', '{"enabled":false}')
	expect(await run('./entry')).toEqual({ enabled: false })
})
it('uses only the matching project when loading the same selector concurrently', async () => {
	const other = project()
	try {
		p.put('project.json', '1')
		other.put('project.json', '2')
		const roots = [p.root, other.root]
		const result = await Effect.runPromise(
			Effect.forEach(
				roots,
				(basedir) =>
					Effect.gen(function* () {
						const filename = yield* resolveAsync('./project.json', { basedir })
						const load = yield* createRequireEffect(join(basedir, 'cli.cjs'))
						return yield* load(filename)
					}),
				{ concurrency: 2 },
			),
		)
		expect(result).toEqual([1, 2])
	} finally {
		other.remove()
	}
})
it('resolves and requires a scoped package from a file URL under a nested consumer', () => {
	p.put('node_modules/@sample/flags/package.json', '{"main":"values.json"}')
	const file = p.put('node_modules/@sample/flags/values.json', '{"count":3}')
	const entry = p.put('src/main.cjs', '')
	const resolved = Effect.runSync(resolveSync('@sample/flags', { basedir: join(p.root, 'src') }))
	expect(resolved).toBe(file)
	const load = Effect.runSync(createRequireEffect(pathToFileURL(entry).href))
	expect(Effect.runSync(load('@sample/flags'))).toEqual({ count: 3 })
})
it('preserves the parser failure and reports the aggregated diagnostics first', () => {
	const logs: unknown[] = []
	const logger = Logger.make(({ message }) => logs.push(...(message as unknown[])))
	const config = p.put('invalid.json', '{"first": , "second": }')
	const err = Effect.runSync(
		Effect.gen(function* () {
			const file = yield* resolveSync('./invalid.json', { basedir: p.root })
			expect(file).toBe(config)
			return yield* parseJson(readFileSync(file, 'utf8'))
		}).pipe(Effect.tapError(logAllErrors), Effect.flip, Effect.provide(Logger.replace(Logger.defaultLogger, logger))),
	)
	expect(err._tag).toBe('ParseJsonError')
	expect(logs).toHaveLength(2)
	expect(logs[0]).toBe(err.cause)
	expect(logs[1]).toBe(err)
})
it('reports a missing module once and resolves it when a producer later publishes it', async () => {
	const id = './published.json'
	const lookup = resolveAsync(id, { basedir: p.root })
	const failed = await Effect.runPromise(Effect.flip(lookup))
	expect(failed._tag).toBe('CouldNotResolveImportError')
	const path = p.put('published.json', '["built"]')
	expect(await Effect.runPromise(lookup)).toBe(path)
	expect(await run(id)).toEqual(['built'])
})
it('a failed require does not cache the broken data file', () => {
	const load = Effect.runSync(createRequireEffect(join(p.root, 'start.cjs')))
	p.put('data.json', '{')
	const request = load('./data.json')
	expect(Effect.runSync(Effect.flip(request))._tag).toBe('RequireError')
	p.put('data.json', '[1]')
	expect(Effect.runSync(request)).toEqual([1])
})
