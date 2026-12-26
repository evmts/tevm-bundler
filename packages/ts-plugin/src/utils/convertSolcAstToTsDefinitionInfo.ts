import { readFileSync } from 'node:fs'
import type { Node } from 'solidity-ast/node.js'
import type { SolcInput } from 'solidity-ast/solc.js'
import type typescript from 'typescript/lib/tsserverlibrary.js'

/**
 * Adapter from solc to typescript
 * When given basic solc information it will turn it into a TypeScript DefinitionInfo object
 */
export function convertSolcAstToTsDefinitionInfo(
	astNode: Node,
	fileName: string,
	containerName: string,
	solcInput: SolcInput,
	ts: typeof typescript,
): typescript.DefinitionInfo {
	let [start, length] = astNode.src.split(':').map(Number)

	let kind = ts.ScriptElementKind.unknown
	let name = 'unknown'
	if (astNode.nodeType === 'VariableDeclaration') {
		kind = ts.ScriptElementKind.variableElement
		name = astNode.name
	} else if (astNode.nodeType === 'FunctionDefinition') {
		kind = ts.ScriptElementKind.functionElement
		name = astNode.name
	}

	const original = readFileSync(fileName, 'utf8')
	const compiled = solcInput.sources[fileName]?.content ?? original
	// solc counts UTF-8 bytes. TypeScript counts UTF-16 units. Decode the
	// prefix and node separately before accounting for rewritten imports.
	if (Buffer.byteLength(compiled) !== compiled.length) {
		const bytes = Buffer.from(compiled)
		const end = start + length
		if (start >= 0 && length >= 0 && end <= bytes.length) {
			length = bytes.toString('utf8', start, end).length
			start = bytes.toString('utf8', 0, start).length
		}
	}
	const offset = compiled.length - original.length

	// Create and return the TypeScript DefinitionInfo object
	return {
		fileName,
		textSpan: ts.createTextSpan(start - offset, length),
		kind,
		name,
		containerKind: ts.ScriptElementKind.classElement,
		containerName,
	}
}
