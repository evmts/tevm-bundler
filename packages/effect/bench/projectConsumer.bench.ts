import { join } from 'node:path'
import { Effect, Logger } from 'effect'
import { afterAll, bench, expect } from 'vitest'
import { createRequireEffect, fileExists, logAllErrors, parseJson, resolveAsync, resolveSync } from '../src/index.js'
import { project } from '../src/testing-utils.project.js'

const budget = { time: 120, warmupTime: 30, warmupIterations: 3, throws: true }
const p = project()
afterAll(() => p.remove())
const data = p.put('settings.json', '{"enabled":true}')
p.put('node_modules/project/package.json', '{"main":"lib/settings.json"}')
const entry = p.put('node_modules/project/lib/settings.json', 'true')
const paths = Array.from({ length: 128 }, (_, i) => `"lib${i}/*":["./libs/${i}/*"]`)
const manifest = `{"paths":{/* generated */${paths.join(',\n')},},}`
const parse = () => Effect.runSync(parseJson(manifest))
const invalid = () => Effect.runSync(Effect.flip(parseJson(manifest.slice(0, -1))))
const sync = () => Effect.runSync(resolveSync('project', { basedir: p.root }))
const asyncLookup = () => Effect.runPromise(resolveAsync('project', { basedir: p.root }))
const missing = () => Effect.runSync(Effect.flip(resolveSync('./missing', { basedir: p.root })))
const requireData = Effect.runSync(createRequireEffect(join(p.root, 'index.cjs')))('./settings.json')
const pending = fileExists(join(p.root, 'next.json'))
const checks = Effect.all([fileExists(data), pending], { concurrency: 2 })
const history = Array.from({ length: 64 }, (_, i) => String(i)).reduce(
	(err, step) => new Error(step, { cause: err }),
	new Error('source'),
)
let count = 0
const logger = Logger.make(() => {
	count++
})
const log = () =>
	Effect.runSync(logAllErrors(history).pipe(Effect.provide(Logger.replace(Logger.defaultLogger, logger))))
expect(parse()).toMatchObject({ paths: { 'lib127/*': ['./libs/127/*'] } })
expect(invalid()._tag).toBe('ParseJsonError')
expect(sync()).toBe(entry)
expect(await asyncLookup()).toBe(entry)
expect(missing()._tag).toBe('CouldNotResolveImportError')
expect(Effect.runSync(requireData)).toEqual({ enabled: true })
expect(await Effect.runPromise(checks)).toEqual([true, false])
log()
expect(count).toBe(65)
bench(
	'decode a commented project manifest with 128 path aliases',
	() => {
		parse()
	},
	budget,
)
bench(
	'report an unfinished manifest after all aliases',
	() => {
		invalid()
	},
	budget,
)
bench(
	'resolve a dependency main synchronously',
	() => {
		sync()
	},
	budget,
)
bench(
	'resolve a dependency main asynchronously',
	async () => {
		await asyncLookup()
	},
	budget,
)
bench(
	'capture a missing local import',
	() => {
		missing()
	},
	budget,
)
bench(
	'load cached settings through a project-scoped require',
	() => {
		Effect.runSync(requireData)
	},
	budget,
)
bench(
	'check present and pending files concurrently',
	async () => {
		await Effect.runPromise(checks)
	},
	budget,
)
bench(
	'walk and report a 65-level diagnostic chain',
	() => {
		log()
	},
	budget,
)
