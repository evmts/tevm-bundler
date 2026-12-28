import { beforeEach, expect, it, vi } from 'vitest'
import { requirejsPluginTevm } from './requirejsPluginTevm.js'
import { amd } from './testing-utils.amd.js'

const env = vi.hoisted(() => ({
	exists: vi.fn(async (_path: string) => false),
	readFile: vi.fn(async (path: string, _encoding: string) => path),
	compile: vi.fn(async (path: string, _cwd: string, _ast: boolean, _bytecode: boolean) => ({
		code: `module.exports=${JSON.stringify(path)}`,
	})),
}))
vi.mock('@tevm/base-bundler', () => ({
	getContractPath: () => '@tevm/contract',
	bundler: () => ({ resolveCjsModule: env.compile }),
}))
vi.mock('./requirejsFileAccessObject.js', () => ({ requirejsFileAccessObject: env }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('@tevm/config', async () => {
	const { succeed } = await import('effect/Effect')
	return { loadConfig: () => succeed({ cacheDir: 'cache' }), defaultConfig: {} }
})
const sink = () => ({ fromText: vi.fn<(text: string) => void>(), error: vi.fn<(error: Error) => void>() })
const req = { toUrl: (name: string) => `/mapped/${name}` }
let plugin: ReturnType<typeof requirejsPluginTevm>
beforeEach(() => {
	vi.resetAllMocks()
	plugin = requirejsPluginTevm()
})
const load = async (name = 'P.sol', request = req, config: unknown = {}) => {
	const out = sink()
	await plugin.load(name, request, out, config)
	return out
}
const output = (out: ReturnType<typeof sink>) => {
	expect(out.error).not.toHaveBeenCalled()
	expect(out.fromText).toHaveBeenCalledOnce()
	const text = out.fromText.mock.calls[0]?.[0]
	if (text === undefined) throw new Error('Missing text')
	return text
}
const failure = (out: ReturnType<typeof sink>) => {
	expect(out.fromText).not.toHaveBeenCalled()
	expect(out.error).toHaveBeenCalledOnce()
	return out.error.mock.calls[0]?.[0]
}

it('normalization propagates resolver errors directly to the caller', () => {
	const error = new Error('unmapped')
	expect(() =>
		plugin.normalize('P.sol', () => {
			throw error
		}),
	).toThrow(error)
	expect(env.exists).not.toHaveBeenCalled()
})
it('the same resource can be normalized independently by two AMD parents', () => {
	const normalize = plugin.normalize
	expect(normalize('./P.sol', (x) => `First/${x.slice(2)}`)).toBe('First/P.sol')
	expect(normalize('./P.sol', (x) => `Other/${x.slice(2)}`)).toBe('Other/P.sol')
})
it('uses a normalized script alias to select deployment output after mapping', async () => {
	const id = plugin.normalize('./alias', () => 'scripts/P')
	const toUrl = vi.fn(() => '/tasks/P.s.sol')
	await load(id, { toUrl })
	expect(toUrl).toHaveBeenCalledExactlyOnceWith('scripts/P')
	expect(env.compile).toHaveBeenCalledExactlyOnceWith('/tasks/P.s.sol', process.cwd(), false, true)
})
it('a script-like request mapped to an interface omits deployment output', async () => {
	await load('P.s.sol', { toUrl: () => '/lib/P.sol' })
	expect(env.compile).toHaveBeenCalledExactlyOnceWith('/lib/P.sol', process.cwd(), false, false)
})
it('a script-looking directory cannot enable bytecode on a nested file', async () => {
	await load('Scripts.s.sol/P.sol')
	expect(env.compile).toHaveBeenCalledExactlyOnceWith('/mapped/Scripts.s.sol/P.sol', process.cwd(), false, false)
})
it('RequireJS build config cannot override resource-specific compilation options', async () => {
	await load('P.sol', req, { includeBytecode: true, includeAst: true, isBuild: true })
	expect(env.compile).toHaveBeenCalledExactlyOnceWith('/mapped/P.sol', process.cwd(), false, false)
})
it('a failed URL conversion reports the original exception and stops before probes', async () => {
	const error = new Error('bad mapping')
	expect(
		failure(
			await load('P.sol', {
				toUrl: () => {
					throw error
				},
			}),
		),
	).toBe(error)
	expect(env.exists).not.toHaveBeenCalled()
	expect(env.compile).not.toHaveBeenCalled()
})
it('a failed URL conversion does not persist a broken mapping', async () => {
	await load('P.sol', {
		toUrl: () => {
			throw 'no mapping'
		},
	})
	expect(amd(output(await load())).factory({})).toBe('/mapped/P.sol')
})
it('probes only executable sidecars of the fully mapped URL exactly once', async () => {
	await load('P.sol')
	expect(env.exists.mock.calls.map(([path]) => path).sort()).toEqual([
		'/mapped/P.sol.cjs',
		'/mapped/P.sol.js',
		'/mapped/P.sol.mjs',
		'/mapped/P.sol.ts',
	])
})
it('all candidate probes start before a slow TypeScript probe finishes', async () => {
	const gate = Promise.withResolvers<boolean>()
	const started = Promise.withResolvers<void>()
	env.exists.mockImplementation(async (path) => {
		if (path.endsWith('.cjs')) started.resolve()
		return path.endsWith('.ts') ? gate.promise : false
	})
	const pending = load()
	await started.promise
	expect(env.exists).toHaveBeenCalledTimes(4)
	expect(env.compile).not.toHaveBeenCalled()
	gate.resolve(false)
	output(await pending)
})
it('an early JavaScript hit cannot outrank a slower TypeScript hit', async () => {
	const gate = Promise.withResolvers<boolean>()
	const started = Promise.withResolvers<void>()
	env.exists.mockImplementation(async (path) => {
		if (path.endsWith('.js')) started.resolve()
		return path.endsWith('.ts') ? gate.promise : true
	})
	const pending = load()
	await started.promise
	expect(env.readFile).not.toHaveBeenCalled()
	gate.resolve(true)
	expect(output(await pending)).toBe('/mapped/P.sol.ts')
})
it('does not compile a script when a pre-generated CommonJS module exists', async () => {
	env.exists.mockImplementation(async (path) => path.endsWith('.cjs'))
	expect(output(await load('Task.s.sol'))).toBe('/mapped/Task.s.sol.cjs')
	expect(env.compile).not.toHaveBeenCalled()
})
it('an empty sidecar is still a complete result', async () => {
	env.exists.mockResolvedValue(true)
	env.readFile.mockResolvedValue('')
	expect(output(await load())).toBe('')
	expect(env.compile).not.toHaveBeenCalled()
})
it('preserves line endings, BOM and non-ASCII characters from a sidecar', async () => {
	const source = '\uFEFF// Café\r\n  define([],()=>42)\r\n'
	env.exists.mockResolvedValue(true)
	env.readFile.mockResolvedValue(source)
	expect(output(await load())).toBe(source)
	expect(env.readFile).toHaveBeenCalledExactlyOnceWith('/mapped/P.sol.ts', 'utf8')
})
it('does not fall back to compilation if a probe rejects', async () => {
	const error = new Error('unavailable')
	env.exists.mockRejectedValueOnce(error)
	expect(failure(await load())).toBe(error)
	expect(env.readFile).not.toHaveBeenCalled()
	expect(env.compile).not.toHaveBeenCalled()
})
it('a failed lower priority probe cannot produce both a hit and an error', async () => {
	env.exists.mockResolvedValueOnce(true).mockRejectedValueOnce('unavailable')
	expect(failure(await load())).toEqual(new Error('unavailable'))
	expect(env.readFile).not.toHaveBeenCalled()
})
it('a failed winning read does not silently serve another sidecar', async () => {
	const error = new Error('read failed')
	env.exists.mockResolvedValue(true)
	env.readFile.mockRejectedValueOnce(error)
	expect(failure(await load())).toBe(error)
	expect(env.readFile).toHaveBeenCalledOnce()
	expect(env.compile).not.toHaveBeenCalled()
})
it('a transient sidecar read failure can be retried at the same URL', async () => {
	env.exists.mockResolvedValue(true)
	env.readFile.mockRejectedValueOnce('busy').mockResolvedValueOnce('repaired')
	expect(failure(await load())).toEqual(new Error('busy'))
	expect(output(await load())).toBe('repaired')
})
it('the loader waits for delivery before completing the returned promise', async () => {
	const gate = Promise.withResolvers<string>()
	const started = Promise.withResolvers<void>()
	env.exists.mockResolvedValue(true)
	env.readFile.mockImplementation(() => {
		started.resolve()
		return gate.promise
	})
	const events: string[] = []
	const task = plugin
		.load('P.sol', req, { fromText: (text) => events.push(text), error: () => events.push('error') }, null)
		.then(() => events.push('done'))
	await started.promise
	expect(events).toEqual([])
	gate.resolve('source')
	await task
	expect(events).toEqual(['source', 'done'])
})
it('the same name can serve unrelated files for two request contexts', async () => {
	env.exists.mockResolvedValue(true)
	const results = await Promise.all([load(), load('P.sol', { toUrl: (n) => `b/${n}` })])
	expect(results.map(output)).toEqual(['/mapped/P.sol.ts', 'b/P.sol.ts'])
})
it('a slow compile cannot delay or capture another request’s sidecar', async () => {
	const gate = Promise.withResolvers<{ code: string }>()
	const started = Promise.withResolvers<void>()
	env.compile.mockImplementationOnce(() => {
		started.resolve()
		return gate.promise
	})
	env.exists.mockImplementation(async (path) => path.endsWith('Other.sol.js'))
	const pending = load()
	await started.promise
	expect(output(await load('Other.sol'))).toBe('/mapped/Other.sol.js')
	gate.resolve({ code: 'exports.answer=42' })
	expect(amd(output(await pending)).factory({})).toEqual({ answer: 42 })
})
it('two pending compilations deliver to their own sinks in reverse completion order', async () => {
	const first = Promise.withResolvers<{ code: string }>()
	const started = Promise.withResolvers<void>()
	env.compile.mockImplementationOnce(() => {
		started.resolve()
		return first.promise
	})
	const a = load('A.sol')
	await started.promise
	expect(amd(output(await load('B.sol'))).factory({})).toBe('/mapped/B.sol')
	first.resolve({ code: 'module.exports="A"' })
	expect(amd(output(await a)).factory({})).toBe('A')
})
it('a failed compile leaves a simultaneous successful compile independent', async () => {
	const error = new Error('only A fails')
	env.compile.mockImplementation(async (path) => {
		if (path.endsWith('A.sol')) throw error
		return { code: 'exports.b=true' }
	})
	const [a, b] = await Promise.all([load('A.sol'), load('B.sol')])
	expect(failure(a)).toBe(error)
	expect(amd(output(b)).factory({})).toEqual({ b: true })
})
it('reports exceptions thrown by the fromText consumer once', async () => {
	const out = sink()
	const error = new Error('AMD parse error')
	out.fromText.mockImplementation(() => {
		throw error
	})
	await plugin.load('P.sol', req, out, {})
	expect(out.fromText).toHaveBeenCalledOnce()
	expect(out.error.mock.calls).toEqual([[error]])
})
it('a throwing error handler rejects load without recursive reporting', async () => {
	const out = sink()
	env.compile.mockRejectedValueOnce(new Error('bad code'))
	const handlerError = new Error('consumer refused error')
	out.error.mockImplementation(() => {
		throw handlerError
	})
	await expect(plugin.load('P.sol', req, out, {})).rejects.toBe(handlerError)
	expect(out.error).toHaveBeenCalledOnce()
})

const define = async (code: string) => {
	env.compile.mockResolvedValueOnce({ code })
	return amd(output(await load()))
}
it('registers just the canonical runtime dependency', async () => {
	expect((await define('')).dependencies).toEqual(['@tevm/contract'])
})
it('defers contract creation until the AMD factory receives a runtime', async () => {
	const definition = await define("module.exports=require('@tevm/contract').createContract('C')")
	const createContract = vi.fn(() => ({ name: 'C' }))
	expect(definition.factory({ createContract })).toEqual({ name: 'C' })
	expect(createContract).toHaveBeenCalledExactlyOnceWith('C')
})
it('maps both generated runtime package names to the injected instance', async () => {
	const definition = await define("module.exports=[require('@tevm/contract'),require('tevm/contract')]")
	const runtime = {}
	const result = definition.factory(runtime)
	expect(result).toHaveLength(2)
	expect(result).toHaveProperty('0', runtime)
	expect(result).toHaveProperty('1', runtime)
})
it('reports an unsupported module id at factory execution', async () => {
	const definition = await define("require('other-runtime')")
	expect(() => definition.factory({})).toThrow('Unsupported dependency in Tevm RequireJS module: other-runtime')
})
it('a factory with no CJS exports returns an empty namespace', async () => {
	expect((await define('// no contracts')).factory({})).toEqual({})
})
it('both initial CJS bindings mutate one namespace', async () => {
	expect((await define('exports.A=1; module.exports.B=exports.A+1')).factory({})).toEqual({ A: 1, B: 2 })
})
it('replacing module.exports detaches previous exports writes', async () => {
	expect((await define('exports.A=1; module.exports={B:2}; exports.C=3')).factory({})).toEqual({ B: 2 })
})
it('a falsey module replacement is returned intact', async () => {
	expect((await define('module.exports=0')).factory({})).toBe(0)
})
it('a trailing line comment cannot swallow the AMD return statement', async () => {
	expect((await define('exports.ready=true // generated footer')).factory({})).toEqual({ ready: true })
})
it('preserves multiline literals in the generated CommonJS body', async () => {
	expect((await define('module.exports=`first\n  $&\nlast`')).factory({})).toBe('first\n  $&\nlast')
})
it('a second factory invocation starts with a fresh namespace', async () => {
	const { factory } = await define('exports.count=(exports.count||0)+1')
	const a = factory({})
	const b = factory({})
	expect(a).not.toBe(b)
	expect(b).toEqual({ count: 1 })
})
it('a single AMD definition can use different runtime instances', async () => {
	const { factory } = await define("module.exports=require('tevm/contract')")
	const a = {},
		b = {}
	expect(factory(a)).toBe(a)
	expect(factory(b)).toBe(b)
})
it('a runtime exception reaches the AMD caller after successful text delivery', async () => {
	const { factory } = await define("require('@tevm/contract').createContract()")
	const error = new Error('invalid ABI')
	expect(() =>
		factory({
			createContract: () => {
				throw error
			},
		}),
	).toThrow(error)
})
it('a callable CommonJS export can close over the runtime', async () => {
	const { factory } = await define("module.exports=()=>require('tevm/contract').name")
	const fn = factory({ name: 'local' })
	if (typeof fn !== 'function') throw new Error('Expected function export')
	expect(fn()).toBe('local')
})
it('AMD metadata is not inferred from similarly named compiler result fields', async () => {
	const compiled = { code: 'exports.answer=7', ast: 'unused', dependencies: ['other'] }
	env.compile.mockResolvedValueOnce(compiled)
	const definition = amd(output(await load()))
	expect(definition.dependencies).toEqual(['@tevm/contract'])
	expect(definition.factory({})).toEqual({ answer: 7 })
})
