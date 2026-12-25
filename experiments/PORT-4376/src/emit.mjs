/**
 * Module text for a described contract file. The output matches `generateRuntime` of @tevm/runtime byte for byte for
 * the case that `.sol` imports use (no bytecode), so either pipeline can fill the other's cache.
 */

/** @typedef {{ abi: any[], userdoc: any }} Description */
/** @typedef {'mjs' | 'cjs' | 'ts' | 'dts'} ModuleType */

/** @param {any} p @returns {string} */
const parameter = (p) => {
	const type = p.type.startsWith('tuple') ? `(${p.components.map(parameter).join(', ')})${p.type.slice(5)}` : p.type
	return `${type}${p.indexed ? ' indexed' : ''}${p.name ? ` ${p.name}` : ''}`
}

/** @param {any} item @returns {string} */
export const human = (item) => {
	const list = (/** @type {any[]} */ ps) => ps.map(parameter).join(', ')
	const mut =
		item.stateMutability === undefined || item.stateMutability === 'nonpayable' ? '' : ` ${item.stateMutability}`
	switch (item.type) {
		case 'function':
			return `function ${item.name}(${list(item.inputs)})${mut}${item.outputs.length > 0 ? ` returns (${list(item.outputs)})` : ''}`
		case 'constructor':
			return `constructor(${list(item.inputs)})${mut}`
		case 'fallback':
			return `fallback() external${mut}`
		case 'receive':
			return 'receive() external payable'
		default:
			return `${item.type} ${item.name}(${list(item.inputs)})`
	}
}

/** JSON as an object literal: a `"__proto__"` key would set the prototype, a computed one defines a property. @param {unknown} value */
const literal = (value) => JSON.stringify(value, null, 2).replace(/^(\s*)"__proto__":/gm, "$1['__proto__']:")

const RESERVED = new Set(
	(
		'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if ' +
		'implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof ' +
		'var void while with yield createContract Contract'
	).split(' '),
)

/** Picks module-level names that collide neither with exports nor with each other. @param {string[]} names @param {string[]} prefixes */
const bindings = (names, prefixes) => {
	const exportsArtifacts = !names.includes('artifacts')
	const taken = new Set([
		'createContract',
		'Contract',
		...(exportsArtifacts ? ['artifacts'] : []),
		...names.filter((n) => !RESERVED.has(n)),
	])
	const claim = (/** @type {string} */ name) => {
		while (taken.has(name)) name = `_${name}`
		taken.add(name)
		return name
	}
	const own = names.map((name) => (RESERVED.has(name) ? claim(`_tevm_${name}`) : name))
	return { exportsArtifacts, own, locals: names.map((name) => prefixes.map((prefix) => claim(prefix + name))) }
}

const comment = (/** @type {string} */ text) => text.replace(/\*\//g, '*\\/').replace(/\r?\n/g, '\n * ')
const LINK = ' * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation'

/**
 * @param {Record<string, Description>} contracts
 * @param {ModuleType} type
 * @param {'tevm/contract' | '@tevm/contract'} pkg
 */
export const emit = (contracts, type, pkg) => {
	const names = Object.keys(contracts)
	const artifacts = Object.fromEntries(
		Object.entries(contracts).map(([contractName, { abi, userdoc }]) => [contractName, { contractName, abi, userdoc }]),
	)
	const described = Object.entries(contracts).map(([name, { abi, userdoc }]) => ({
		name,
		// Readable signatures have no way to say `anonymous`, so those contracts keep the JSON form.
		anonymous: abi.some((i) => i.type === 'event' && i.anonymous),
		abi,
		notice: userdoc.notice,
		methods: Object.entries(userdoc.methods).map(
			([method, doc]) => ` * @property ${comment(method)} ${comment(/** @type {any} */ (doc).notice)}`,
		),
	}))
	/** @type {string[]} */
	const out = []

	if (type === 'dts') {
		const { exportsArtifacts, own, locals } = bindings(names, ['_name', '_abi'])
		described.forEach((c, i) => {
			const [nameType, abiType] = /** @type {string[]} */ (locals[i])
			const alias = own[i] !== c.name
			out.push(
				`declare const ${abiType}: readonly ${JSON.stringify(c.anonymous ? c.abi : c.abi.map(human))};`,
				`declare const ${nameType}: ${JSON.stringify(c.name)};`,
				'/**',
				` * ${c.name} Contract (no bytecode)`,
				" * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode",
				LINK,
				...(c.notice ? [` * @notice ${comment(c.notice)}`] : []),
				...c.methods,
				' */',
				`${alias ? 'declare' : 'export'} const ${own[i]}: Contract<typeof ${nameType}, typeof ${abiType}, undefined, undefined, undefined, undefined>;`,
				...(alias ? [`export { ${own[i]} as ${c.name} };`] : []),
			)
		})
		const tail = exportsArtifacts
			? `// solc artifacts of compilation\nexport declare const artifacts: ${JSON.stringify(artifacts, null, 2)};\n`
			: ''
		return `import type { Contract } from '${pkg}'\n\n\t\t\t${out.join('\n')}\n${tail}`
	}

	const { exportsArtifacts, own, locals } = bindings(names, ['_'])
	const cjs = type === 'cjs'
	const close = type === 'ts' ? ' as const' : ';'
	described.forEach((c, i) => {
		const [local] = /** @type {string[]} */ (locals[i])
		const config = literal({ name: c.name, ...(c.anonymous ? { abi: c.abi } : { humanReadableAbi: c.abi.map(human) }) })
		out.push(
			`const ${local} = ${config}${close}`,
			'/**',
			...(c.notice ? [` * ${comment(c.notice)}`] : []),
			...c.methods,
			LINK,
			' */',
		)
		const make = `createContract(${local})`
		if (cjs) {
			out.push(
				c.name === '__proto__'
					? `Object.defineProperty(module.exports, '__proto__', { value: ${make}, enumerable: true, writable: true, configurable: true });`
					: `module.exports.${c.name} = ${make};`,
			)
		} else if (own[i] === c.name) out.push(`export const ${c.name} = ${make};`)
		else out.push(`const ${own[i]} = ${make};`, `export { ${own[i]} as ${c.name} };`)
		out.push(
			i === 0 && exportsArtifacts
				? `${cjs ? 'module.exports.' : 'export const '}artifacts = ${literal(artifacts)};`
				: '',
		)
	})
	return `${cjs ? `const { createContract } = require('${pkg}')` : `import { createContract } from '${pkg}'`}\n${out.join('\n')}`
}
