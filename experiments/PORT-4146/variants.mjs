/**
 * The three designs under comparison, behind one interface.
 *
 *   original   production base-bundler and bundler-cache, unmodified
 *   improved   the same code with the best fix available without changing source names: validation
 *              ignores mtime (size and content hash still decide) and solc loads only on a miss
 *   candidate  canonical source names and the content-addressed store
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { bundler } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { createLazySolc, createPortableBundler } from './portableBundler.mjs'
import { createStore } from './store.mjs'

const requireSolc = createRequire(new URL('../../packages/base-bundler/package.json', import.meta.url))
export const config = {
	remappings: {},
	libs: [],
	jsonAsConst: [],
	foundryProject: false,
	debug: false,
	cacheDir: '.tevm',
}

const fao = {
	existsSync,
	exists: async (file) => existsSync(file),
	readFile,
	readFileSync,
	writeFile,
	writeFileSync,
	stat,
	statSync,
	mkdir,
	mkdirSync,
	rename,
}
const withoutMtime = ({ size }) => ({ size, mtimeMs: 0 })
const contentOnlyFao = {
	...fao,
	stat: async (file) => withoutMtime(await stat(file)),
	statSync: (file) => withoutMtime(statSync(file)),
}

/**
 * @param {'original' | 'improved' | 'candidate'} variant
 * @param {{ root: string, storeDir?: string, upstream?: string, logger?: object, config?: object, settings?: object }} options
 *   `settings` is merged into the solc settings of every variant; the correctness oracle uses it.
 */
export const createVariant = (variant, { root, storeDir, upstream, logger = console, config: overrides, settings }) => {
	const stats = { compiles: 0 }
	const merged = { ...config, ...overrides }
	const withSettings = (input) => ({ ...input, settings: { ...input.settings, ...settings } })
	if (variant === 'candidate') {
		const lazy = createLazySolc(() => stats.compiles++)
		const compiler = {
			id: async () => `${await lazy.id()}${settings ? JSON.stringify(settings) : ''}`,
			compile: (input) => lazy.compile(withSettings(input)),
		}
		const store = createStore({ dir: storeDir ?? path.join(root, '.tevm-store'), upstream })
		const portable = createPortableBundler({ root, config: merged, store, compiler, logger })
		return { stats, store, resolveModule: portable.resolveModule }
	}
	const compile = (json) => {
		stats.compiles++
		return requireSolc('solc').compile(JSON.stringify(withSettings(JSON.parse(json))))
	}
	const improved = variant === 'improved'
	const version = improved ? requireSolc('solc/package.json').version : requireSolc('solc').version()
	const files = improved ? contentOnlyFao : fao
	const production = bundler(
		merged,
		logger,
		files,
		{ version, compile },
		createCache(merged.cacheDir, files, root),
		'@tevm/contract',
	)
	const methods = { mjs: 'resolveEsmModule', dts: 'resolveDts', cjs: 'resolveCjsModule', ts: 'resolveTsModule' }
	return {
		stats,
		resolveModule: (modulePath, moduleType, includeAst = false, includeBytecode = false) =>
			production[methods[moduleType]](path.resolve(root, modulePath), root, includeAst, includeBytecode),
	}
}
