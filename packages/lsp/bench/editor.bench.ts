import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runSync } from 'effect/Effect'
import ts from 'typescript/lib/tsserverlibrary.js'
import { afterAll, beforeAll, bench, describe } from 'vitest'
import { hashText } from '../src/hashText.js'
import { language } from '../src/language.js'
import { loadProjectConfig } from '../src/loadProjectConfig.js'
import { SolFile } from '../src/SolFile.js'

const options = { time: 250, warmupTime: 60, warmupIterations: 3, throws: true }
const names = Array.from({ length: 12 }, (_, i) => 'Item' + i)
const source =
	'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n' +
	names.map((name) => '// 価格 💬\ncontract ' + name + ' { uint public value; }').join('\n')
const longText = source.repeat(100)
const snapshot = ts.ScriptSnapshot.fromString(source)
let root: string
let fileName: string
let document: SolFile
let expectedHash: number

beforeAll(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), 'tevm-editor-bench-')))
	const directory = path.join(root, 'packages', 'app', 'src', 'contracts')
	mkdirSync(directory, { recursive: true })
	writeFileSync(path.join(root, 'tevm.config.json'), JSON.stringify({ libs: ['vendor'], cacheDir: '.tevm' }))
	fileName = path.join(directory, 'Items.sol')
	writeFileSync(fileName, source)
	document = new SolFile(fileName, snapshot)
	if (document.mappings.length !== names.length) throw new Error('Incomplete initial mappings')
	let sum = 0n
	for (let i = 0; i < longText.length; i++) sum = (sum * 31n + BigInt(longText.charCodeAt(i))) & 0xffffffffn
	expectedHash = Number(sum)
}, 30_000)

afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true })
})

describe('@tevm/lsp offline editor', () => {
	bench(
		'snapshot timestamp for a large multilingual document',
		() => {
			if (hashText(longText) !== expectedHash) throw new Error('Incorrect editor timestamp')
		},
		options,
	)

	bench(
		'discover and rebase a config four directories above the document',
		() => {
			const loaded = runSync(loadProjectConfig(fileName))
			if (loaded.projectRoot !== root || !loaded.config.libs.includes(path.join(root, 'vendor'))) {
				throw new Error('Incorrect workspace resolution')
			}
		},
		options,
	)

	bench(
		'refresh a warm multi-contract document and rebuild navigation',
		() => {
			document.update(snapshot)
			if (document.mappings.length !== names.length) throw new Error('Lost declaration mapping')
		},
		options,
	)

	bench(
		'read every mapped identifier through the TypeScript service script',
		() => {
			const script = language.typescript?.getServiceScript(document)
			if (!script) throw new Error('Missing service script')
			for (const mapping of document.mappings) {
				const from = mapping.sourceOffsets[0]!
				const to = mapping.generatedOffsets[0]!
				const size = mapping.lengths[0]!
				if (source.slice(from, from + size) !== script.code.snapshot.getText(to, to + size)) {
					throw new Error('Incorrect navigation target')
				}
			}
		},
		options,
	)
})
