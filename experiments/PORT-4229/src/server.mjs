import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { SolidityIndex } from './index.mjs'
import { createPositions, createRpc } from './rpc.mjs'
import { SolcIndex } from './solcIndex.mjs'
import { Workspace } from './workspace.mjs'

/**
 * Language server of the experiment. `--index=live` (default) uses the error-tolerant index and keeps solc in a
 * worker as the authority for Solidity diagnostics. `--index=solc` is the same server on solc output only.
 */
const useSolc = process.argv.includes('--index=solc')
const toFile = (uri) => fileURLToPath(uri)
const toUri = (file) => pathToFileURL(file).href

let workspace
let compiler
let running
let queued
let jobs = 0
const versions = new Map()
const published = new Set()

const positionsOf = (file) => createPositions(workspace.text(file) ?? '')
const rangeOf = (positions, { s, e }) => ({ start: positions.position(s), end: positions.position(e) })
const location = ({ file, s, e }) => ({ uri: toUri(file), range: rangeOf(positionsOf(file), { s, e }) })

const publish = (file, problems) => {
	const positions = positionsOf(file)
	if (problems.length) published.add(file)
	else published.delete(file)
	rpc.notify('textDocument/publishDiagnostics', {
		uri: toUri(file),
		version: versions.get(file),
		diagnostics: problems.map(({ s, e, severity = 1, message, code, source }) => ({
			range: rangeOf(positions, { s, e }),
			severity,
			message,
			code,
			source,
		})),
	})
}

const syntaxProblems = (file) =>
	(workspace.index.unit(file)?.errors ?? []).map((error) => ({ ...error, source: 'tevm' }))

const publishTypeScript = () => {
	for (const file of workspace.tsFiles) {
		const problems = workspace.tsDiagnostics(file).map((problem) => ({ ...problem, source: 'ts' }))
		// Broken callers are reported even when their file is not open.
		if (versions.has(file) || published.has(file) || problems.length) publish(file, problems)
	}
}

const pump = () => {
	if (running || !queued) return
	running = queued
	queued = undefined
	compiler.postMessage(running.job)
}
const compile = (file) => {
	const sources = {}
	for (const other of workspace.index.closure(file)) sources[other] = { content: workspace.text(other) }
	const remappings = workspace.index.compilerRemappings(Object.keys(sources))
	queued = { file, version: versions.get(file), job: { id: ++jobs, sources, remappings } }
	pump()
}
const onCompiled = ({ problems }) => {
	const { file, version } = running
	running = undefined
	if (versions.get(file) === version) {
		const own = problems.filter((problem) => problem.file === file)
		publish(file, own.length ? own.map((problem) => ({ ...problem, source: 'solc' })) : syntaxProblems(file))
	}
	pump()
}

const update = (file, text) => {
	const observable = workspace.setText(file, text)
	if (file.endsWith('.sol')) {
		const problems = syntaxProblems(file)
		if (problems.length) publish(file, problems)
		compile(file)
	}
	return observable
}

const locate = ({ textDocument, position }) => {
	const file = toFile(textDocument.uri)
	return [file, positionsOf(file).offset(position)]
}

const rpc = createRpc(process.stdin, process.stdout, {
	initialize: ({ rootUri, workspaceFolders }) => {
		const root = toFile(rootUri ?? workspaceFolders[0].uri)
		workspace = new Workspace({ root, Index: useSolc ? SolcIndex : SolidityIndex })
		compiler = new Worker(new URL('./solcWorker.mjs', import.meta.url))
		compiler.on('message', onCompiled)
		return {
			capabilities: {
				textDocumentSync: 1,
				definitionProvider: true,
				referencesProvider: true,
				renameProvider: { prepareProvider: true },
			},
		}
	},
	shutdown: () => null,
	exit: () => process.exit(0),
	'textDocument/didOpen': ({ textDocument }) => {
		const file = toFile(textDocument.uri)
		versions.set(file, textDocument.version)
		update(file, textDocument.text)
		publishTypeScript()
	},
	'textDocument/didChange': ({ textDocument, contentChanges }) => {
		const file = toFile(textDocument.uri)
		versions.set(file, textDocument.version)
		if (update(file, contentChanges.at(-1).text)) publishTypeScript()
	},
	'textDocument/didClose': ({ textDocument }) => {
		const file = toFile(textDocument.uri)
		versions.delete(file)
		if (workspace.reload(file)) publishTypeScript()
	},
	'workspace/didChangeWatchedFiles': ({ changes }) => {
		const changed = changes.map(({ uri }) => toFile(uri)).filter((file) => !versions.has(file))
		if (changed.map((file) => workspace.reload(file)).some(Boolean)) publishTypeScript()
	},
	'textDocument/definition': (params) => workspace.definition(...locate(params)).map(location),
	'textDocument/references': (params) => {
		const found = workspace.references(...locate(params))
		if (!found) return null
		return [...(params.context?.includeDeclaration ? found.declarations : []), ...found.refs].map(location)
	},
	'textDocument/prepareRename': (params) => {
		const [file, offset] = locate(params)
		const found = workspace.targetsAt(file, offset)
		return found ? { range: rangeOf(positionsOf(file), found), placeholder: found.name } : null
	},
	'textDocument/rename': (params) => {
		const edits = workspace.rename(...locate(params), params.newName)
		return {
			documentChanges: [...edits].map(([file, list]) => {
				const positions = positionsOf(file)
				return {
					textDocument: { uri: toUri(file), version: versions.get(file) ?? null },
					edits: list.map((edit) => ({ range: rangeOf(positions, edit), newText: edit.newText })),
				}
			}),
		}
	},
})
process.stdin.on('end', () => process.exit(0))
