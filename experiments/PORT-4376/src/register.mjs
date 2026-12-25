/**
 * `node --import <this file>` lets plain Node import `.sol` files, on any architecture Node itself runs on.
 *
 * If `solc` is installed it checks every answer in the background; a contract that does not compile then prints solc's
 * diagnostics and sets the exit code. Without `solc` the imports still work, and one line says that nothing was checked.
 */
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { readConfig } from './config.mjs'
import { createConfirmer, installedSolc, MODELLED_SOLC } from './confirm.mjs'
import { createEngine } from './engine.mjs'

const cwd = `${process.cwd()}/`
const config = readConfig(process.cwd())

const findConfirmer = () => {
	const version = installedSolc(cwd)
	if (version === null) {
		console.warn('solc is not installed: imported contracts are not checked for compile errors')
		return undefined
	}
	if (version !== MODELLED_SOLC)
		throw new Error(`solc ${version} is installed, but this experiment models ${MODELLED_SOLC}`)
	return createConfirmer({ from: cwd, cacheDir: `${cwd}.tevm/confirmed` })
}

/** @type {ReturnType<typeof createEngine> | undefined} */
let engine

registerHooks({
	load(url, context, next) {
		if (!url.startsWith('file:') || !url.endsWith('.sol')) return next(url, context)
		if (config === null) throw new Error('This hook supports remappings.txt and a plain tsconfig.json entry only')
		if (engine === undefined) {
			const confirmer = findConfirmer()
			engine = createEngine({
				...config,
				...(confirmer ? { confirmer } : {}),
				fallback: () => Promise.reject(new Error('module hooks are synchronous')),
				onVerdict: (v) => {
					if (v.ok) return
					console.error(`${v.id} does not compile\n${v.message}`)
					process.exitCode = 1
				},
			})
		}
		const result = engine.tryLoad(fileURLToPath(url))
		if ('abstained' in result) throw new Error(`${url} needs solc (${result.abstained})`)
		return { format: 'module', source: result.code, shortCircuit: true }
	},
})
