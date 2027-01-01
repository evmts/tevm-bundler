import path from 'node:path'
import { contractConsumer, ts } from './dependencies.mjs'

export const compilerOptions = {
	strict: true,
	noEmit: true,
	module: ts.ModuleKind.NodeNext,
	target: ts.ScriptTarget.ES2022,
	skipLibCheck: true,
	types: [],
	lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
}

/** Type-checks virtual files and returns their diagnostics with the checker's work counters. */
export const typecheck = (files) => {
	const sources = new Map(Object.entries(files).map(([name, text]) => [path.join(contractConsumer, name), text]))
	const host = ts.createCompilerHost(compilerOptions)
	const { getSourceFile, fileExists, readFile } = host
	host.getSourceFile = (name, options, ...rest) =>
		sources.has(name)
			? ts.createSourceFile(name, sources.get(name), options, true)
			: getSourceFile.call(host, name, options, ...rest)
	host.fileExists = (name) => sources.has(name) || fileExists.call(host, name)
	host.readFile = (name) => sources.get(name) ?? readFile.call(host, name)
	const program = ts.createProgram([...sources.keys()], compilerOptions, host)
	const diagnostics = [...sources.keys()].flatMap((name) => {
		// skipLibCheck would hide mistakes inside the declarations under test, so ask for those explicitly.
		const file = program.getSourceFile(name)
		return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((diagnostic) => ({
			file: path.basename(name),
			line: file.getLineAndCharacterOfPosition(diagnostic.start).line + 1,
			code: diagnostic.code,
			message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').slice(0, 500),
		}))
	})
	return { diagnostics, instantiations: program.getInstantiationCount(), types: program.getTypeCount() }
}

/** A language service over one editable file and the declarations of the contract it imports. */
export const openEditor = (declarations, text) => {
	const user = path.join(contractConsumer, 'editor.ts')
	const contract = path.join(contractConsumer, 'Contract.sol.d.ts')
	const files = new Map([
		[user, { version: 0, text }],
		[contract, { version: 0, text: declarations }],
	])
	/** @type {import('typescript').LanguageServiceHost} */
	const host = {
		getScriptFileNames: () => [user],
		getScriptVersion: (name) => String(files.get(name)?.version ?? 0),
		getScriptSnapshot: (name) => {
			const content = files.get(name)?.text ?? ts.sys.readFile(name)
			return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
		},
		getCurrentDirectory: () => contractConsumer,
		getCompilationSettings: () => compilerOptions,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		fileExists: (name) => files.has(name) || ts.sys.fileExists(name),
		readFile: (name) => files.get(name)?.text ?? ts.sys.readFile(name),
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories,
		realpath: ts.sys.realpath,
		// The TypeScript plugin resolves a `.sol` import to generated declarations in the same way.
		resolveModuleNameLiterals: (literals, containing, redirected, options) =>
			literals.map((literal) =>
				literal.text === './Contract.sol'
					? { resolvedModule: { resolvedFileName: contract, extension: ts.Extension.Dts } }
					: ts.resolveModuleName(
							literal.text,
							containing,
							options,
							ts.sys,
							undefined,
							redirected,
							ts.ModuleKind.ESNext,
						),
			),
	}
	const service = ts.createLanguageService(host, ts.createDocumentRegistry())
	return {
		service,
		user,
		edit: (next) => {
			const file = /** @type {{ version: number, text: string }} */ (files.get(user))
			file.text = next
			file.version++
		},
	}
}

/** The `abi` type that `@tevm/contract` computes from each list of signature strings, as text. */
const parsedAbis = (lists) => {
	const file = path.join(contractConsumer, 'signatures.ts')
	const aliasesText = lists.map(
		(signatures, i) => `export type T${i} = Contract<'X', readonly ${JSON.stringify(signatures)}>['abi']\n`,
	)
	const text = `import type { Contract } from '@tevm/contract'\n${aliasesText.join('')}`
	const host = ts.createCompilerHost(compilerOptions)
	const { getSourceFile } = host
	host.getSourceFile = (name, ...rest) =>
		name === file ? ts.createSourceFile(name, text, rest[0], true) : getSourceFile.call(host, name, ...rest)
	const program = ts.createProgram([file], compilerOptions, host)
	const checker = program.getTypeChecker()
	const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias
	return program
		.getSourceFile(file)
		.statements.filter(ts.isTypeAliasDeclaration)
		.map((alias) => checker.typeToString(checker.getTypeAtLocation(alias), undefined, flags))
}

/**
 * Signatures that the string parser inside `@tevm/contract`'s types cannot read. It reports
 * them in the type itself, as `Error:` text, `unknown` or `never`, so callers see no diagnostic.
 */
export const unparsedSignatures = (signatures) => {
	const types = parsedAbis(signatures.map((signature) => [signature]))
	return new Set(signatures.filter((_, i) => /Error:|\bnever\b|\bunknown\b/.test(types[i])))
}

/** For each list of signatures, whether one of them turns the type of the whole ABI into `never`. */
export const isWholeAbiLost = (lists) => parsedAbis(lists).map((type) => type === 'never')
