import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { catchTag, type Effect, flatMap, flip, map, runSync, succeed } from 'effect/Effect'
import { afterEach, beforeEach, expect, expectTypeOf, it } from 'vitest'
import { CreateRequireError, createRequireEffect, RequireError } from './createRequireEffect.js'
import { project } from './testing-utils.project.js'

const native = createRequire(import.meta.url)
const modules = new Set<string>()
let fixture: ReturnType<typeof project>

function put(id: string, contents: string) {
	const file = native.resolve(fixture.put(id, contents))
	modules.add(file)
	return file
}

function clearModules() {
	for (const file of modules) delete native.cache[file]
}

beforeEach(() => {
	fixture = project()
})
afterEach(() => {
	clearModules()
	modules.clear()
	fixture.remove()
})

const callers = ['app', 'plugin'] as const
const versions = ['broken', 'red', 'blue'] as const
const steps = callers.flatMap((caller) => versions.map((version) => ({ caller, version })))
type Step = (typeof steps)[number]

it.each(steps)('replays all three-edit histories starting with $caller / $version', (first) => {
	const files = {
		app: put('app/settings.json', '{}'),
		plugin: put('plugin/settings.json', '{}'),
	}
	const pluginUrl = pathToFileURL(join(fixture.root, 'plugin/entry.cjs')).href
	const requests = {
		app: runSync(createRequireEffect(join(fixture.root, 'app/entry.cjs')))('./settings.json'),
		plugin: runSync(createRequireEffect(pluginUrl))('./settings.json'),
	}

	function replay(history: Step[]) {
		// Reset only the fixture modules. Reusing the Effects must respect Node cache eviction.
		clearModules()
		const loaded = new Map<Step['caller'], unknown>()
		for (const [index, { caller, version }] of history.entries()) {
			const prefix = history.slice(0, index + 1)
			const context = JSON.stringify(prefix)
			writeFileSync(files[caller], version === 'broken' ? '{' : JSON.stringify({ version }))

			// The first valid version in this file's history wins. Earlier failures cannot populate the cache.
			const initial = prefix.find((step) => step.caller === caller && step.version !== 'broken')
			if (!initial) {
				const failure = runSync(flip(requests[caller]))
				expect(failure, context).toBeInstanceOf(RequireError)
				expect(failure.cause, context).toMatchObject({ name: 'SyntaxError' })
				continue
			}
			const value = runSync(requests[caller])
			expect(value, context).toStrictEqual({ version: initial.version })
			if (loaded.has(caller)) expect(value, context).toBe(loaded.get(caller))
			else {
				for (const other of loaded.values()) expect(value, context).not.toBe(other)
				loaded.set(caller, value)
			}
		}
	}

	for (const second of steps) {
		for (const third of steps) replay([first, second, third])
	}
})

it.each([undefined, null, false, 0, ''])('distinguishes exporting %s from throwing it', (value) => {
	const literal = JSON.stringify(value) ?? 'undefined'
	put('value.cjs', `module.exports = ${literal}`)
	put('failure.cjs', `throw ${literal}`)
	const load = runSync(createRequireEffect(join(fixture.root, 'entry.cjs')))
	expect(runSync(load('./value.cjs'))).toBe(value)
	const failure = runSync(flip(load('./failure.cjs')))
	expect(failure).toBeInstanceOf(RequireError)
	expect(Object.hasOwn(failure, 'cause')).toBe(true)
	expect(failure.cause).toBe(value)
})

it('preserves a non-Error thrown by a nested dependency and retries only the failed modules', () => {
	put('state.cjs', 'module.exports = { attempts: 0, reason: { code: "not ready" } }')
	put(
		'child.cjs',
		`
			const state = require('./state.cjs')
			if (++state.attempts === 1) throw state.reason
			module.exports = state
		`,
	)
	put('parent.cjs', "module.exports = { child: require('./child.cjs') }")
	const load = runSync(createRequireEffect(join(fixture.root, 'entry.cjs')))
	const state = runSync(load('./state.cjs'))
	const request = load('./parent.cjs')
	expect(state.attempts).toBe(0)
	const failure = runSync(flip(request))
	expect(failure).toBeInstanceOf(RequireError)
	expect(failure.message).toContain('./parent.cjs')
	expect(failure.cause).toBe(state.reason)
	expect(state.attempts).toBe(1)
	const parent = runSync(request)
	expect(parent.child).toBe(state)
	expect(runSync(request)).toBe(parent)
	expect(state.attempts).toBe(2)
})

it('recovers a failed load without swallowing a loader construction error', () => {
	const read = (base: string) =>
		createRequireEffect(base).pipe(
			flatMap((load) => load('./optional.json')),
			map(() => true),
		)
	const optional = (base: string) => read(base).pipe(catchTag('RequireError', () => succeed(false)))
	expectTypeOf<ReturnType<typeof read>>().toEqualTypeOf<Effect<boolean, CreateRequireError | RequireError>>()
	expectTypeOf<ReturnType<typeof optional>>().toEqualTypeOf<Effect<boolean, CreateRequireError>>()

	const entry = join(fixture.root, 'entry.cjs')
	expect(runSync(flip(optional('relative.cjs')))).toBeInstanceOf(CreateRequireError)
	const request = optional(entry)
	expect(runSync(request)).toBe(false)
	put('optional.json', 'false')
	expect(runSync(request)).toBe(true)
})
