import { resolve } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { bench, describe } from 'vitest'
import { findNode } from '../src/utils/findNode.js'
import { matchesJsonAsConst, resolveJsonAsConst } from '../src/utils/resolveJsonAsConst.js'
import { solidityModuleResolver } from '../src/utils/solidityModuleResolver.js'

const options = { time: 200, warmupTime: 50, warmupIterations: 5, throws: true }
const root = resolve('editor-project')
const from = resolve(root, 'src/main.ts')
const info = { project: { getCurrentDirectory: () => root } } as unknown as ts.server.PluginCreateInfo
const rows = Array.from({ length: 128 }, (_, i) => 'Box.read().member' + i + '()')
const code = rows.join('\n')
const source = ts.createSourceFile(from, code, ts.ScriptTarget.Latest, true)
const end = code.indexOf('member127') + 2
const patterns = ['abi/**/*.json', 'build/*.abi.json']
const files = ['abi/token/Box.json', 'build/Box.abi.json', 'app/config.json', 'abi/Demo.sol'].map((path) =>
	resolve(root, path),
)
const json = JSON.stringify(rows.map((_, i) => ({ name: 'member' + i, type: 'function', inputs: [] })))
const buffer = ts.ScriptSnapshot.fromString(json)
const host = { getScriptSnapshot: () => buffer }
const expected = 'export default ' + json + ' as const'
const target = resolve(root, 'contracts/Box.sol')

describe('editor operations', () => {
	bench(
		'locate the last method among 128 calls',
		() => {
			if (findNode(source, end)?.getText() !== 'member127') throw new Error('wrong target')
		},
		options,
	)

	bench(
		'match ABI patterns across a mixed project',
		() => {
			const result = files.map((file) => matchesJsonAsConst(patterns, file, root))
			if (result.join() !== 'true,true,false,false') throw new Error('wrong script kind')
		},
		options,
	)

	bench(
		'wrap an open 128-entry ABI document',
		() => {
			const result = resolveJsonAsConst({ jsonAsConst: patterns }, 'abi/Box.json', {}, host, ts) as ts.IScriptSnapshot
			if (result.getText(0, result.getLength()) !== expected) throw new Error('wrong declaration')
		},
		options,
	)

	bench(
		'resolve a project-relative remapping from a nested consumer',
		() => {
			const result = solidityModuleResolver('contracts/Box.sol', ts, info, from, { isRemapped: true })
			if (result?.resolvedFileName !== target || result.extension !== ts.Extension.Dts) throw new Error('wrong module')
		},
		options,
	)
})
