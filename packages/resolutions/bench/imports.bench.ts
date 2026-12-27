import { runSync } from 'effect/Effect'
import { bench, describe } from 'vitest'
import { moduleFactory } from '../src/index.js'
import type { FileAccessObject } from '../src/types.js'
import { resolveImportPath } from '../src/utils/resolveImportPath.js'
import { scanSolidityImports } from '../src/utils/scanSolidityImports.js'
import { updateImportPaths } from '../src/utils/updateImportPath.js'
import { updatePragma } from '../src/utils/updatePragma.js'

const options = { time: 200, warmupTime: 50, warmupIterations: 5, throws: true }
const version = 'pragma solidity >=0.8.20 <0.9;\n'
const entry = '/app/Main.sol'
const items = Array.from({ length: 64 }, (_, i) => 'Module' + i + '.sol')
const source = version + items.map((file) => 'import "./' + file + '";').join('\n')
const commented = items
	.map(
		(file) =>
			'/* import "omitted"; */\nstring constant s = "import \'ignored\';";\nimport { X } from "./' + file + '";',
	)
	.join('\n')
const escaped = items.map((file) => 'import "\\xf0\\x9f\\x98\\x80/\\xc3\\xa9/' + file + '";').join('\n')
const updates = items.map((name) => ({ original: './' + name, absolute: '/app/' + name, updated: '/app/' + name }))
const rewritten = version + items.map((name) => 'import "/app/' + name + '";').join('\n')
const pragmaLast = commented + '\n' + version
const mappings = Object.fromEntries([
	...items.map((_, index) => ['lib' + index + '/', '/lib' + index + '/']),
	['lib/', '/vendor/'],
	['lib/shared/', '/app/shared/'],
])
const files = new Map(items.map((file) => ['/app/' + file, version + 'import "./Base.sol";']))
files.set('/app/Base.sol', version + 'contract Base {}')
const access: FileAccessObject = {
	readFileSync: (name) => {
		const text = files.get(name)
		if (!text) throw new Error('Unexpected dependency ' + name)
		return text
	},
	readFile: async () => {
		throw new Error('Unexpected asynchronous read')
	},
	exists: async (name) => files.has(name),
	existsSync: (name) => files.has(name),
}

describe('@tevm/resolutions import processing', () => {
	bench(
		'skip quoted and commented decoys in a large source',
		() => {
			const found = scanSolidityImports(commented)
			if (found.length !== items.length || found[63]?.path !== './Module63.sol') throw new Error('Wrong import set')
		},
		options,
	)

	bench(
		'decode UTF-8 escaped import paths',
		() => {
			const found = scanSolidityImports(escaped)
			if (found.length !== items.length || found[0]?.path !== '😀/é/Module0.sol') throw new Error('Wrong decoded path')
		},
		options,
	)

	bench(
		'rewrite a module with 64 distinct targets',
		() => {
			if (runSync(updateImportPaths(source, updates)) !== rewritten) throw new Error('Unexpected rewrite')
		},
		options,
	)

	bench(
		'select an overlapping alias among unrelated mappings',
		() => {
			const target = runSync(resolveImportPath(entry, 'lib/shared/A.sol', mappings, [], true))
			if (target !== '/app/shared/A.sol') throw new Error('Wrong alias')
		},
		options,
	)

	bench(
		'validate a trailing pragma across comments and literals',
		() => {
			if (runSync(updatePragma(pragmaLast)) !== pragmaLast) throw new Error('Mutated version directive')
		},
		options,
	)

	bench(
		'build a wide graph converging on one shared dependency',
		() => {
			const graph = runSync(moduleFactory(entry, source, {}, [], access, true))
			if (graph.size !== items.length + 2 || graph.get(entry)?.code !== rewritten || !graph.has('/app/Base.sol')) {
				throw new Error('Unexpected graph')
			}
		},
		options,
	)
})
