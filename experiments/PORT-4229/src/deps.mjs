import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The experiment installs nothing. It borrows what the workspace packages it is compared with already resolve. */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const lspRequire = createRequire(path.join(repoRoot, 'packages/lsp/package.json'))
const bundlerRequire = createRequire(path.join(repoRoot, 'packages/base-bundler/package.json'))

export const ts = lspRequire('typescript')
export const solcPath = lspRequire.resolve('solc')
export const loadSolc = () => lspRequire('solc')

const runtimeUrl = pathToFileURL(path.join(repoRoot, 'packages/runtime/dist/index.js')).href
const { generateRuntime } = await import(runtimeUrl)
const { runSync } = bundlerRequire('effect/Effect')

/** Typed module text for a set of contracts, produced by the code generator that production already uses. */
export const generateDts = (abis) =>
	runSync(
		generateRuntime(
			Object.fromEntries([...abis].map(([contractName, abi]) => [contractName, { contractName, abi, userdoc: {} }])),
			'dts',
			false,
			'@tevm/contract',
		),
	)

export const readText = (file) => {
	try {
		return readFileSync(file, 'utf8')
	} catch {
		return undefined
	}
}

export const listFiles = (root, extension) => {
	const found = []
	const visit = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
			const full = path.join(dir, entry.name)
			if (entry.isDirectory()) visit(full)
			else if (entry.name.endsWith(extension)) found.push(full)
		}
	}
	if (existsSync(root)) visit(root)
	return found.sort()
}
