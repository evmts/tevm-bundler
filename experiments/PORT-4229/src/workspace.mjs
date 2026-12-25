import { existsSync } from 'node:fs'
import path from 'node:path'
import { generateDts, listFiles, readText, ts } from './deps.mjs'
import { createImportResolver, isRenameTarget } from './index.mjs'

const HANDLERS = new Set(['read', 'write', 'events', 'simulate'])

const compareAbi = (a, b) =>
	a.type < b.type
		? -1
		: a.type > b.type
			? 1
			: (a.name ?? '') < (b.name ?? '')
				? -1
				: (a.name ?? '') > (b.name ?? '')
					? 1
					: 0

/** One key order for every ABI source, so that equal ABIs give equal module text. */
const withSortedKeys = (value) =>
	Array.isArray(value)
		? value.map(withSortedKeys)
		: value && typeof value === 'object'
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((name) => [name, withSortedKeys(value[name])]),
				)
			: value

/** Refused renames carry the reason that is shown to the user. */
export class RenameRefused extends Error {}

/**
 * One symbol graph across Solidity and TypeScript. TypeScript sees every imported `.sol` file as a typed module built
 * from the index, and TypeScript member accesses are mapped back to Solidity declarations.
 */
export class Workspace {
	#overlay = new Map()
	#modules = new Map()
	#generation = 0
	#tsVersions = new Map()

