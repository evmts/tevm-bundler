import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type Cache, createCache } from '@tevm/bundler-cache'
import { defaultConfig, type ResolvedCompilerConfig } from '@tevm/config'
import solc from 'solc'
import { bundler } from './bundler.js'

export const files = {
	existsSync,
	readFileSync,
	writeFileSync,
	mkdirSync,
	statSync,
	exists: async (path: string) => existsSync(path),
	readFile: (path: string, encoding: BufferEncoding) => readFile(path, { encoding }),
	writeFile,
	mkdir,
	stat,
}
interface Project {
	root: string
	entry: string
	cache: Cache
	write: (body: string, file?: string) => string
	open: (
		pkg?: 'tevm/contract' | '@tevm/contract',
		config?: Partial<ResolvedCompilerConfig>,
	) => ReturnType<typeof bundler>
	drain: () => Promise<void>
	dispose: () => Promise<void>
	errors: unknown[]
	builds: () => number
}
export function project(): Project {
	const root = mkdtempSync(join(tmpdir(), 'base-bundler-output-'))
	const entry = join(root, 'Entry.sol')
	const cache = createCache('.tevm', files, root)
	const pending: Promise<string>[] = []
	const track = (job: Promise<string>) => {
		pending.push(job)
		return job
	}
	const tracked = {
		...cache,
		writeArtifacts: (...args: Parameters<typeof cache.writeArtifacts>) => track(cache.writeArtifacts(...args)),
		writeDts: (...args: Parameters<typeof cache.writeDts>) => track(cache.writeDts(...args)),
		writeMjs: (...args: Parameters<typeof cache.writeMjs>) => track(cache.writeMjs(...args)),
	}
	let revision = 0
	const write = (body: string, file = 'Entry.sol') => {
		const path = join(root, file)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${body}\n`)
		const time = 1700000000 + ++revision
		utimesSync(path, time, time)
		return path
	}
	let builds = 0
	const errors: unknown[] = []
	const log = {
		warn: () => {},
		info: () => {},
		log: () => {},
		error: (error: unknown) => {
			errors.push(error)
		},
	}
	// Preserve the compiler's overloaded input signatures while observing real calls.
	const compiler: Parameters<typeof bundler>[3] = solc
	const compile = new Proxy(compiler.compile, {
		apply(target, receiver, args) {
			builds++
			return Reflect.apply(target, receiver, args)
		},
	})
	const open = (
		pkg: 'tevm/contract' | '@tevm/contract' = '@tevm/contract',
		config: Partial<ResolvedCompilerConfig> = {},
	) =>
		bundler(
			{ ...defaultConfig, ...config },
			log,
			files,
			{
				...compiler,
				compile,
			},
			tracked,
			pkg,
		)
	const drain = async () => {
		await Promise.all(pending.splice(0))
	}
	const dispose = async () => {
		await Promise.allSettled(pending)
		rmSync(root, { recursive: true, force: true })
	}
	return { root, entry, cache, write, open, drain, dispose, errors, builds: () => builds }
}
