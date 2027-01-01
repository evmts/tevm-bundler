// Bundler hooks for `tevmc`. They hold no compiler, cache or libc logic: each request for `.sol`
// files goes to the static executable, and files asked for at the same time share one run.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The module `tevmc gen` or `tevm-gen` already wrote beside a contract, if there is one. */
const sidecar = (id, importer) => {
	if (!importer || !/^\.{0,2}\//.test(id) || !id.endsWith('.sol')) return null
	const file = resolvePath(dirname(importer), id)
	return ['.ts', '.js', '.mjs', '.cjs'].map((extension) => `${file}${extension}`).find(existsSync) ?? null
}

/** The same choice `@tevm/base-bundler` makes: `tevm` when the project has it, else `@tevm/contract`. */
const contractPackage = (require) => {
	for (const name of ['tevm/contract', '@tevm/contract']) {
		try {
			require.resolve(name)
			return name
		} catch {}
	}
	throw new Error('Install @tevm/contract or tevm. Generated contract modules import createContract from it.')
}

const run = (executable, args, request) =>
	new Promise((resolve, reject) => {
		const child = spawn(executable, ['load', ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
		const chunks = []
		child.on('error', reject)
		child.stdin.on('error', () => {}) // The exit status explains a child that died early.
		child.stdout.on('data', (chunk) => chunks.push(chunk))
		child.on('close', (status) => {
			if (status === 0) resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
			else reject(new Error(`tevmc failed with status ${status}. Its message is above.`))
		})
		child.stdin.end(JSON.stringify(request))
	})

/**
 * @param {object} [options]
 * @param {string} [options.cwd] project root
 * @param {string} [options.executable] path of tevmc
 * @param {string} [options.solc] path of solc, default is the one beside tevmc
 * @param {string} [options.solcVersion] fail unless solc is this version, for example '0.8.39'
 * @param {boolean} [options.relocatable] make bytecode independent of where the project directory is
 * @param {boolean} [options.quiet] hide solc warnings
 */
export const createLoader = (options = {}) => {
	const cwd = options.cwd ?? process.cwd()
	const executable = options.executable ?? fileURLToPath(new URL('./bin/tevmc', import.meta.url))
	const args = [
		...(options.solc ? ['--solc', options.solc] : []),
		...(options.solcVersion ? ['--solc-version', options.solcVersion] : []),
		...(options.relocatable ? ['--relocatable'] : []),
		...(options.quiet ? ['--quiet'] : []),
	]
	const require = createRequire(`${cwd}/`)
	let waiting = new Map()
	const flush = async () => {
		const batch = waiting
		waiting = new Map()
		try {
			const reply = await run(executable, args, { cwd, package: contractPackage(require), ids: [...batch.keys()] })
			for (const [id, { resolve, reject }] of batch) {
				if (reply[id].error === undefined) resolve(reply[id])
				else reject(new Error(reply[id].error))
			}
		} catch (error) {
			for (const { reject } of batch.values()) reject(error)
		}
	}
	return {
		/** Where generated code outside the project finds `@tevm/contract`, or null to leave it alone. */
		resolveContract: (id, importer) =>
			id.startsWith('@tevm/contract') && !importer?.startsWith(cwd) && !importer?.includes('node_modules')
				? require.resolve('@tevm/contract')
				: null,
		load: (id) => {
			const pending = waiting.get(id)
			if (pending) return pending.promise
			// Bundlers ask for sibling imports a few milliseconds apart. Wait that long for company.
			if (waiting.size === 0) setTimeout(flush, 3)
			const entry = Promise.withResolvers()
			waiting.set(id, entry)
			return entry.promise
		},
	}
}

export const esbuildPluginTevmc = (options) => ({
	name: 'tevmc',
	setup(build) {
		const loader = createLoader(options)
		build.onResolve({ filter: /^@tevm\/contract/ }, ({ path, importer }) => {
			const resolved = loader.resolveContract(path, importer)
			return resolved ? { path: resolved } : undefined
		})
		build.onResolve({ filter: /\.sol$/ }, ({ path, importer }) => {
			const written = sidecar(path, importer)
			return written ? { path: written } : undefined
		})
		build.onLoad({ filter: /\.sol$/ }, async ({ path }) => {
			try {
				const { code, watch } = await loader.load(path)
				return { contents: code, resolveDir: options?.cwd ?? process.cwd(), watchFiles: watch }
			} catch (error) {
				return { errors: [{ text: error.message }] }
			}
		})
	},
})

/** Works in Rollup, Rolldown and Vite, which share these hooks. */
export const rollupPluginTevmc = (options) => {
	const loader = createLoader(options)
	return {
		name: 'tevmc',
		enforce: 'pre',
		resolveId: (id, importer) => sidecar(id, importer) ?? loader.resolveContract(id, importer),
		async load(id) {
			if (!id.endsWith('.sol')) return null
			const { code, watch } = await loader.load(id)
			for (const file of watch) this.addWatchFile(file)
			return code
		},
	}
}
