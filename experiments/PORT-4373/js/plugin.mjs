// Puts the source-only path in front of an existing Tevm Rollup, Rolldown or Vite plugin.
import { createSolface } from './index.mjs'
import { verify } from './verify.mjs'

/**
 * Files that need bytecode, and files that cannot be decided from source, still go to `inner`.
 * The compiler checks everything else once in the background. A production build waits for
 * that check and fails on a compile error, as it does today.
 *
 * @param {any} inner the plugin that compiles, for example `tevmPlugin()`
 * @param {{ wasm: BufferSource, package?: string, solc?: string, config?: { remappings?: Record<string, string>, libs?: string[] },
 *   solcPath?: string, solcModule?: string, check?: boolean, onCheck?: (result: any) => void }} options
 */
export const fromSource = (inner, { wasm, package: pkg, solc, config = {}, check = true, onCheck, ...compiler }) => {
	const solface = createSolface(wasm)
	const options = { solc, remappings: config.remappings, libs: config.libs }
	const done = new Set()
	/** @type {Promise<any> | undefined} */
	let running
	let timer
	let watch = false

	const start = () => {
		clearTimeout(timer)
		if (!done.size) return running
		const entries = [...done]
		done.clear()
		const before = running
		running = (async () => {
			// In a build, a check that could not run must fail the build too.
			const earlier = watch ? await before?.catch(() => undefined) : await before
			const results = solface.generate(entries, { ...options, format: 'json' })
			const result = await verify(results, solface.source, compiler)
			onCheck?.(result)
			for (const e of [...result.errors, ...result.different.map((p) => `solface and solc disagree on ${p}`)])
				if (watch) console.error(e)
			return {
				errors: [...(earlier?.errors ?? []), ...result.errors],
				different: [...(earlier?.different ?? []), ...result.different],
			}
		})()
		return running
	}

	return {
		...inner,
		name: 'solface',
		configureServer(server) {
			watch = true
			return inner.configureServer?.call(this, server)
		},
		async buildStart(...args) {
			watch ||= this.meta?.watchMode === true
			running = undefined
			await inner.buildStart?.apply(this, args)
		},
		async load(id) {
			// `loadInclude` leaves out files that have a hand-written module next to them.
			if (id.endsWith('.sol') && !id.endsWith('.s.sol') && inner.loadInclude?.(id) !== false) {
				const { code, inputs } = solface.generate([id], { ...options, format: 'mjs', package: pkg })[id]
				if (code !== undefined) {
					for (const path of inputs) if (!path.includes('node_modules')) this.addWatchFile(path)
					if (check) {
						done.add(id)
						clearTimeout(timer)
						// Development only. A production build starts the check in `buildEnd` at the latest.
						// If the check cannot run, `buildEnd` sees the same error again.
						timer = setTimeout(() => start()?.catch((e) => watch && console.error(e)), 50)
					}
					return code
				}
			}
			return inner.load.call(this, id)
		},
		async buildEnd(error) {
			await inner.buildEnd?.call(this, error)
			if (error) return clearTimeout(timer)
			const result = await start()
			if (watch || !result) return
			if (result.errors.length) throw new Error(`Compilation failed\n${result.errors.join('\n')}`)
			if (result.different.length) throw new Error(`solface and solc disagree on ${result.different.join(', ')}`)
		},
	}
}
