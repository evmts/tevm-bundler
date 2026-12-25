import { loadSolc } from './deps.mjs'
import { SolidityIndex } from './index.mjs'

/**
 * Best design on the current stack: the same queries as `SolidityIndex`, answered only by solc's own output.
 *
 * solc returns neither AST nor ABI for a file with an error, so this index keeps the last good result and moves its
 * offsets across later edits. It is the strongest baseline we could build without a new Solidity front end.
 */
export class SolcIndex {
	#solc = loadSolc()
	#sources
	#good = new Map()
	#abis = new Map()
	#dirty = { abi: new Set(), ast: new Set() }

	constructor(host) {
		// Used only for the import graph and file texts, never for names or types.
		this.#sources = new SolidityIndex(host)
	}

	setFile(file, text) {
		if (!this.#sources.setFile(file, text)) return false
		this.#touch(file)
		return true
	}
	#touch(file) {
		this.#dirty.abi.add(file)
		this.#dirty.ast.add(file)
	}
	removeFile(file) {
		this.#sources.removeFile(file)
	}
	files() {
		return this.#sources.files()
	}
	text(file) {
		return this.#sources.text(file)
	}
	closure(file) {
		return this.#sources.closure(file)
	}
	compilerRemappings(files) {
		return this.#sources.compilerRemappings(files)
	}
	unit(file) {
		if (!this.files().includes(file) && this.#sources.unit(file)) this.#touch(file)
		// Syntax errors are solc's job in this design.
		return this.#sources.unit(file) && { errors: [], damagedSurface: false }
	}

	/**
	 * Recompiles everything that can observe the edited files. ABIs and syntax trees are compiled separately, because
	 * writing out the trees costs several times more than the ABIs that TypeScript waits for.
	 */
	refresh(what) {
		const dirty = this.#dirty[what]
		if (!dirty.size) return
		const affected = this.files().filter((file) => [...this.closure(file)].some((other) => dirty.has(other)))
		dirty.clear()
		const sources = {}
		for (const file of affected) for (const other of this.closure(file)) sources[other] = { content: this.text(other) }
		const outputSelection =
			what === 'ast'
				? { '*': { '': ['ast'], '*': [] } }
				: Object.fromEntries(affected.map((file) => [file, { '*': ['abi'] }]))
		const remappings = this.#sources.compilerRemappings(Object.keys(sources))
		const input = { language: 'Solidity', sources, settings: { remappings, outputSelection } }
		const output = JSON.parse(this.#solc.compile(JSON.stringify(input)))
		if (output.errors?.some(({ severity }) => severity === 'error')) return
		if (what === 'ast') this.#load(output, sources)
		else {
			for (const file of affected) {
				const contracts = Object.entries(output.contracts?.[file] ?? {})
				this.#abis.set(file, new Map(contracts.map(([name, { abi }]) => [name, { abi }])))
			}
		}
	}

	#load(output, sources) {
		const byId = new Map()
		const pending = []
		for (const [file, { ast }] of Object.entries(output.sources)) {
			const { content } = sources[file]
			const bytes = Buffer.from(content)
			const convert = bytes.length === content.length ? (n) => n : (n) => bytes.subarray(0, n).toString().length
			const good = { text: content, decls: [], refs: [] }
			this.#good.set(file, good)
			const span = (src) => {
				const [start, length] = src.split(':').map(Number)
				return { s: convert(start), e: convert(start + length) }
			}
			const refer = (src, id, name) => pending.push({ good, ...span(src), id, name })
			const visit = (node, parent) => {
				if (Array.isArray(node)) {
					for (const item of node) visit(item, parent)
					return
				}
				if (!node || typeof node !== 'object') return
				let owner = parent
				if (node.nodeType && node.id !== undefined) {
					if (node.nameLocation && node.nodeType !== 'ImportDirective') {
						const kinds = {
							FunctionDefinition: 'function',
							ModifierDefinition: 'modifier',
							ContractDefinition: 'contract',
						}
						const decl = {
							kind: kinds[node.nodeType] ?? 'variable',
							role: node.stateVariable ? 'state' : node.nodeType,
							vis: node.visibility,
							name: node.name,
							file,
							...span(node.nameLocation),
							parent,
							node,
						}
						byId.set(node.id, decl)
						if (node.name) good.decls.push(decl)
						owner = decl
					}
					if (node.nodeType === 'Identifier') refer(node.src, node.referencedDeclaration, node.name)
					if (node.nodeType === 'MemberAccess') refer(node.memberLocation, node.referencedDeclaration, node.memberName)
					if (node.nodeType === 'IdentifierPath') {
						const parts = node.name.split('.')
						refer(node.nameLocations.at(-1), node.referencedDeclaration, parts.at(-1))
					}
					if (node.nodeType === 'InlineAssembly') {
						for (const external of node.externalReferences) refer(external.src, external.declaration)
					}
					if (node.nodeType === 'FunctionCall' && node.names?.length) {
						node.names.forEach((name, i) => {
							pending.push({
								good,
								...span(node.nameLocations[i]),
								callee: node.expression.referencedDeclaration,
								name,
							})
						})
					}
				}
				for (const key in node) if (typeof node[key] === 'object') visit(node[key], owner)
			}
			visit(ast, undefined)
		}
		for (const { good, s, e, id, callee, name } of pending) {
			let decl = byId.get(id)
			if (callee !== undefined) {
				const target = byId.get(callee)?.node
				const params = target?.parameters?.parameters ?? target?.members ?? []
				decl = byId.get(params.find((param) => param.name === name)?.id)
			}
			if (decl) good.refs.push({ s, e, name: name ?? decl.name, decl })
		}
		for (const decl of byId.values()) {
			decl.bases = (decl.node.baseFunctions ?? decl.node.baseModifiers ?? []).map((id) => byId.get(id)).filter(Boolean)
			decl.chain = decl.node.linearizedBaseContracts?.map((id) => byId.get(id)).filter(Boolean)
			decl.members =
				decl.kind === 'contract' ? decl.node.nodes.map(({ id }) => byId.get(id)).filter(Boolean) : undefined
		}
	}

	/** Maps a last-good span to the current text, or undefined when it overlaps the edited range. */
	#shift(file, { s, e }) {
		const before = this.#good.get(file)?.text ?? ''
		const now = this.text(file) ?? ''
		if (before === now) return { s, e }
		let prefix = 0
		const limit = Math.min(before.length, now.length)
		while (prefix < limit && before[prefix] === now[prefix]) prefix++
		let suffix = 0
		while (suffix < limit - prefix && before.at(-1 - suffix) === now.at(-1 - suffix)) suffix++
		if (e <= prefix) return { s, e }
		const delta = now.length - before.length
		return s >= before.length - suffix ? { s: s + delta, e: e + delta } : undefined
	}