	constructor({ root, Index, remappings, libs }) {
		this.root = root
		const read = (file) => this.#overlay.get(file) ?? readText(file)
		this.index = new Index({ read, resolveImport: createImportResolver({ exists: existsSync, remappings, libs }) })
		for (const file of listFiles(root, '.sol')) this.index.unit(file)
		const configPath = path.join(root, 'tsconfig.json')
		const config = ts.parseJsonConfigFileContent(
			ts.readConfigFile(configPath, ts.sys.readFile).config ?? {},
			ts.sys,
			root,
			undefined,
			configPath,
		)
		this.tsFiles = new Set(config.fileNames)
		const { options } = config
		const { fileExists, readFile, directoryExists, realpath } = ts.sys
		const moduleHost = { fileExists, readFile, directoryExists, realpath }
		const resolutionCache = ts.createModuleResolutionCache(root, (name) => name, options)
		this.service = ts.createLanguageService({
			getCompilationSettings: () => options,
			getScriptFileNames: () => [...this.tsFiles],
			getScriptVersion: (file) =>
				file.endsWith('.sol') ? String(this.#module(file).version) : String(this.#tsVersions.get(file) ?? 0),
			getScriptSnapshot: (file) => {
				const text = file.endsWith('.sol') ? this.#module(file).text : read(file)
				return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
			},
			getScriptKind: (file) =>
				file.endsWith('.sol') ? ts.ScriptKind.TS : (ts.getScriptKindFromFileName?.(file) ?? ts.ScriptKind.Unknown),
			getCurrentDirectory: () => root,
			getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
			fileExists,
			readFile,
			realpath,
			directoryExists,
			readDirectory: ts.sys.readDirectory,
			getDirectories: ts.sys.getDirectories,
			resolveModuleNameLiterals: (literals, from, redirect, settings, source) =>
				literals.map((literal) => {
					if (literal.text.endsWith('.sol')) {
						const target = literal.text.startsWith('.')
							? path.resolve(path.dirname(from), literal.text)
							: createImportResolver({ exists: existsSync, remappings, libs })(from, literal.text)
						if (!target || this.index.unit(target) === undefined) return { resolvedModule: undefined }
						return {
							resolvedModule: { resolvedFileName: target, extension: ts.Extension.Dts, isExternalLibraryImport: false },
						}
					}
					const mode = ts.getModeForUsageLocation(source, literal, settings)
					return ts.resolveModuleName(literal.text, from, settings, moduleHost, resolutionCache, redirect, mode)
				}),
		})
	}

	/** Replaces the live text of a file. Returns whether TypeScript can observe the change. */
	setText(file, text) {
		if (!file.endsWith('.sol')) {
			if (this.#overlay.get(file) === text) return false
			this.#overlay.set(file, text)
			this.#tsVersions.set(file, (this.#tsVersions.get(file) ?? 0) + 1)
			if (!this.tsFiles.has(file) && /\.[cm]?[jt]sx?$/.test(file)) this.tsFiles.add(file)
			return true
		}
		this.#overlay.set(file, text)
		if (!this.index.setFile(file, text)) return false
		this.#generation++
		let observable = false
		for (const [known, module] of this.#modules) {
			const { version } = module
			if (this.#module(known).version !== version) observable = true
		}
		return observable
	}

	/** Forgets the live text and returns to the file on disk. */
	reload(file) {
		this.#overlay.delete(file)
		const text = readText(file)
		if (text === undefined) {
			if (file.endsWith('.sol')) this.index.removeFile(file)
			this.#generation++
			return true
		}
		const changed = this.setText(file, text)
		this.#overlay.delete(file)
		return changed
	}

	text(file) {
		return file.endsWith('.sol') ? this.index.text(file) : (this.#overlay.get(file) ?? readText(file))
	}

	/**
	 * Typed module for a Solidity file. While a declaration is half typed the previous module stays in place, so
	 * TypeScript callers keep their types. Edits inside bodies never hold the module back.
	 */
	#module(file) {
		const cached = this.#modules.get(file)
		if (cached?.generation === this.#generation) return cached
		const entry = cached ?? { version: 0, text: undefined, held: false }
		entry.generation = this.#generation
		this.#modules.set(file, entry)
		const abis = this.index.abis(file)
		const damaged = [...this.index.closure(file)].some((other) => this.index.unit(other)?.damagedSurface)
		const failed = !abis.size || [...abis.values()].some(({ error }) => error)
		entry.held = entry.text !== undefined && (damaged || failed)
		if (entry.held) return entry
		const usable = [...abis].filter(([, { abi }]) => abi).sort(([a], [b]) => (a < b ? -1 : 1))
		const text = usable.length
			? generateDts(usable.map(([name, { abi }]) => [name, withSortedKeys([...abi].sort(compareAbi))]))
			: 'export {}'
		if (text !== entry.text) {
			entry.text = text
			entry.version++
		}
		return entry
	}

	moduleText(file) {
		return this.#module(file).text
	}

	tsDiagnostics(file) {
		return [...this.service.getSyntacticDiagnostics(file), ...this.service.getSemanticDiagnostics(file)].map(
			(diagnostic) => ({
				s: diagnostic.start ?? 0,
				e: (diagnostic.start ?? 0) + (diagnostic.length ?? 0),
				message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
				code: diagnostic.code,
			}),
		)
	}

	// ---- TypeScript to Solidity --------------------------------------------------------------------------------
	/** Contracts whose generated export has exactly the type of `expression`. */
	#contractsOf(expression, program) {
		const checker = program.getTypeChecker()
		const type = checker.getTypeAtLocation(expression)
		const nameSymbol = type.getProperty('name')
		const abiSymbol = type.getProperty('humanReadableAbi')
		if (!nameSymbol || !abiSymbol) return []
		const name = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(nameSymbol, expression))
		if (!name.isStringLiteral()) return []
		const abiType = checker.getTypeOfSymbolAtLocation(abiSymbol, expression)
		const found = []
		for (const file of this.#modules.keys()) {
			const source = program.getSourceFile(file)
			const moduleSymbol = source && checker.getSymbolAtLocation(source)
			const exported = moduleSymbol?.exports?.get(name.value)
			const exportedAbi = exported && checker.getTypeOfSymbol(exported).getProperty('humanReadableAbi')
			if (!exportedAbi || checker.getTypeOfSymbol(exportedAbi) !== abiType) continue
			const contract = this.index.contract(file, name.value)
			if (contract) found.push(contract)
		}
		return found
	}

	/** Solidity declarations named by a TypeScript identifier. */
	#solidityTargets(node, program) {
		const { parent } = node
		if (
			ts.isPropertyAccessExpression(parent) &&
			parent.name === node &&
			ts.isPropertyAccessExpression(parent.expression)
		) {
			if (HANDLERS.has(parent.expression.name.text)) {
				const contracts = this.#contractsOf(parent.expression.expression, program)
				return contracts.flatMap((contract) => this.index.exposed(contract, node.text))
			}
		}
		const checker = program.getTypeChecker()
		let symbol = checker.getSymbolAtLocation(node)
		if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
		const origin = symbol?.declarations?.[0]?.getSourceFile().fileName
		if (!origin?.endsWith('.sol')) return []
		const contract = this.index.contract(origin, symbol.name)
		return contract ? [contract] : []
	}

	#identifierAt(file, offset, program) {
		const source = program.getSourceFile(file)
		if (!source) return undefined
		const visit = (node) => {
			if (offset < node.getStart(source) || offset > node.getEnd()) return undefined
			return ts.forEachChild(node, visit) ?? (ts.isIdentifier(node) ? node : undefined)
		}
		return visit(source)
	}

