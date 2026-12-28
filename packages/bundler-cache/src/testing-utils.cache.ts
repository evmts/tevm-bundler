import * as fs from 'node:fs'
import * as io from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedArtifacts } from '@tevm/compiler'
import { createCache } from './index.js'
import type { FileAccessObject } from './types.js'

export const disk: FileAccessObject = {
	existsSync: fs.existsSync,
	exists: async (path) => fs.existsSync(path),
	readFileSync: (path, encoding) => fs.readFileSync(path, encoding),
	readFile: (path, encoding) => io.readFile(path, encoding),
	writeFileSync: fs.writeFileSync,
	writeFile: io.writeFile,
	statSync: fs.statSync,
	stat: io.stat,
	mkdirSync: fs.mkdirSync,
	mkdir: io.mkdir,
	renameSync: fs.renameSync,
	rename: io.rename,
}

export const timestamp = 1700000000
export function replace(path: string, text: string, time = timestamp) {
	fs.writeFileSync(path, text)
	fs.utimesSync(path, time, time)
}

type Metadata = {
	files: Record<string, { size: number; mtimeMs: number; contentHash?: string }>
	version: string
	projectRoot?: string
	compileFingerprint?: string
	artifactsHash?: string
}
type Cache = ReturnType<typeof createCache>
interface Workspace {
	root: string
	entry: string
	dep: string
	leaf: string
	paths: string[]
	dir: string
	metadata: string
	artifact: string
	open: (files?: FileAccessObject, cacheDir?: string) => Cache
	cache: Cache
	build: (notice?: string, sources?: string[]) => ResolvedArtifacts
	info: () => Metadata
	patch: (updates: Record<string, unknown>) => void
	both: (id?: string, fp?: string) => Promise<(ResolvedArtifacts | undefined)[]>
	cleanup: () => void
}
export function fixture(): Workspace {
	const root = fs.mkdtempSync(join(tmpdir(), 'tevm-cache-case-'))
	const folder = join(root, 'contracts')
	fs.mkdirSync(folder)
	const entry = join(folder, 'Box.sol'),
		dep = join(folder, 'Base.sol'),
		leaf = join(folder, 'Value.sol')
	const paths = [entry, dep, leaf]
	replace(entry, 'import "./Base.sol";\ncontract Box is Base {}\n')
	replace(dep, 'import "./Value.sol";\ncontract Base is Value {}\n')
	replace(leaf, '// café\ncontract Value {}\n')
	const build = (notice = 'First build', sources = paths): ResolvedArtifacts => {
		const modules: ResolvedArtifacts['modules'] = {}
		const input: NonNullable<ResolvedArtifacts['solcInput']> = { language: 'Solidity', sources: {} }
		for (const [i, id] of sources.entries()) {
			const rawCode = fs.readFileSync(id, 'utf8')
			const next = sources[i + 1]
			const code = rawCode.replace('"./', `${JSON.stringify(folder).slice(0, -1)}/`)
			modules[id] = { id, rawCode, code, importedIds: next ? [next] : [] }
			input.sources[id] = { content: code }
		}
		const bytecode = {
			object: '6000',
			opcodes: 'PUSH1 0x0',
			sourceMap: '1:2:0',
			generatedSources: [],
			functionDebugData: {},
			linkReferences: {},
		}
		return {
			artifacts: {
				Box: {
					contractName: 'Box',
					abi: [
						{
							type: 'function',
							name: 'value',
							stateMutability: 'view',
							inputs: [],
							outputs: [{ name: 'n', type: 'uint256' }],
						},
					],
					userdoc: { kind: 'user', version: 1, notice, methods: { 'value()': { notice: 'Current value' } } },
					evm: {
						assembly: '',
						legacyAssembly: {},
						bytecode,
						deployedBytecode: { ...bytecode, object: '00', opcodes: 'STOP' },
						methodIdentifiers: {},
						gasEstimates: {
							creation: { codeDepositCost: '200', executionCost: '5', totalCost: '205' },
							external: { 'value()': 'infinite' },
							internal: {},
						},
					},
				},
			},
			modules,
			solcInput: input,
			solcOutput: { sources: {}, contracts: {}, errors: [] },
		}
	}
	const dir = join(root, '.tevm', 'contracts', 'Box.sol')
	const metadata = join(dir, 'metadata.json')
	const artifact = join(dir, 'artifacts.json')
	const open = (files: FileAccessObject = disk, cacheDir = '.tevm') => createCache(cacheDir, files, root)
	const cache = open()
	const info = (): Metadata => JSON.parse(fs.readFileSync(metadata, 'utf8'))
	const patch = (updates: Record<string, unknown>) =>
		fs.writeFileSync(metadata, JSON.stringify({ ...info(), ...updates }))
	const both = async (id = entry, fp?: string) => [cache.readArtifactsSync(id, fp), await cache.readArtifacts(id, fp)]
	const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
	return { root, entry, dep, leaf, paths, dir, metadata, artifact, open, cache, build, info, patch, both, cleanup }
}