	#place(file, item) {
		const span = this.#shift(file, item)
		return span && { ...item, ...span }
	}

	abis(file) {
		this.unit(file)
		this.refresh('abi')
		return this.#abis.get(file) ?? new Map()
	}

	at(file, offset) {
		this.refresh('ast')
		const good = this.#good.get(file)
		if (!good) return undefined
		for (const item of [...good.refs, ...good.decls.map((decl) => ({ s: decl.s, e: decl.e, name: decl.name, decl }))]) {
			const placed = this.#place(file, item)
			if (placed && placed.s <= offset && offset <= placed.e) return { ...placed, decl: this.#current(placed.decl) }
		}
		return undefined
	}

	#current(decl) {
		const placed = this.#shift(decl.file, decl)
		if (placed && (placed.s !== decl.s || placed.e !== decl.e)) decl.moved = placed
		else decl.moved = undefined
		return decl
	}

	span(decl) {
		return this.#shift(decl.file, decl) ?? decl
	}

	family(decl) {
		const all = [...this.#good.values()].flatMap((good) => good.decls)
		const family = new Set([decl])
		for (let size = 0; size !== family.size; ) {
			size = family.size
			for (const other of all) {
				if (family.has(other) ? other.bases.length : other.bases.some((base) => family.has(base))) {
					family.add(other)
					for (const base of other.bases) family.add(base)
				}
			}
		}
		return family
	}

	references(targets) {
		this.refresh('ast')
		const refs = []
		for (const [file, good] of this.#good) {
			for (const ref of good.refs) {
				if (!targets.has(ref.decl)) continue
				const placed = this.#place(file, ref)
				if (placed) refs.push({ file, ...placed })
			}
		}
		return { refs, uncertain: [] }
	}

	contract(file, name) {
		this.refresh('ast')
		return this.#good.get(file)?.decls.find((decl) => decl.kind === 'contract' && decl.name === name)
	}

	exposed(contract, name) {
		return contract.chain.flatMap((base) =>
			base.members.filter((member) => member.name === name && member.vis !== 'private' && member.vis !== 'internal'),
		)
	}
}
