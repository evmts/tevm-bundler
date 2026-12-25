/** Human-readable ABI signatures, text-identical to `formatAbi` from abitype for solc output. */

/** @typedef {{ type: string, name?: string, indexed?: boolean, components?: ReadonlyArray<AbiParam> }} AbiParam */
/** @typedef {{ type: string, name?: string, stateMutability?: string, anonymous?: boolean, inputs?: ReadonlyArray<AbiParam>, outputs?: ReadonlyArray<AbiParam> }} AbiItem */

/** @param {AbiParam} param */
export const formatParam = (param) => {
	let text = param.type
	if (param.components !== undefined && text.startsWith('tuple')) {
		text = `(${formatParams(param.components)})${text.slice(5)}`
	}
	if (param.indexed) text += ' indexed'
	return param.name ? `${text} ${param.name}` : text
}

/** @param {ReadonlyArray<AbiParam> | undefined} params */
export const formatParams = (params) => {
	let text = ''
	if (params === undefined) return text
	for (let i = 0; i < params.length; i++) {
		if (i !== 0) text += ', '
		text += formatParam(/** @type {AbiParam} */ (params[i]))
	}
	return text
}

/** @param {AbiItem} item */
export const formatItem = (item) => {
	const payable = item.stateMutability === 'payable' ? ' payable' : ''
	switch (item.type) {
		case 'function': {
			const mutability = item.stateMutability
			const suffix = mutability && mutability !== 'nonpayable' ? ` ${mutability}` : ''
			const outputs = item.outputs?.length ? ` returns (${formatParams(item.outputs)})` : ''
			return `function ${item.name}(${formatParams(item.inputs)})${suffix}${outputs}`
		}
		case 'event':
		case 'error':
			return `${item.type} ${item.name}(${formatParams(item.inputs)})`
		case 'constructor':
			return `constructor(${formatParams(item.inputs)})${payable}`
		case 'fallback':
			return `fallback() external${payable}`
		default:
			return 'receive() external payable'
	}
}

/**
 * Parameter names that `createContract` refuses to parse. Solidity accepts `error` as a
 * name (ERC-4337 uses it), and other compilers accept more of these.
 */
const UNPARSEABLE_NAME =
	/^(?:address|bool|string|tuple|u?int\d*|bytes\d*|after|alias|anonymous|apply|auto|byte|calldata|case|catch|constant|copyof|default|defined|error|event|external|false|final|function|immutable|implements|in|indexed|inline|internal|let|mapping|match|memory|mutable|null|of|override|partial|payable|private|promise|public|pure|reference|relocatable|return|returns|sizeof|static|storage|struct|super|supports|switch|this|true|try|typedef|typeof|var|view|virtual)$/

/** @param {ReadonlyArray<AbiParam> | undefined} params @returns {boolean} */
const hasUnparseableName = (params) =>
	params?.some((param) => UNPARSEABLE_NAME.test(param.name ?? '') || hasUnparseableName(param.components)) ?? false

/**
 * True when signatures would lose information or fail to parse, so a module must carry the
 * JSON ABI. `@tevm/runtime` does this for anonymous events only. With an unparseable name
 * its module throws on import.
 * @param {ReadonlyArray<AbiItem>} abi
 */
export const needsJsonAbi = (abi) =>
	abi.some(
		(item) =>
			(item.type === 'event' && item.anonymous) || hasUnparseableName(item.inputs) || hasUnparseableName(item.outputs),
	)
