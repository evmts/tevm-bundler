import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type BundlerResult, bundler, type FileAccessObject } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import type { IScriptSnapshot, VirtualCode } from '@volar/language-core'
import { runSync } from 'effect/Effect'
import solc from 'solc'
import { hashText } from './hashText.js'
import { loadProjectConfig } from './loadProjectConfig.js'

const createSnapshot = (text: string): IScriptSnapshot => ({
	getText: (start, end) => text.substring(start, end),
	getLength: () => text.length,
	getChangeRange: () => undefined,
})

// Solc reports UTF-8 byte offsets. Volar and TypeScript use UTF-16 code units.
const contractMappings = (source: string, fileName: string, { asts, code }: BundlerResult): VirtualCode['mappings'] => {
	const ast = asts?.[fileName]
	if (ast?.nodeType !== 'SourceUnit') return []

	// The runtime emits either an exported constant or an alias for reserved names.
	const exports = new Map<string, number>()
	for (const match of code.matchAll(/^export (?:const |\{ [\w$]+ as )([\w$]+)/gm)) {
		const name = match[1]
		if (name) exports.set(name, match.index + match[0].length - name.length)
	}

	const bytes = Buffer.from(source)
	const mappings: VirtualCode['mappings'] = []
	for (const node of ast.nodes) {
		if (node.nodeType !== 'ContractDefinition' || !node.nameLocation) continue
		const start = Number.parseInt(node.nameLocation, 10)
		const generated = exports.get(node.name)
		if (generated === undefined || bytes.toString('utf8', start, start + node.name.length) !== node.name) continue

		mappings.push({
			sourceOffsets: [bytes.toString('utf8', 0, start).length],
			generatedOffsets: [generated],
			lengths: [node.name.length],
			data: { semantic: true, navigation: true },
		})
	}
	return mappings
}

export class SolFile implements VirtualCode {
	readonly id = 'tevm-solidity'
	readonly languageId = 'typescript'
	mappings: VirtualCode['mappings'] = []
	embeddedCodes: VirtualCode[] = []
	snapshot: IScriptSnapshot

	constructor(
		public readonly fileName: string,
		sourceSnapshot: IScriptSnapshot,
	) {
		this.snapshot = createSnapshot('')
		this.update(sourceSnapshot)
	}

	/**
	 * Recompiles the open document. An exception here ends the server process, and a document is often
	 * invalid while it is being edited, so a failure is logged and the last view is kept.
	 */
	public update(sourceSnapshot: IScriptSnapshot) {
		try {
			this.snapshot = this.compile(sourceSnapshot)
		} catch (error) {
			// The old generated view is still useful to imports, but its source offsets are stale.
			this.mappings = []
			console.error(`Unable to compile ${this.fileName}. Keeping the last view that compiled.`, error)
		}
	}

	private compile(sourceSnapshot: IScriptSnapshot): IScriptSnapshot {
		const { projectRoot, config: c } = runSync(loadProjectConfig(this.fileName))
		const snapshotText = sourceSnapshot.getText(0, sourceSnapshot.getLength())
		const snapshotMtimeMs = hashText(snapshotText)
		const activeFilePath = path.resolve(this.fileName)
		const isActiveFile = (fileName: string) =>
			path.resolve(fileName) === activeFilePath || path.resolve(projectRoot, fileName) === activeFilePath
		const fao = {
			exists: async (fileName: string) => isActiveFile(fileName) || existsSync(fileName),
			existsSync: (fileName: string) => isActiveFile(fileName) || existsSync(fileName),
			mkdir,
			mkdirSync,
			readFile: (fileName: string, encoding: BufferEncoding) => {
				if (isActiveFile(fileName)) {
					return Promise.resolve(snapshotText)
				}
				return readFile(fileName, { encoding })
			},
			readFileSync: (fileName: string, encoding: BufferEncoding) => {
				if (isActiveFile(fileName)) {
					return snapshotText
				}
				return readFileSync(fileName, { encoding })
			},
			stat: async (fileName: string) => {
				if (!isActiveFile(fileName)) {
					return stat(fileName)
				}
				try {
					return { ...(await stat(fileName)), mtimeMs: snapshotMtimeMs } as Awaited<ReturnType<typeof stat>>
				} catch (_e) {
					return { mtimeMs: snapshotMtimeMs } as any
				}
			},
			statSync: (fileName: string) => {
				if (!isActiveFile(fileName)) {
					return statSync(fileName)
				}
				try {
					return { ...statSync(fileName), mtimeMs: snapshotMtimeMs } as ReturnType<typeof statSync>
				} catch (_e) {
					return { mtimeMs: snapshotMtimeMs } as any
				}
			},
			writeFile,
			writeFileSync,
		} as unknown as FileAccessObject
		const cache = createCache(c.cacheDir, fao, projectRoot)
		const b = bundler(c, console, fao, solc, cache)
		const tsFile = b.resolveTsModuleSync(this.fileName, projectRoot, true, false)
		this.mappings = contractMappings(snapshotText, activeFilePath, tsFile)
		return createSnapshot(tsFile.code)
	}
}
