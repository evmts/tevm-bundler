/**
 * Rollup-compatible plugin (Rollup, Rolldown, Vite) that serves plain `.sol` imports.
 *
 * In a build it waits for solc to confirm every module, and fails on a mismatch or a compile error.
 * While serving it answers at once and reports the verdict when it arrives.
 */
import { createSession } from './index.mjs'
import { createVerifier } from './verify.mjs'

/**
 * @param {Parameters<typeof createSession>[0] & { compiler?: string }} [options]
 */
export const solidityInterfaces = ({ compiler = 'solc', ...options } = {}) => {
	const session = createSession(options)
	/** @type {ReturnType<typeof createVerifier> | undefined} */
	let verifier
	/** @type {Promise<unknown>[]} */
	let verdicts = []
	return {
		name: 'solidity-interfaces',
		enforce: /** @type {const} */ ('pre'),
		/** @this {any} @param {string} id */
		async load(id) {
			if (!id.endsWith('.sol') || id.endsWith('.s.sol')) return null
			const result = session.generate(id, 'mjs')
			for (const file of result.files) this.addWatchFile(file)
			verifier ??= createVerifier(compiler)
			if (!result.code) {
				// Not provable without solc: another plugin, such as `@tevm/vite-plugin`, must load it.
				this.warn(`${id} needs solc: ${result.reason}`)
				return null
			}
			const verdict = verifier
				.verify(id, session.sources(result.files), result.artifacts)
				.then(({ status, errors }) => {
					if (status !== 'confirmed' && status !== 'reordered')
						throw new Error(`compiler ${status} ${id}\n${errors.join('\n')}`)
				})
			verdict.catch((error) => this.meta.watchMode && this.warn(error.message))
			verdicts.push(verdict)
			return { code: result.code, moduleSideEffects: false }
		},
		/** @this {any} */
		async buildEnd() {
			const settled = await Promise.allSettled(verdicts)
			verdicts = []
			const failed = settled.find((v) => v.status === 'rejected')
			if (failed && !this.meta.watchMode) this.error(failed.reason)
		},
		async closeBundle() {
			await verifier?.close()
			verifier = undefined
		},
	}
}
