/**
 * Build-time half of a live swap: everything the running app needs to decide
 * whether new code may take over an account that already has state.
 */
import { createHash } from 'node:crypto'

const digest = (/** @type {unknown} */ value) =>
	createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)

/** Files whose AST is needed because solc's other outputs only refer to these by AST id. */
export const needsAst = (/** @type {string} */ source) =>
	/\bimmutable\b|\benum\b|\btype\s+\w+\s+is\b|storage-location/.test(source)

/**
 * Collects declarations that the storage layout names but does not describe.
 * @param {Record<string, { ast?: any }>} sources solc's `sources` output
 */
export const collectDeclarations = (sources) => {
	/** @type {Map<string, { owner: string, node: any }>} */
	const byId = new Map()
	const visit = (/** @type {any} */ node, /** @type {string} */ owner) => {
		if (!node || typeof node !== 'object') return
		if (Array.isArray(node)) {
			for (const child of node) visit(child, owner)
			return
		}
		const scope = node.nodeType === 'ContractDefinition' ? node.name : owner
		if (
			['EnumDefinition', 'UserDefinedValueTypeDefinition', 'StructDefinition', 'ContractDefinition'].includes(
				node.nodeType,
			) ||
			(node.nodeType === 'VariableDeclaration' && node.mutability === 'immutable')
		) {
			byId.set(String(node.id), { owner: scope, node })
		}
		// Function bodies cannot declare any of the above.
		if (node.nodeType === 'SourceUnit' || node.nodeType === 'ContractDefinition') visit(node.nodes, scope)
	}
	for (const { ast } of Object.values(sources)) visit(ast, '')
	return byId
}

/**
 * Describes one storage type without AST ids, which change on unrelated edits.
 * Unlike solc's own label it covers enum members, struct members and the type
 * under a user-defined value type.
 *
 * @param {string} key
 * @param {Record<string, any>} types
 * @param {ReturnType<typeof collectDeclarations>} declarations
 * @param {string[]} [path]
 * @returns {unknown}
 */
const describeType = (key, types, declarations, path = []) => {
	if (path.includes(key)) return ['recursive', path.length - path.indexOf(key)]
	const type = types[key]
	if (!type) return key
	const inner = [...path, key]
	const describe = (/** @type {string} */ next) => describeType(next, types, declarations, inner)
	const declared = declarations.get(/\)(\d+)(?:_storage)?$/.exec(key)?.[1] ?? '')?.node
	return [
		type.label,
		type.encoding,
		type.numberOfBytes,
		type.key && describe(type.key),
		type.value && describe(type.value),
		type.base && describe(type.base),
		type.members?.map((/** @type {any} */ member) => [member.label, member.slot, member.offset, describe(member.type)]),
		declared?.nodeType === 'EnumDefinition' && declared.members.map((/** @type {any} */ member) => member.name),
		declared?.nodeType === 'UserDefinedValueTypeDefinition' && declared.underlyingType.typeDescriptions.typeString,
	]
}

/**
 * ERC-7201 namespaces are invisible to solc's storageLayout, so every annotated
 * struct reachable through inheritance is described from the AST instead.
 *
 * @param {string} name
 * @param {string} file
 * @param {Record<string, { ast?: any }>} sources
 * @param {ReturnType<typeof collectDeclarations>} declarations
 */
const namespacedLayout = (name, file, sources, declarations) => {
	const root = sources[file]?.ast?.nodes?.find(
		(/** @type {any} */ node) => node.nodeType === 'ContractDefinition' && node.name === name,
	)
	return (root?.linearizedBaseContracts ?? []).flatMap((/** @type {number} */ id) =>
		(declarations.get(String(id))?.node.nodes ?? [])
			.filter(
				(/** @type {any} */ node) =>
					node.nodeType === 'StructDefinition' && /storage-location/.test(node.documentation?.text ?? ''),
			)
			.map((/** @type {any} */ node) => ({
				label: /storage-location\s+(\S+)/.exec(node.documentation.text)?.[1] ?? node.name,
				slot: 'namespace',
				offset: 0,
				type: `struct ${node.name}`,
				shape: digest(
					node.members.map((/** @type {any} */ member) => [member.name, member.typeDescriptions.typeString]),
				),
			})),
	)
}

/** Opcode walk of the creation code that ignores operands which only encode the size of the runtime code. */
const describeInit = (/** @type {string} */ creation, /** @type {string} */ runtime, /** @type {number[]} */ holes) => {
	const at = runtime ? creation.indexOf(runtime) : -1
	if (at < 0) return digest(creation)
	const bytes = Buffer.from(creation.slice(0, at), 'hex')
	const layoutOperands = new Set([at / 2, runtime.length / 2, creation.length / 2, ...holes])
	const ops = []
	for (let i = 0; i < bytes.length; i++) {
		const op = /** @type {number} */ (bytes[i])
		if (op < 0x60 || op > 0x7f) {
			ops.push(op)
			continue
		}
		const operand = bytes.subarray(i + 1, i + op - 0x5e).toString('hex')
		i += op - 0x5f
		ops.push(layoutOperands.has(Number.parseInt(operand || '0', 16)) ? 'size' : operand)
	}
	return digest(ops)
}

/**
 * @param {string} name
 * @param {string} file
 * @param {any} contract one entry of solc's `contracts[file]`
 * @param {Record<string, { ast?: any }>} sources
 * @param {ReturnType<typeof collectDeclarations>} declarations
 */
export const createHotArtifact = (name, file, contract, sources, declarations) => {
	const deployed = contract.evm?.deployedBytecode
	/**
	 * Regions that differ per deployment. They are masked when recognising an
	 * account and copied from it when its code is replaced.
	 * @type {Record<string, { type: string, at: { start: number, length: number }[] }>}
	 */
	const holes = {}
	for (const [id, at] of Object.entries(deployed?.immutableReferences ?? {})) {
		const declaration = declarations.get(id)
		// Without a name an immutable cannot be matched to its successor; the runtime refuses such a swap.
		holes[declaration ? `${declaration.owner}.${declaration.node.name}` : `unknown#${id}`] = {
			type: declaration?.node.typeDescriptions.typeString ?? 'unknown',
			at: /** @type {any} */ (at),
		}
	}
	for (const [libraryFile, libraries] of Object.entries(deployed?.linkReferences ?? {})) {
		for (const [library, at] of Object.entries(/** @type {any} */ (libraries))) {
			holes[`link:${libraryFile}:${library}`] = { type: 'library', at: /** @type {any} */ (at) }
		}
	}
	const code = (deployed?.object ?? '').replace(/__\$[0-9a-f]{34}\$__/g, '0'.repeat(40))
	// A deployed library starts with PUSH20 <its own address>.
	if (code.startsWith(`73${'0'.repeat(40)}30`)) {
		holes['library:self'] = { type: 'address', at: [{ start: 1, length: 20 }] }
	}
	const { storage = [], types = {} } = contract.storageLayout ?? {}
	return {
		code: `0x${code}`,
		holes,
		layout: [
			...storage.map((/** @type {any} */ variable) => ({
				label: variable.label,
				slot: variable.slot,
				offset: variable.offset,
				type: types[variable.type]?.label ?? variable.type,
				shape: digest(describeType(variable.type, types ?? {}, declarations)),
			})),
			...namespacedLayout(name, file, sources, declarations),
		],
		init: describeInit(
			(contract.evm?.bytecode?.object ?? '').replace(/__\$[0-9a-f]{34}\$__/g, '0'.repeat(40)),
			code,
			Object.values(holes).flatMap(({ at }) => at.map(({ start }) => start)),
		),
	}
}
