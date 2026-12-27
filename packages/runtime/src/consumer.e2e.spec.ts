import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { generateRuntime } from './index.js'

// A virtual TypeScript project models the package boundary without requiring a
// generated file on disk, an installed contract package or a running bundler.
const library = `
export type Contract<N,A,Address,B,D,Extra> = {name:N, signatures:A, bytecode:B, deployedBytecode:D}
export declare function createContract<const T extends {name:string}>(input:T): Contract<
 T["name"], T extends {abi:infer A} ? A : T extends {humanReadableAbi:infer H} ? H : never, undefined,
 T extends {bytecode:infer B} ? B : undefined, T extends {deployedBytecode:infer D} ? D : undefined, undefined>
`
const globals = `
interface Array<T> { readonly length:number; [index:number]:T }
interface ReadonlyArray<T> { readonly length:number; readonly [index:number]:T }
interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {}
interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}
`
const read = {
	name: 'read',
	type: 'function',
	stateMutability: 'view',
	inputs: [],
	outputs: [{ type: 'uint256', name: '' }],
}
const signal = {
	name: 'Tick',
	type: 'event',
	anonymous: true,
	inputs: [{ type: 'uint32', name: 'index', indexed: true }],
}
const records = {
	default: { abi: [read], evm: { bytecode: { object: '00' }, deployedBytecode: { object: '01' } } },
	_tevm_default: { abi: [] },
	createContract: { abi: [signal, read] },
	Contract: { abi: [] },
	Book: { abi: [read], evm: { bytecode: { object: 'aa' } } },
	_Book: { abi: [], evm: { deployedBytecode: { object: 'bb' } } },
	_nameBook: { abi: [] },
	_abiBook: { abi: [signal] },
} as unknown as Artifacts
const imports = `import Primary, { _tevm_default as Other, createContract as EventSource, Contract as Alias, Book, _Book as Mirror, _nameBook as Name, _abiBook as Abi, artifacts } from './generated'`
const cases = [
	[
		'default import and its occupied helper keep different names',
		`const a:'default'=Primary.name; const b:'_tevm_default'=Other.name`,
	],
	['a type-import collision can be consumed as a value', `const name:'Contract'=Alias.name`],
	[
		'the createContract export remains importable under another local name',
		`const name:'createContract'=EventSource.name`,
	],
	[
		'a named return signature is a literal tuple entry',
		`const signature:'function read() view returns (uint256)'=Book.signatures[0]`,
	],
	[
		'anonymous event metadata retains indexed and anonymous literal flags',
		`const yes:true=EventSource.signatures[0].anonymous; const indexed:true=EventSource.signatures[0].inputs[0].indexed`,
	],
	[
		'a second ABI member keeps its structured form alongside an anonymous event',
		`const member:'function'=EventSource.signatures[1].type`,
	],
	[
		'alias helper collisions preserve independent declaration ABI lengths',
		`const first:0=Name.signatures.length; const second:1=Abi.signatures.length`,
	],
	[
		'raw artifacts are accessible under unmodified public names',
		`const result:string=artifacts.default.evm.bytecode.object; const flag:boolean=artifacts.createContract.abi[0].anonymous!`,
	],
	[
		'creation-only contracts report no deployed code',
		`const creation:string=Book.bytecode; const absent:undefined=Book.deployedBytecode`,
	],
	[
		'runtime-only contracts report no creation code',
		`const absent:undefined=Mirror.bytecode; const deployed:string=Mirror.deployedBytecode`,
	],
	[
		'the default contract exposes both deployment fields',
		`const a:string=Primary.bytecode; const b:string=Primary.deployedBytecode`,
	],
	[
		'interface contracts have no bytecode even in a script module',
		`const first:undefined=Alias.bytecode; const second:undefined=Alias.deployedBytecode`,
	],
] as const

function check(mode: 'ts' | 'dts', consumer: string, code = true, artifacts = records) {
	const extension = mode === 'ts' ? '.ts' : '.d.ts'
	const generated = runSync(generateRuntime(artifacts, mode, code, '@tevm/contract'))
	const files = new Map([
		['/globals.d.ts', globals],
		['/contract.d.ts', library],
		['/generated' + extension, generated],
		['/consumer.ts', consumer],
	])
	const options: ts.CompilerOptions = {
		noLib: true,
		types: [],
		strict: true,
		noEmit: true,
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
	}
	const host: ts.CompilerHost = {
		getCurrentDirectory: () => '/',
		getCanonicalFileName: (name) => name,
		getDefaultLibFileName: () => '/globals.d.ts',
		getNewLine: () => '\n',
		useCaseSensitiveFileNames: () => true,
		writeFile: () => {
			throw new Error('unexpected emit')
		},
		fileExists: (file) => files.has(file),
		readFile: (file) => files.get(file),
		getSourceFile: (file, language) => {
			const source = files.get(file)
			return source === undefined ? undefined : ts.createSourceFile(file, source, language)
		},
		resolveModuleNames: (names) =>
			names.map((name) => {
				if (name === '@tevm/contract') return { resolvedFileName: '/contract.d.ts', extension: ts.Extension.Dts }
				if (name === './generated')
					return {
						resolvedFileName: '/generated' + extension,
						extension: mode === 'ts' ? ts.Extension.Ts : ts.Extension.Dts,
					}
				return undefined
			}),
	}
	const program = ts.createProgram([...files.keys()], options, host)
	const diagnostics = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()]
	return diagnostics.map((d) => ({
		file: d.file?.fileName,
		code: d.code,
		message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
	}))
}
for (const [label, statement] of cases) {
	it(label, () => {
		for (const mode of ['ts', 'dts'] as const) expect(check(mode, imports + '\n' + statement)).toEqual([])
	})
}
it('interface mode removes deployment fields without removing raw metadata', () => {
	for (const mode of ['ts', 'dts'] as const) {
		expect(
			check(
				mode,
				imports + '\nconst a:undefined=Primary.bytecode; const b:string=artifacts.default.evm.bytecode.object',
				false,
			),
		).toEqual([])
	}
})
it('an artifacts contract is imported directly rather than as the raw compilation aggregate', () => {
	const artifacts = { artifacts: { abi: [] }, Coin: { abi: [] } } as unknown as Artifacts
	for (const mode of ['ts', 'dts'] as const) {
		expect(
			check(mode, "import {artifacts} from './generated'; const name:'artifacts'=artifacts.name", true, artifacts),
		).toEqual([])
	}
})
it('private configuration identifiers are unavailable to consumers', () => {
	for (const mode of ['ts', 'dts'] as const) {
		const issues = check(mode, "import { __Book } from './generated'")
		expect(issues).toEqual([
			expect.objectContaining({ file: '/consumer.ts', message: expect.stringContaining('__Book') }),
		])
	}
})
it('wrong literal names produce a type error at the consumer boundary', () => {
	for (const mode of ['ts', 'dts'] as const) {
		const issues = check(mode, imports + "\nconst name:'Book'=Mirror.name")
		expect(issues).toEqual([expect.objectContaining({ file: '/consumer.ts', code: 2322 })])
	}
})
