import { join } from 'node:path'
import { Effect, Exit, Logger } from 'effect'
import { expect, it } from 'vitest'
import { logAllErrors, parseJson, resolveAsync, resolveSync } from './index.js'
import { project } from './testing-utils.project.js'

it('checks every JSONC separator placement around two scalar array entries', () => {
	const sep = ['', ' ', '/* s */', '// settings\n']
	for (const first of sep)
		for (const middle of sep)
			for (const last of sep)
				for (const comma of ['', ',']) {
					const input = `[${first}1,${middle}false${comma}${last}]`
					expect(Effect.runSync(parseJson(input))).toStrictEqual([1, false])
				}
})
it('checks every length-three array with optional trailing comma over the six JSON value families', () => {
	const values = [null, false, 1, '/*text*/', [], { a: 0 }]
	for (const first of values)
		for (const second of values)
			for (const third of values)
				for (const comma of ['', ',']) {
					const expected = [first, second, third]
					const encoded = JSON.stringify(expected)
					expect(Effect.runSync(parseJson(`${encoded.slice(0, -1) + comma}]`))).toStrictEqual(expected)
				}
})
it('rejects every unfinished prefix of a nested settings object', () => {
	const document = '{"compilerOptions":{"paths":{"*":["./src/*",],},"plugins":[{"name":"demo"}],},}'
	for (let n = 0; n < document.length; n++)
		expect(Exit.isFailure(Effect.runSyncExit(parseJson(document.slice(0, n))))).toBe(true)
	expect(Effect.runSync(parseJson(document))).toMatchObject({ compilerOptions: { plugins: [{ name: 'demo' }] } })
})
it('checks all three-object cause graphs including terminal links and cycles', () => {
	type Link = { id: number; cause?: Link }
	for (let code = 0; code < 64; code++) {
		const nodes: Link[] = [{ id: 0 }, { id: 1 }, { id: 2 }]
		const edges = nodes.map((_, i) => Math.floor(code / 4 ** i) % 4)
		let reads = 0
		for (const node of nodes) {
			const target = nodes[edges[node.id]!]
			// Bound regressions in cycle detection even when the implementation catches getter errors.
			Object.defineProperty(node, 'cause', {
				get() {
					return ++reads > nodes.length ? undefined : target
				},
			})
		}
		for (let start = 0; start < 3; start++) {
			reads = 0
			const path: number[] = []
			let i = start
			while (i !== 3 && !path.includes(i)) {
				path.push(i)
				i = edges[i]!
			}
			const seen: number[] = []
			const logger = Logger.make(({ message }) => {
				seen.push((message as Link[])[0]!.id)
			})
			Effect.runSync(logAllErrors(nodes[start]).pipe(Effect.provide(Logger.replace(Logger.defaultLogger, logger))))
			expect(reads).toBe(path.length)
			expect(seen).toEqual(path.reverse())
		}
	}
})
it('checks exact, JS and JSON file precedence for every availability mask and both extension orders', async () => {
	const extensions = ['', '.js', '.json']
	for (let mask = 0; mask < 8; mask++) {
		const fixture = project()
		try {
			const present = extensions.filter((_, i) => (mask & (1 << i)) !== 0)
			for (const ext of present) fixture.put(`settings${ext}`, '{}')
			for (const order of [
				['.json', '.js'],
				['.js', '.json'],
			]) {
				const ext = ['', ...order].find((x) => present.includes(x))
				const options = { basedir: fixture.root, extensions: order }
				const sync = Effect.runSyncExit(resolveSync('./settings', options))
				const asyncResult = await Effect.runPromiseExit(resolveAsync('./settings', options))
				for (const result of [sync, asyncResult]) {
					expect(Exit.isSuccess(result)).toBe(ext !== undefined)
					if (Exit.isSuccess(result)) expect(result.value).toBe(join(fixture.root, `settings${ext}`))
				}
			}
		} finally {
			fixture.remove()
		}
	}
})
