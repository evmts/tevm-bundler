import { afterAll, beforeAll, bench, vi } from 'vitest'
import type { Hooks } from '../src/testing-utils.hooks.js'
import { diskFile, header, type Project, project } from '../src/testing-utils.project.js'

vi.mock('../src/bunFile.js', () => ({ file: (path: string) => diskFile(path) }))
const budget = { time: 100, iterations: 4, warmupTime: 15, warmupIterations: 1, throws: true }
let p: Project
let host: Hooks
let plain: string
let script: string
let ts: string
let common: string
let compiled: string

beforeAll(async () => {
	p = project()
	p.write('Base.sol', `${header}contract Base { uint32 public revision; }`)
	p.write('Notes.sol', `${header}import "./Base.sol"; contract Notes is Base { uint public count; }`)
	p.write('Tool.s.sol', `${header}contract Tool { uint public count; }`)
	p.write('Draft.sol.ts', 'export const draft:number=1')
	p.write('Draft.sol.js', 'export const draft=0')
	p.write('Draft.sol.mjs', 'export const draft=0')
	p.write('Draft.sol.cjs', 'exports.draft=0')
	p.write('Old.sol.cjs', 'exports.old=true')
	plain = p.path('Notes.sol')
	script = p.path('Tool.s.sol')
	ts = p.path('Draft.sol')
	common = p.path('Old.sol')
	compiled = (await p.compile('Notes.sol')).contents
	await p.compile('Tool.s.sol')
	host = await p.start()
}, 60000)
afterAll(() => p.close())
bench(
	'open a typed override from a complete sidecar inventory',
	async () => {
		const value = await host.load(ts)
		if (value.loader !== 'ts' || value.contents !== 'export const draft:number=1' || value.watchFiles[0] !== `${ts}.ts`)
			throw new Error('wrong override')
	},
	budget,
)
bench(
	'read a lone CommonJS fallback from disk',
	async () => {
		const value = await host.load(common)
		if (value.loader !== 'js' || value.contents !== 'exports.old=true' || value.watchFiles[0] !== `${common}.cjs`)
			throw new Error('missing CommonJS')
	},
	budget,
)
bench(
	'restore a warm inherited contract and its source graph',
	async () => {
		const value = await host.load(plain)
		if (value.contents !== compiled || !value.watchFiles.includes(p.path('Base.sol')))
			throw new Error('incomplete graph')
	},
	budget,
)
bench(
	'restore a warm script with deployment data',
	async () => {
		const value = await host.load(script)
		if (!value.contents.includes('deployedBytecode') || !value.watchFiles.includes(script))
			throw new Error('script code missing')
	},
	budget,
)
bench(
	'load mixed sidecar and compiler requests concurrently',
	async () => {
		const [a, b, c] = await Promise.all([host.load(ts), host.load(plain), host.load(common)])
		if (a.loader !== 'ts' || b.contents !== compiled || c.loader !== 'js') throw new Error('mixed results')
	},
	budget,
)
bench(
	'initialize an independent plugin over the same cached project',
	async () => {
		const next = await p.start()
		if (!next.loads[0]?.filter.test(plain) || !next.resolutions[0]?.filter.test('@tevm/contract'))
			throw new Error('missing hooks')
	},
	budget,
)
bench(
	'resolve the application contract runtime from a compiled source',
	() => {
		const result = host.resolve({ path: '@tevm/contract', importer: plain })
		if (!result?.path.includes('contract')) throw new Error('runtime not resolved')
	},
	budget,
)
