/**
 * Writes contract modules for plain `.sol` imports (no bytecode) in the four formats of
 * `@tevm/runtime`. The output is byte-identical to that package; the tests enforce it.
 */

/** @typedef {{ contractName: string, abi: any[], userdoc: any }} Artifact */
/** @typedef {'mjs' | 'cjs' | 'ts' | 'dts'} Format */

export const FORMATS = /** @type {const} */ (['mjs', 'cjs', 'ts', 'dts'])

const DOCS_LINK = ' * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation'
/** Names that cannot be declared with `export const` in a generated module. */
const UNDECLARABLE = new Set(
	`arguments await break case catch class const continue debugger default delete do else enum eval export extends
	false finally for function if implements import in instanceof interface let new null package private protected
	public return static super switch this throw true try typeof var void while with yield createContract Contract`.split(
		/\s+/,
	),
)

/** @param {any} param @returns {string} */
const formatParameter = (param) => {
	const base = param.components
		? `(${param.components.map(formatParameter).join(', ')})${param.type.slice('tuple'.length)}`
		: param.type
	return `${base}${param.indexed ? ' indexed' : ''}${param.name ? ` ${param.name}` : ''}`
}
/** @param {any[]} params */
const formatList = (params) => params.map(formatParameter).join(', ')

/** Human-readable signature of an ABI item. @param {any} item */
export const formatItem = (item) => {
	const payable = item.stateMutability === 'payable' ? ' payable' : ''
	switch (item.type) {
		case 'function': {
			const mutability = item.stateMutability === 'nonpayable' ? '' : ` ${item.stateMutability}`
			const returns = item.outputs.length > 0 ? ` returns (${formatList(item.outputs)})` : ''
			return `function ${item.name}(${formatList(item.inputs)})${mutability}${returns}`
		}
		case 'constructor':
			return `constructor(${formatList(item.inputs)})${payable}`
		case 'fallback':
			return `fallback() external${payable}`
		case 'receive':
			return 'receive() external payable'
		default:
			return `${item.type} ${item.name}(${formatList(item.inputs)})`
	}
}

/** JSON as an object literal. A plain `"__proto__":` key would set the prototype instead. @param {unknown} value */
const literal = (value) => JSON.stringify(value, null, 2).replace(/^(\s*)"__proto__":/gm, "$1['__proto__']:")

/** @param {string} text */
const jsdoc = (text) => text.replace(/\*\//g, '*\\/').replace(/\r?\n/g, '\n * ')

/** Collision-free local names. @param {string[]} names @param {string[]} prefixes */
const planNames = (names, prefixes) => {
	const exportsArtifacts = !names.includes('artifacts')
	const taken = new Set(['createContract', 'Contract', ...names.filter((name) => !UNDECLARABLE.has(name))])
	if (exportsArtifacts) taken.add('artifacts')
	const claim = (/** @type {string} */ base) => {
		let name = base
		while (taken.has(name)) name = `_${name}`
		taken.add(name)
		return name
	}
	const bindings = names.map((name) => (UNDECLARABLE.has(name) ? claim(`_tevm_${name}`) : name))
	const locals = names.map((name) => prefixes.map((prefix) => claim(`${prefix}${name}`)))
	return { exportsArtifacts, bindings, locals }
}

/** Anonymous events have no human-readable form. @param {any[]} abi */
const readable = (abi) =>
	abi.some((item) => item.type === 'event' && item.anonymous) ? { abi } : { humanReadableAbi: abi.map(formatItem) }

/** @param {Artifact['userdoc']} userdoc */
const methodNotes = (userdoc) =>
	Object.entries(userdoc.methods).map(
		([method, { notice }]) => ` * @property ${jsdoc(method)} ${jsdoc(/** @type {string} */ (notice))}`,
	)

/** @param {Artifact[]} artifacts @param {Format} format @param {string} contractPackage */
export const emitModule = (artifacts, format, contractPackage) => {
	const names = artifacts.map((artifact) => artifact.contractName)
	const all = Object.fromEntries(artifacts.map((artifact) => [artifact.contractName, artifact]))
	return format === 'dts'
		? `import type { Contract } from '${contractPackage}'\n${declarations(artifacts, names, all)}`
		: `${
				format === 'cjs'
					? `const { createContract } = require('${contractPackage}')`
					: `import { createContract } from '${contractPackage}'`
			}\n${implementation(artifacts, names, all, format)}`
}

/** @param {Artifact[]} artifacts @param {string[]} names @param {object} all @param {Format} format */
const implementation = (artifacts, names, all, format) => {
	const plan = planNames(names, ['_'])
	/** @type {string[]} */
	const lines = []
	artifacts.forEach(({ contractName, abi, userdoc }, i) => {
		const binding = plan.bindings[i]
		const [config] = /** @type {string[]} */ (plan.locals[i])
		const value = literal({ name: contractName, ...readable(abi) })
		lines.push(`const ${config} = ${value}${format === 'ts' ? ' as const' : ';'}`, '/**')
		if (userdoc.notice) lines.push(` * ${jsdoc(userdoc.notice)}`)
		lines.push(...methodNotes(userdoc), DOCS_LINK, ' */')
		if (format === 'cjs') {
			lines.push(
				contractName === '__proto__'
					? `Object.defineProperty(module.exports, '__proto__', { value: createContract(${config}), enumerable: true, writable: true, configurable: true });`
					: `module.exports.${contractName} = createContract(${config});`,
			)
		} else if (binding === contractName) lines.push(`export const ${contractName} = createContract(${config});`)
		else lines.push(`const ${binding} = createContract(${config});`, `export { ${binding} as ${contractName} };`)
		const prefix = format === 'cjs' ? 'module.exports.artifacts' : 'export const artifacts'
		lines.push(i === 0 && plan.exportsArtifacts ? `${prefix} = ${literal(all)};` : '')
	})
	return lines.join('\n')
}

/** @param {Artifact[]} artifacts @param {string[]} names @param {object} all */
const declarations = (artifacts, names, all) => {
	const plan = planNames(names, ['_name', '_abi'])
	/** @type {string[]} */
	const lines = []
	artifacts.forEach(({ contractName, abi, userdoc }, i) => {
		const binding = plan.bindings[i]
		const aliased = binding !== contractName
		const [name, abiName] = /** @type {string[]} */ (plan.locals[i])
		const shape = readable(abi)
		lines.push(
			`declare const ${abiName}: readonly ${JSON.stringify(shape.abi ?? shape.humanReadableAbi)};`,
			`declare const ${name}: ${JSON.stringify(contractName)};`,
			'/**',
			` * ${contractName} Contract (no bytecode)`,
			` * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode`,
			DOCS_LINK,
		)
		if (userdoc.notice) lines.push(` * @notice ${jsdoc(userdoc.notice)}`)
		lines.push(
			...methodNotes(userdoc),
			' */',
			`${aliased ? 'declare const' : 'export const'} ${binding}: Contract<typeof ${name}, typeof ${abiName}, undefined, undefined, undefined, undefined>;`,
		)
		if (aliased) lines.push(`export { ${binding} as ${contractName} };`)
	})
	const trailer = plan.exportsArtifacts
		? `// solc artifacts of compilation\nexport declare const artifacts: ${JSON.stringify(all, null, 2)};\n`
		: ''
	return `\n\t\t\t${lines.join('\n')}\n${trailer}`
}
