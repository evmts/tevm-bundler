'use strict'

// The default Mac volume opens `./token.sol` when the file is `Token.sol`. Linux does not.
// On a Mac these tests use the real volume. On Linux they preload apfs-emulation.c.
//
// Set NATIVE_ADDON to a directory with index.js and its .node file to see the original
// addon in the same situation, and SOLC to an installed `solc` package to compile the results.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { ImportGraph } = require('../src/index.cjs')
const { project } = require('./support.cjs')

const root = project({
	'src/Main.sol': 'pragma solidity ^0.8.0;\nimport "./Token.sol";\nimport "./Vault.sol";\ncontract Main is Vault {}\n',
	'src/Token.sol': 'pragma solidity ^0.8.0;\ncontract Token {}\n',
	'src/Vault.sol': 'pragma solidity ^0.8.0;\nimport "../SRC/token.sol";\ncontract Vault { Token token; }\n',
	// The name on disk is composed of e and U+0301. The import uses the single character U+00E9.
	'accent/Main.sol': 'import "./Cafe\\xcc\\x81.sol";\nimport "./Caf\\u00e9.sol";\n',
	'accent/Cafe\u0301.sol': 'contract Cafe {}\n',
})
const at = (name) => path.join(root, name)
const ignoresCase = fs.existsSync(at('SRC/token.sol'))

const env = { ...process.env }
let skip = false
if (!ignoresCase) {
	const library = path.join(root, 'apfs.so')
	try {
		execFileSync('cc', ['-shared', '-fPIC', '-O1', '-o', library, path.join(__dirname, 'apfs-emulation.c'), '-ldl'])
		Object.assign(env, { APFS_ROOT: root, LD_PRELOAD: library })
	} catch {
		skip = `needs a volume that ignores case, or a C compiler on Linux (this is ${os.platform()})`
	}
}

const run = (entry, native = '') =>
	JSON.parse(
		execFileSync(process.execPath, [path.join(__dirname, 'portability-child.cjs'), at(entry), native], {
			env,
		}).toString(),
	)
const names = ({ modules }) => modules.map(({ id }) => path.relative(root, id).normalize('NFC')).sort()

function solcErrors({ modules }) {
	const sources = Object.fromEntries(modules.map(({ id, code }) => [id, { content: code }]))
	const input = { language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi'] } } } }
	const { errors = [] } = JSON.parse(require(process.env.SOLC).compile(JSON.stringify(input)))
	return errors.filter(({ severity }) => severity === 'error').map(({ message }) => message)
}

test('a file imported under two spellings is one module, and the wrong spelling is reported', { skip }, () => {
	const result = run('src/Main.sol')
	assert.deepEqual(names(result), ['src/Main.sol', 'src/Token.sol', 'src/Vault.sol'])
	assert.deepEqual(result.aliases, [
		{
			importer: at('src/Vault.sol'),
			specifier: '../SRC/token.sol',
			resolved: at('SRC/token.sol'),
			actual: at('src/Token.sol'),
		},
	])
	if (process.env.SOLC) assert.deepEqual(solcErrors(result), [])
})

test('a file imported under two compositions of é is one module', { skip }, () => {
	const result = run('accent/Main.sol')
	assert.equal(result.modules.length, 2)
	assert.equal(result.aliases.length, 1)
	assert.equal(result.aliases[0].actual, at('accent/Cafe\u0301.sol'))
})

test('the original addon returns that file twice, which solc rejects', {
	skip: skip || !process.env.NATIVE_ADDON,
}, () => {
	const result = run('src/Main.sol', process.env.NATIVE_ADDON)
	assert.deepEqual(names(result), ['SRC/token.sol', 'src/Main.sol', 'src/Token.sol', 'src/Vault.sol'])
	if (process.env.SOLC) assert.deepEqual(solcErrors(result), ['Identifier already declared.'])
})

test('where case matters the build fails and names the file on disk', { skip: ignoresCase }, () => {
	assert.throws(
		() => new ImportGraph().build(at('src/Main.sol')),
		(error) =>
			error.message.includes(at('SRC/token.sol')) &&
			error.message.endsWith(`The file on disk is ${at('src/Token.sol')}`),
	)
})

test('exact names are never reported, even when every name is compared', () => {
	const exact = project({
		'M.sol': 'import "./a/A.sol"; import "./b/A.sol";',
		'a/A.sol': 'import "../b/A.sol";',
		'b/A.sol': '',
	})
	for (const spelling of ['auto', 'always', 'off']) {
		const graph = new ImportGraph({ spelling })
		graph.build(path.join(exact, 'M.sol'))
		assert.deepEqual([graph.modules.size, graph.aliases], [3, []])
	}
})