	/** Declarations at a position in either language, with the span under the cursor. */
	targetsAt(file, offset) {
		if (file.endsWith('.sol')) {
			const found = this.index.at(file, offset)
			return found && { s: found.s, e: found.e, name: found.name, decls: [found.decl] }
		}
		const program = this.service.getProgram()
		const node = this.#identifierAt(file, offset, program)
		if (!node) return undefined
		const decls = this.#solidityTargets(node, program)
		return decls.length ? { s: node.getStart(), e: node.getEnd(), name: node.text, decls } : undefined
	}

	definition(file, offset) {
		const found = this.targetsAt(file, offset)
		if (!found) return []
		// From TypeScript the most derived declaration is the one that runs.
		const decls = found.decls.filter(
			(decl, i) => found.decls.findIndex((other) => other === decl || this.index.family(other).has(decl)) === i,
		)
		return decls.map((decl) => ({ file: decl.file, ...pickSpan(this.index.span(decl)) }))
	}

	#family(decls) {
		return new Set(decls.flatMap((decl) => [...this.index.family(decl)]))
	}

	#tsReferences(family) {
		const program = this.service.getProgram()
		const names = new Set([...family].map((decl) => decl.name))
		const refs = []
		const uncertain = []
		for (const file of this.tsFiles) {
			const source = program.getSourceFile(file)
			if (!source || ![...names].some((name) => source.text.includes(name))) continue
			const visit = (node) => {
				if (ts.isIdentifier(node) && names.has(node.text)) {
					const targets = this.#solidityTargets(node, program)
					const matching = targets.filter((target) => family.has(target))
					const ref = { file, s: node.getStart(source), e: node.getEnd(), name: node.text }
					if (matching.length) refs.push(ref)
					// TypeScript cannot tell two Solidity overloads apart by name.
					if (matching.length && matching.length < targets.length) uncertain.push(ref)
				}
				ts.forEachChild(node, visit)
			}
			visit(source)
		}
		return { refs, uncertain }
	}

	references(file, offset) {
		const found = this.targetsAt(file, offset)
		if (!found) return undefined
		const family = this.#family(found.decls)
		const solidity = this.index.references(family)
		const typescript = this.#tsReferences(family)
		return {
			name: found.name,
			family,
			declarations: [...family].map((decl) => ({
				file: decl.file,
				name: decl.name,
				...pickSpan(this.index.span(decl)),
			})),
			refs: [...solidity.refs, ...typescript.refs].map(({ file, name, s, e }) => ({ file, name, s, e })),
			uncertain: [...solidity.uncertain, ...typescript.uncertain],
		}
	}

	// ---- rename ------------------------------------------------------------------------------------------------
	/** Edits per file for a rename in either language. Throws `RenameRefused` instead of returning a partial result. */
	rename(file, offset, newName) {
		if (!isRenameTarget(newName)) throw new RenameRefused(`'${newName}' is not a valid Solidity name`)
		const found = this.references(file, offset)
		if (!found) throw new RenameRefused('There is no Solidity symbol here')
		const [first] = found.family
		if (found.name !== first.name) throw new RenameRefused(`'${found.name}' is an import alias of '${first.name}'`)
		const outside = found.declarations.find(
			(decl) => decl.file.includes('/node_modules/') || !decl.file.startsWith(this.root),
		)
		if (outside) throw new RenameRefused(`'${first.name}' is declared in a dependency: ${outside.file}`)
		if (found.uncertain.length) {
			const [{ file: where, s }] = found.uncertain
			throw new RenameRefused(`Cannot prove what '${first.name}' refers to at ${path.relative(this.root, where)}:${s}`)
		}
		this.#refuseCollisions(found.family, newName)

		const edits = new Map()
		const seen = new Set()
		const add = ({ file, s, e }) => {
			if (seen.has(`${file}:${s}`)) return
			seen.add(`${file}:${s}`)
			if (!edits.has(file)) edits.set(file, [])
			edits.get(file).push({ s, e, newText: newName })
		}
		for (const item of [...found.declarations, ...found.refs]) if (item.name === first.name) add(item)
		this.#verify(edits)
		return edits
	}

	#refuseCollisions(family, newName) {
		for (const decl of family) {
			const siblings = ['members', 'params', 'returns', 'fields', 'values'].flatMap((key) => decl.parent?.[key] ?? [])
			const scope =
				decl.parent?.kind === 'contract' && this.index.linearize
					? this.index
							.files()
							.flatMap((file) => this.index.unit(file).decls ?? [])
							.filter((other) => other.kind === 'contract' && this.index.linearize(other).includes(decl.parent))
							.flatMap((other) => this.index.linearize(other).flatMap((base) => base.members))
					: decl.parent
						? siblings
						: (this.index.unit(decl.file).decls ?? [])
			if (scope.some((other) => other.name === newName && !family.has(other))) {
				throw new RenameRefused(`'${newName}' already exists in the scope of '${decl.name}'`)
			}
		}
	}

	/** Applies the edits, re-derives every affected fact and restores the previous state. */
	#verify(edits) {
		if (!this.index.bind) return
		const { index } = this
		const affected = index.files().filter((file) => [...index.closure(file)].some((other) => edits.has(other)))
		const shape = () =>
			affected.map((file) => {
				const { refs, unresolved } = index.bind(file)
				const ordinals = refs.map(({ decl }) => `${decl.file}#${index.declarations(decl.file).indexOf(decl)}`)
				return `${ordinals.join()}|${unresolved.length}|${index.unit(file).errors.length}`
			})
		const tsErrors = () => [...this.tsFiles].map((file) => this.tsDiagnostics(file).length)
		const before = shape()
		const tsBefore = tsErrors()
		const previous = new Map([...edits.keys()].map((file) => [file, this.text(file)]))
		const overlaid = new Map([...edits.keys()].map((file) => [file, this.#overlay.has(file)]))
		try {
			for (const [file, list] of edits) this.setText(file, applyEdits(previous.get(file), list))
			const after = shape()
			const broken = affected.find((_, i) => before[i] !== after[i])
			if (broken)
				throw new RenameRefused(`The new name changes what other code means in ${path.relative(this.root, broken)}`)
			const files = [...this.tsFiles]
			const tsAfter = tsErrors()
			const failing = files.find((_, i) => tsAfter[i] > tsBefore[i])
			if (failing) {
				const [{ message }] = this.tsDiagnostics(failing)
				throw new RenameRefused(
					`${path.relative(this.root, failing)} uses this name in a way that cannot be renamed safely: ${message}`,
				)
			}
		} finally {
			for (const [file, text] of previous) {
				this.setText(file, text)
				if (!overlaid.get(file)) this.#overlay.delete(file)
			}
		}
	}
}

const pickSpan = ({ s, e }) => ({ s, e })

export const applyEdits = (text, edits) => {
	let result = text
	for (const { s, e, newText } of [...edits].sort((a, b) => b.s - a.s))
		result = result.slice(0, s) + newText + result.slice(e)
	return result
}
