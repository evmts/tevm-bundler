import { planContractBindings } from '../../../packages/runtime/src/planContractBindings.js'
import { formatItem, needsJsonAbi } from './humanReadable.js'
import { escapeComment } from './natspec.js'

/** @param {unknown} value */
const literal = (value) => {
	const json = JSON.stringify(value, null, 2)
	// `"__proto__": x` in an object literal would set the prototype, so use a computed key.
	return json.includes('"__proto__":') ? json.replace(/^(\s*)"__proto__":/gm, "$1['__proto__']:") : json
}

/** @param {string} bytecode */
const hexProperty = (bytecode) => JSON.stringify(`0x${bytecode}`)

/**
 * Text-identical to `generateRuntime` from `@tevm/runtime` for `ts`, `mjs` and `cjs`,
 * without its `effect` and `abitype` imports. The one exception is a contract whose
 * reference module throws on import (see `needsJsonAbi`).
 *
 * @param {Record<string, any>} artifacts
 * @param {'ts' | 'mjs' | 'cjs'} moduleType
 * @param {boolean} includeBytecode
 * @param {'tevm/contract' | '@tevm/contract'} contractPackage
 */
export const generateModule = (artifacts, moduleType, includeBytecode, contractPackage) => {
	const names = Object.keys(artifacts)
	const { exportsArtifacts, contracts } = planContractBindings(names, ['_'])
	const cjs = moduleType === 'cjs'
	const lines = [
		cjs
			? `const { createContract } = require('${contractPackage}')`
			: `import { createContract } from '${contractPackage}'`,
	]
	names.forEach((name, i) => {
		const { abi, userdoc, evm } = artifacts[name]
		const { binding, aliased, locals } = /** @type {(typeof contracts)[number]} */ (contracts[i])
		const local = locals['_']
		// Assembled by hand so that bytecode is copied once instead of being re-serialized with the object.
		let config = `{\n  "name": ${JSON.stringify(name)},\n  `
		if (needsJsonAbi(abi)) config += `"abi": ${literal(abi).replace(/\n/g, '\n  ')}`
		else if (abi.length === 0) config += '"humanReadableAbi": []'
		else {
			config += '"humanReadableAbi": [\n'
			for (let j = 0; j < abi.length; j++) {
				config += `    ${JSON.stringify(formatItem(abi[j]))}${j === abi.length - 1 ? '\n' : ',\n'}`
			}
			config += '  ]'
		}
		if (includeBytecode) {
			if (evm?.bytecode?.object) config += `,\n  "bytecode": ${hexProperty(evm.bytecode.object)}`
			if (evm?.deployedBytecode?.object) {
				config += `,\n  "deployedBytecode": ${hexProperty(evm.deployedBytecode.object)}`
			}
		}
		lines.push(`const ${local} = ${config}\n}${moduleType === 'ts' ? ' as const' : ';'}`, '/**')
		if (userdoc?.notice) lines.push(` * ${escapeComment(userdoc.notice)}`)
		for (const [method, { notice }] of Object.entries(userdoc?.methods ?? {})) {
			lines.push(` * @property ${escapeComment(method)} ${escapeComment(notice)}`)
		}
		lines.push(' * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation', ' */')
		if (cjs) {
			lines.push(
				name === '__proto__'
					? `Object.defineProperty(module.exports, '__proto__', { value: createContract(${local}), enumerable: true, writable: true, configurable: true });`
					: `module.exports.${name} = createContract(${local});`,
			)
		} else if (aliased) {
			lines.push(`const ${binding} = createContract(${local});`, `export { ${binding} as ${name} };`)
		} else {
			lines.push(`export const ${name} = createContract(${local});`)
		}
		lines.push(
			i === 0 && exportsArtifacts
				? `${cjs ? 'module.exports.' : 'export const '}artifacts = ${literal(artifacts)};`
				: '',
		)
	})
	return lines.join('\n')
}
