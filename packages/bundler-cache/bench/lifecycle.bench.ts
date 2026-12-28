import { join } from 'node:path'
import { afterAll, beforeAll, bench } from 'vitest'
import { fixture, replace } from '../src/testing-utils.cache.js'

const options = { time: 120, iterations: 2, warmupTime: 15, warmupIterations: 1, throws: true }
let w: ReturnType<typeof fixture>
let compiled: ReturnType<ReturnType<typeof fixture>['build']>
const fp = 'release'
const staleId = 'contracts/Previous.sol'
const moduleText = 'export const Box = {}\n'
const definition = 'export declare const Box: {}\n'

beforeAll(() => {
	w = fixture()
	const libs = Array.from({ length: 13 }, (_, i) => {
		const path = join(w.root, `Imported${i}.sol`)
		replace(path, `library Imported${i} {}`)
		return path
	})
	compiled = w.build('fidelity '.repeat(1024), [...w.paths, ...libs])
	w.cache.writeArtifactsSync(w.entry, compiled, fp)
	w.cache.writeDtsSync(w.entry, definition)
	w.cache.writeMjsSync(w.entry, moduleText)
	const stalePath = join(w.root, staleId)
	replace(stalePath, 'contract Before {}')
	w.cache.writeArtifactsSync(staleId, w.build('old', [stalePath]), fp)
	replace(stalePath, 'contract Edited {}')
})
afterAll(() => w?.cleanup())

bench(
	'reopen a 16-source compilation and validate all sources synchronously',
	() => {
		const hit = w.open().readArtifactsSync(w.entry, fp)
		if (!hit || Object.keys(hit.modules).length !== 16) throw new Error('expected full synchronous build')
	},
	options,
)
bench(
	'validate a 16-source compilation with concurrent async source checks',
	async () => {
		const hit = await w.cache.readArtifacts(w.entry, fp)
		if (!hit || Object.keys(hit.modules).length !== 16) throw new Error('expected full asynchronous build')
	},
	options,
)
bench(
	'reject a compiler configuration change before loading 16 sources',
	() => {
		if (w.cache.readArtifactsSync(w.entry, 'debug') !== undefined) throw new Error('stale configuration')
	},
	options,
)
bench(
	'detect a same-size source edit with a restored timestamp',
	async () => {
		if ((await w.cache.readArtifacts(staleId, fp)) !== undefined) throw new Error('stale source')
	},
	options,
)
bench(
	'publish and reopen a 16-source artifact pair through atomic rename',
	async () => {
		const path = await w.cache.writeArtifacts(w.entry, compiled, fp)
		const result = w.open().readArtifactsSync(w.entry, fp)?.artifacts['Box']
		if (path !== w.artifact || !result || result.userdoc.notice !== compiled.artifacts['Box']?.userdoc.notice)
			throw new Error('publication mismatch')
	},
	options,
)
bench(
	'read declarations and generated modules concurrently',
	async () => {
		const [types, code] = await Promise.all([w.cache.readDts(w.entry), w.cache.readMjs(w.entry)])
		if (types !== definition || code !== moduleText) throw new Error('generated files mismatch')
	},
	options,
)
bench(
	'cold lookup for an uncompiled sibling',
	() => {
		const id = join(w.root, 'contracts', 'Cold.sol')
		if (w.cache.readArtifactsSync(id) !== undefined) throw new Error('unexpected cold hit')
	},
	options,
)
