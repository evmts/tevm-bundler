import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { type SolcInputDescription, solcCompile } from './index.js'

const stub = vi.hoisted(() => ({
	version: vi.fn<() => string>(),
	compile: vi.fn<(json: string, callbacks?: unknown) => string>(),
	loadRemoteVersion: vi.fn<(id: string, done: (error: Error | null, compiler?: unknown) => void) => void>(),
	features: { multipleInputs: true, importCallback: true },
}))
vi.mock('solc', () => ({ default: stub }))
let createSolc: typeof import('./index.js').createSolc
beforeEach(async () => {
	// Each test starts with no downloaded compiler.
	vi.resetModules()
	createSolc = (await import('./index.js')).createSolc
	stub.version.mockReturnValue('0.8.39+commit.ce47f2c8.Emscripten.clang')
	stub.compile.mockReturnValue('{"sources":{}}')
	stub.loadRemoteVersion.mockImplementation((_, done) => done(null, { compile: stub.compile, origin: 'fixture' }))
})
afterEach(() => {
	vi.resetAllMocks()
})
const request: SolcInputDescription = { language: 'Solidity', sources: { 'a.sol': { content: 'contract A {}' } } }
const local = () => createSolc('0.8.39')
it('the direct helper supplies exactly one standard JSON argument', () => {
	solcCompile(stub, request)
	expect(stub.compile.mock.calls).toEqual([[JSON.stringify(request)]])
})
it('the direct helper preserves receiver binding for stateful compilers', () => {
	const compiler = {
		name: 'chosen',
		compile() {
			return JSON.stringify({ sources: { [this.name]: { id: 0 } } })
		},
	}
	expect(solcCompile(compiler, request)).toEqual({ sources: { chosen: { id: 0 } } })
})
it('a parsed artifact response remains the original object', () => {
	const value = Object.freeze({ sources: {}, contracts: { 'a.sol': { A: { abi: [] } } } })
	expect(solcCompile({ compile: () => value }, request)).toBe(value)
})
it('metadata inside a JSON response stays a serialized field', () => {
	const metadata = JSON.stringify({ compiler: { version: 'local' } })
	stub.compile.mockReturnValue(JSON.stringify({ contracts: { 'a.sol': { A: { metadata } } } }))
	expect(solcCompile(stub, request).contracts?.['a.sol']?.['A']?.metadata).toBe(metadata)
})
it('diagnostics and usable artifacts can coexist without dropping either', () => {
	const output = {
		sources: {},
		errors: [{ severity: 'warning', message: 'note' }],
		contracts: { 'a.sol': { A: { abi: [] } } },
	}
	stub.compile.mockReturnValue(JSON.stringify(output))
	expect(solcCompile(stub, request)).toEqual(output)
})
it('backend exceptions retain their identity through solcCompile', () => {
	const failure = new Error('compiler unavailable')
	stub.compile.mockImplementation(() => {
		throw failure
	})
	expect(() => solcCompile(stub, request)).toThrow(failure)
	expect(stub.compile).toHaveBeenCalledTimes(1)
})
it('an input serialization failure occurs before the compiler is called', () => {
	const invalid = {
		...request,
		toJSON: () => {
			throw new Error('serialization')
		},
	}
	expect(() => solcCompile(stub, invalid)).toThrow('serialization')
	expect(stub.compile).not.toHaveBeenCalled()
})
it('the adapter passes preformatted JSON through byte for byte', async () => {
	const compiler = await local()
	const raw = '  { "language" : "Solidity", "sources": {} }\n'
	compiler.compile(raw)
	expect(stub.compile.mock.calls[0]?.[0]).toBe(raw)
})
it('raw callers retain the compiler output whitespace', async () => {
	const compiler = await local()
	const output = '\n { "sources" : {} }  \n'
	stub.compile.mockReturnValue(output)
	expect(compiler.compile('{}')).toBe(output)
})
it('a non-JSON raw response is returned without attempting to parse it', async () => {
	const compiler = await local()
	stub.compile.mockReturnValue('diagnostic only')
	expect(compiler.compile('{}')).toBe('diagnostic only')
})
it('object mode rejects an invalid compiler response as a syntax error', async () => {
	const compiler = await local()
	stub.compile.mockReturnValue('{')
	expect(() => compiler.compile(request)).toThrow(SyntaxError)
})
it('object mode serializes secondary settings without applying defaults', async () => {
	const compiler = await local()
	const input = { ...request, settings: { outputSelection: {}, optimizer: { enabled: false, runs: 0 }, viaIR: false } }
	compiler.compile(input)
	expect(JSON.parse(stub.compile.mock.calls[0]![0])).toStrictEqual(input)
})
it('object mode forwards the complete callback table by reference', async () => {
	const compiler = await local()
	const callbacks = { import: () => ({ contents: '' }), smtSolver: () => ({ error: 'disabled' }) }
	compiler.compile(request, callbacks)
	expect(stub.compile.mock.calls[0]?.[1]).toBe(callbacks)
})
it('import callbacks do not leak into the next compile', async () => {
	const compiler = await local()
	compiler.compile('{}', { import: () => ({ error: 'missing' }) })
	compiler.compile(request)
	expect(stub.compile.mock.calls[1]?.[1]).toBeUndefined()
})
it('raw and structured calls can alternate on one wrapper', async () => {
	const compiler = await local()
	stub.compile.mockReturnValueOnce('{"sources":{"a":{"id":1}}}').mockReturnValueOnce('{"sources":{"b":{"id":2}}}')
	expect(compiler.compile(request)).toEqual({ sources: { a: { id: 1 } } })
	expect(compiler.compile('{}')).toBe('{"sources":{"b":{"id":2}}}')
})
it('a wrapped compiler composes with solcCompile without double serialization', async () => {
	const compiler = await local()
	expect(solcCompile(compiler, request)).toEqual({ sources: {} })
	expect(stub.compile.mock.calls[0]?.[0]).toBe(JSON.stringify(request))
})
it('an adapter does not replace the bundled compile method', async () => {
	const original = stub.compile
	const adapter = await local()
	expect(stub.compile).toBe(original)
	expect(adapter.compile).not.toBe(original)
})
it('other compiler feature flags pass through the factory', async () => {
	expect((await local()).features).toMatchObject({ multipleInputs: true, importCallback: true })
})
it('a detached compile method still uses its selected backend', async () => {
	const { compile } = await local()
	expect(compile(request)).toEqual({ sources: {} })
	expect(stub.compile).toHaveBeenCalledTimes(1)
})
it('the exact commit with a different build suffix still loads locally', async () => {
	stub.version.mockReturnValue('0.8.39+commit.ce47f2c8.Linux.g++')
	await local()
	expect(stub.loadRemoteVersion).not.toHaveBeenCalled()
})
it('a different build of the same semantic version uses the requested release id', async () => {
	stub.version.mockReturnValue('0.8.39+commit.00000000.Emscripten.clang')
	await local()
	expect(stub.loadRemoteVersion).toHaveBeenCalledWith('v0.8.39+commit.ce47f2c8', expect.any(Function))
})
it('a longer commit prefix is not an exact bundled match', async () => {
	stub.version.mockReturnValue('0.8.39+commit.ce47f2c80.Emscripten.clang')
	await local()
	expect(stub.loadRemoteVersion).toHaveBeenCalledTimes(1)
})
it('an unknown release is rejected before reading compiler metadata', async () => {
	await expect(createSolc('1.0.0' as Parameters<typeof createSolc>[0])).rejects.toThrow('Unknown solc release 1.0.0')
	expect(stub.version).not.toHaveBeenCalled()
	expect(stub.loadRemoteVersion).not.toHaveBeenCalled()
})
it('an alternate compiler returned by the loader handles object inputs itself', async () => {
	const other = vi.fn(() => '{"sources":{"other":{"id":5}}}')
	stub.loadRemoteVersion.mockImplementation((_, done) => done(null, { compile: other }))
	const compiler = await createSolc('0.8.35')
	expect(compiler.compile(request)).toEqual({ sources: { other: { id: 5 } } })
	expect(stub.compile).not.toHaveBeenCalled()
})
it('two pending compiler loads retain independent adapters when completed in reverse order', async () => {
	const pending = new Map<string, (error: Error | null, compiler?: unknown) => void>()
	stub.loadRemoteVersion.mockImplementation((id, done) => {
		pending.set(id, done)
	})
	const first = createSolc('0.8.38')
	const second = createSolc('0.8.37')
	pending.get('v0.8.37+commit.f401782d')!(null, { compile: () => 'second' })
	pending.get('v0.8.38+commit.1835d247')!(null, { compile: () => 'first' })
	expect((await first).compile('{}')).toBe('first')
	expect((await second).compile('{}')).toBe('second')
})
