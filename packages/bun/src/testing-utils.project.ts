import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, vi } from 'vitest'
import { bunPluginTevm } from './index.js'
import { type Hooks, install, type Result } from './testing-utils.hooks.js'

// Only the two Bun-specific handle methods are adapted for Vitest's Node runtime.
export function diskFile(path: string): { exists: () => Promise<boolean>; text: () => Promise<string> } {
	return {
		exists: () =>
			access(path).then(
				() => true,
				() => false,
			),
		text: () => readFile(path, 'utf8'),
	}
}
export const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
export interface Project {
	root: string
	path: (file: string) => string
	write: (file: string, contents: string) => void
	start: () => Promise<Hooks>
	compile: (name: string) => Promise<Result>
	consume: (result: Result) => Promise<Record<string, unknown>>
	cache: (name: string, file: string) => string
	close: () => void
}
export function project(): Project {
	const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
	mkdirSync(tmp, { recursive: true })
	const root = mkdtempSync(join(tmp, 'bun-loader-'))
	let serial = 0
	const path = (name: string) => join(root, name)
	const write = (file: string, contents: string) => {
		mkdirSync(dirname(path(file)), { recursive: true })
		writeFileSync(path(file), contents)
	}
	write('tsconfig.json', JSON.stringify({ compilerOptions: { plugins: [{ name: '@tevm/ts-plugin' }] } }))
	const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
	const start = () => install(bunPluginTevm({}))
	const cache = (name: string, file: string) => join(root, '.tevm', name, file)
	return {
		root,
		path,
		write,
		start,
		cache,
		compile: async (name) => {
			const host = await start()
			const result = await host.load(path(name))
			await vi.waitFor(
				() => {
					expect(JSON.parse(readFileSync(cache(name, 'metadata.json'), 'utf8'))).toHaveProperty('artifactsHash')
					expect(readFileSync(cache(name, 'contract.mjs'), 'utf8')).toBe(result.contents)
				},
				{ timeout: 5000 },
			)
			return result
		},
		consume: async (result) => {
			const filename = `generated-${String(++serial)}.mjs`
			write(filename, result.contents)
			return import(/* @vite-ignore */ pathToFileURL(path(filename)).href)
		},
		close: () => {
			cwd.mockRestore()
			rmSync(root, { recursive: true, force: true })
		},
	}
}
