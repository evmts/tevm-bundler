import path from 'node:path'
import ts from 'typescript'
import { isRead, root, sample } from './fixtures.mjs'

const directory = path.join(root, '__virtual__')
export const options = {
	strict: true,
	noEmit: true,
	skipLibCheck: true,
	allowArbitraryExtensions: true,
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	types: [],
}

/** Library files never change during a run, and parsing them is most of the cost of a small program. */
const libraries = new Map()

/** Type-checks in-memory files next to the experiment, so imports resolve to its node_modules. */
export const check = (files, roots, overrides = {}) => {
	const settings = { ...options, ...overrides }
	const host = ts.createCompilerHost(settings)
	const virtual = new Map(Object.entries(files).map(([name, text]) => [path.join(directory, name), text]))
	const { fileExists, readFile, getSourceFile, directoryExists } = host
	host.fileExists = (file) => virtual.has(file) || fileExists(file)
	host.readFile = (file) => virtual.get(file) ?? readFile(file)
	host.directoryExists = (name) => name === directory || directoryExists(name)
	host.getSourceFile = (file, version) => {
		if (virtual.has(file)) return ts.createSourceFile(file, virtual.get(file), version, true)
		if (!libraries.has(file)) libraries.set(file, getSourceFile.call(host, file, version))
		return libraries.get(file)
	}
	const program = ts.createProgram(
		roots.map((name) => path.join(directory, name)),
		settings,
		host,
	)
	const diagnostics = roots.flatMap((name) => {
		const file = program.getSourceFile(path.join(directory, name))
		return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((diagnostic) => {
			const line = file.getLineAndCharacterOfPosition(diagnostic.start).line
			const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
			return { file: name, line, code: diagnostic.code, text: file.text.split('\n')[line], message }
		})
	})
	return { diagnostics, program }
}

/** `[kind, name, overloads]` for every method, grouped as the kernel groups them. */
export const methods = (abi) => {
	const groups = new Map()
	for (const item of abi.filter(({ type }) => type === 'function')) {
		const key = `${isRead(item) ? 'read' : 'write'} ${item.name}`
		groups.set(key, [...(groups.get(key) ?? []), item])
	}
	return Array.from(groups, ([key, overloads]) => [...key.split(' '), overloads])
}

/** The consumer every measurement uses: import each contract and call up to `limit` methods. */
export const consumer = (corpus, names, limit) =>
	names
		.map((name) => {
			const calls = methods(corpus[name].abi)
				.slice(0, limit)
				.map(([kind, method, [{ inputs }]], i) => {
					const parameters = inputs.map((input) => sample(input).source).join(', ')
					return `export const ${name}_${i} = ${name}.${kind}[${JSON.stringify(method)}](${parameters})\n`
				})
			return `import { ${name} } from './${name}.sol'\n${calls.join('')}`
		})
		.join('')
