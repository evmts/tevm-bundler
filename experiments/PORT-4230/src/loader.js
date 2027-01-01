import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const runtimePath = fileURLToPath(new URL('./runtime.js', import.meta.url))

/** @this {any} webpack loader context */
export default function liveContractLoader() {
	const callback = this.async()
	const { getSession, live, configFiles } = this.getOptions()
	for (const file of configFiles) {
		if (existsSync(file)) this.addDependency(file)
		else this.addMissingDependency(file)
	}
	getSession()
		.then((/** @type {ReturnType<import('./session.js').createSession>} */ session) =>
			session.request(this.resourcePath),
		)
		.then((/** @type {import('./session.js').Result} */ result) => {
			// Registered before a failure is reported: otherwise fixing a broken import
			// would not wake the watcher up.
			for (const file of result.files) this.addDependency(file)
			for (const file of result.missing) this.addMissingDependency(file)
			for (const warning of result.warnings ?? []) this.emitWarning(new Error(warning))
			if (result.failures) {
				const [first, ...rest] = result.failures.map(({ message, file, line, column }) => {
					const error = new Error(`${file ?? this.resourcePath}${line ? `:${line}:${column}` : ''}\n${message}`)
					error.stack = undefined
					return error
				})
				for (const error of rest) this.emitError(error)
				callback(first)
				return
			}
			if (!live || !result.hot) {
				callback(null, result.code)
				return
			}
			// Contracts named after a reserved word are exported through an alias.
			const code = /** @type {string} */ (result.code)
			const bindings = Object.keys(result.hot).map((name) => {
				const alias = [...code.matchAll(/^export \{ (\S+) as (\S+) \};$/gm)].find((match) => match[2] === name)
				return `${JSON.stringify(name)}: ${alias?.[1] ?? name}`
			})
			callback(
				null,
				`${code}
import { register as __tevmRegister } from ${JSON.stringify(runtimePath)};
if (import.meta.webpackHot) {
	import.meta.webpackHot.accept();
	__tevmRegister(${JSON.stringify(this.utils.contextify(this.rootContext, this.resourcePath))}, { ${bindings.join(', ')} }, ${JSON.stringify(result.hot)});
}`,
			)
		})
		.catch(callback)
}
