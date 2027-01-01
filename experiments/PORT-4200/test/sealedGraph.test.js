import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { arms, compile, improved, sealed, solc, today } from '../src/arms.js'
import { create2, functions, rebuildFromRepository, stripMetadata } from '../src/checks.js'
import { forgeBuild, freshDir, randomProject, solidityFiles, vaultProject, write } from '../src/fixtures.js'
import { inputDigest, SealError, sealGraph } from '../src/sealGraph.js'

const head = 'pragma solidity ^0.8.24;\n'
const project = (/** @type {Record<string, string>} */ files, options = {}) => {
	const root = write(freshDir(), files)
	return { root, entry: join(root, 'src/A.sol'), remappings: {}, libs: [], ...options }
}
const contract = (/** @type {any} */ built, /** @type {string} */ name) => built.output.contracts[built.entry][name]
const runtime = (/** @type {any} */ c) => c.evm.deployedBytecode.object

/** The edges solc actually followed, read from its AST. */
const followed = (/** @type {any} */ output) =>
	Object.fromEntries(
		Object.entries(output.sources).map(([name, { ast }]) => [
			name,
			ast.nodes
				.filter((/** @type {any} */ n) => n.nodeType === 'ImportDirective')
				.map((/** @type {any} */ n) => n.absolutePath),
		]),
	)

// Two checkouts of one repository, at paths of different length. Compiled once and shared by the tests below.
const alice = vaultProject(freshDir('alice'))
const bob = vaultProject(write(join(freshDir('bob'), 'ci/deeper/checkout'), { '.keep': '' }))
const built = Object.fromEntries(arms.map((arm) => [arm.name, { alice: arm.build(alice), bob: arm.build(bob) }]))
const vault = (/** @type {string} */ arm, /** @type {'alice' | 'bob'} */ who) => contract(built[arm]?.[who], 'Vault')

test('judge: CREATE2 matches the EIP-1014 example', () => {
	assert.equal(create2('0'.repeat(40), '0'.repeat(64), '00'), '0x4d1a2e2bb4f88f0250f26ffff098b0b30b26bf38')
})

test('bytecode depends on the checkout path today, and not in the alternatives', () => {
	assert.notEqual(runtime(vault('today', 'alice')), runtime(vault('today', 'bob')))
	// Control: only the metadata hash moves. The executable code was always the same.
	assert.equal(stripMetadata(runtime(vault('today', 'alice'))), stripMetadata(runtime(vault('today', 'bob'))))
	for (const arm of ['improved', 'sealed']) {
		assert.equal(runtime(vault(arm, 'alice')), runtime(vault(arm, 'bob')))
		assert.deepEqual(built[arm]?.alice.input, built[arm]?.bob.input)
	}
})

test('all arms agree on executable code and ABI', () => {
	for (const arm of ['improved', 'sealed']) {
		assert.equal(stripMetadata(runtime(vault(arm, 'alice'))), stripMetadata(runtime(vault('today', 'alice'))))
		assert.deepEqual(vault(arm, 'alice').abi, vault('today', 'alice').abi)
	}
})

test('only sealed can be rebuilt exactly from the repository and its metadata', () => {
	const files = solidityFiles(alice.root)
	for (const arm of ['today', 'improved']) {
		assert.ok(rebuildFromRepository(vault(arm, 'alice').metadata, files).missing.length > 0)
	}
	const { missing, input } = rebuildFromRepository(vault('sealed', 'alice').metadata, files)
	assert.deepEqual(missing, [])
	const again = compile(input).contracts['src/Vault.sol'].Vault
	assert.equal(again.evm.bytecode.object, vault('sealed', 'alice').evm.bytecode.object)
	// Control: the judge notices a repository that differs by one byte.
	const tampered = files.map((content) => content.replace('10_000', '10_001'))
	assert.deepEqual(rebuildFromRepository(vault('sealed', 'alice').metadata, tampered).missing, ['src/math/Fees.sol'])
})

const forgeBin = process.env['FORGE_BIN'] ?? ''
const needsForge = { skip: !forgeBin && 'FORGE_BIN is not set' }
const evmVersion = JSON.parse(vault('sealed', 'alice').metadata).settings.evmVersion

test('sealed bytecode is byte-identical to forge', needsForge, () => {
	const forge = forgeBuild(alice, forgeBin, { evmVersion })
	assert.equal(vault('sealed', 'alice').evm.bytecode.object, forge.creation)
	assert.equal(runtime(vault('sealed', 'alice')), forge.runtime)
	for (const arm of ['today', 'improved']) {
		assert.notEqual(runtime(vault(arm, 'alice')), forge.runtime)
		assert.equal(stripMetadata(runtime(vault(arm, 'alice'))), stripMetadata(forge.runtime))
	}
})

test('forge auto-detected remappings must be passed on for equality', needsForge, () => {
	const forge = forgeBuild(alice, forgeBin, { evmVersion, detectRemappings: true })
	assert.ok(Object.keys(forge.remappings).length > 1)
	assert.notEqual(runtime(vault('sealed', 'alice')), forge.runtime)
	const configured = { ...alice, remappings: forge.remappings }
	assert.equal(runtime(contract(sealed.build(configured), 'Vault')), forge.runtime)
	assert.notEqual(runtime(contract(today.build(configured), 'Vault')), forge.runtime)
	assert.notEqual(runtime(contract(improved.build(configured), 'Vault')), forge.runtime)
})

test('optimizer settings must be passed on for equality', needsForge, () => {
	const forge = forgeBuild(alice, forgeBin, { evmVersion, optimizer: true })
	// No arm matches, not even in executable code: @tevm/compiler has no way to pass the setting to solc.
	for (const arm of arms) {
		assert.notEqual(stripMetadata(runtime(vault(arm.name, 'alice'))), stripMetadata(forge.runtime))
	}
	const input = sealed.input(sealed.resolve(alice))
	const optimized = { ...input, settings: { ...input.settings, optimizer: { enabled: true, runs: 200 } } }
	assert.equal(runtime(compile(optimized).contracts['src/Vault.sol'].Vault), forge.runtime)
})

test('editor offsets land on the function name', () => {
	const misses = (/** @type {typeof arms[number]} */ arm) => {
		const b = built[arm.name]?.alice
		let missed = 0
		for (const [name, { ast }] of Object.entries(/** @type {any} */ (b).output.sources)) {
			const raw = fs.readFileSync(/** @type {any} */ (b).files[name], 'utf8')
			for (const fn of functions(ast)) {
				if (!raw.slice(arm.locate(b, name, fn.start)).startsWith(`function ${fn.name}`)) missed++
			}
		}
		return missed
	}
	assert.ok(misses(today) > 0)
	assert.equal(misses(improved), 0)
	assert.equal(misses(sealed), 0)
})

test('40 random graphs: solc follows exactly the edges moduleFactory chose, over untouched sources', () => {
	let sealedEdges = 0
	let hijacked = 0
	for (let seed = 1; seed <= 40; seed++) {
		const p = randomProject(freshDir(`fuzz-${seed}`), seed)
		const { graph, output, input } = sealed.build(p)
		const expected = Object.fromEntries(
			[...today.resolve(p).values()].map(({ id, importedIds }) => [
				id.slice(p.root.length + 1),
				importedIds.map((to) => to.slice(p.root.length + 1)),
			]),
		)
		assert.deepEqual({ ...followed(output) }, expected, `seed ${seed}`)
		for (const [name, { content }] of Object.entries(input.sources)) {
			assert.equal(content, fs.readFileSync(join(p.root, name), 'utf8'))
		}
		sealedEdges += graph.sealedEdges
		// Control: without the added remappings solc must fail or follow other edges, whenever any were added.
		if (graph.sealedEdges > 0) {
			const plain = graph.remappings.filter((remapping) => !remapping.includes(':'))
			const naive = { ...input, settings: { ...input.settings, remappings: plain } }
			let same = true
			try {
				assert.deepEqual({ ...followed(compile(naive)) }, expected)
			} catch {
				same = false
			}
			assert.equal(same, false, `seed ${seed}`)
			hijacked++
		}
	}
	assert.ok(sealedEdges > 0 && hijacked > 0)
})

test('negative controls: every source change is visible, and a comment changes only metadata', () => {
	const files = {
		'src/A.sol': `${head}import "./B.sol";\ncontract A is B {}`,
		'src/B.sol': `${head}contract B { uint256 public x = 1; }`,
	}
	const base = sealed.build(project(files))
	const digest = (/** @type {any} */ b) => inputDigest(b.input, solc.version())
	const comment = sealed.build(project({ ...files, 'src/B.sol': `${files['src/B.sol']} // note` }))
	const logic = sealed.build(project({ ...files, 'src/B.sol': files['src/B.sol'].replace('x = 1', 'x = 2') }))
	assert.equal(new Set([base, comment, logic].map(digest)).size, 3)
	assert.notEqual(runtime(contract(base, 'A')), runtime(contract(comment, 'A')))
	assert.equal(stripMetadata(runtime(contract(base, 'A'))), stripMetadata(runtime(contract(comment, 'A'))))
	assert.notEqual(contract(base, 'A').evm.bytecode.object, contract(logic, 'A').evm.bytecode.object)
	assert.notEqual(inputDigest(base.input, '0.8.38'), digest(base))
})

test('an import that escapes its remapping target is rejected by every arm', () => {
	const p = project({ 'src/A.sol': `${head}import "@x/../../secret.sol";`, 'secret.sol': head, 'lib/x/B.sol': head })
	p.remappings = { '@x/': `${p.root}/lib/x/` }
	for (const arm of arms) assert.throws(() => arm.build(p), /escapes remapping target|Could not resolve/)
})

test('pnpm: a package finds its own dependency behind a symlink', () => {
	const p = project({
		'src/A.sol': `${head}import {P} from "p/P.sol";\ncontract A is P {}`,
		'node_modules/.pnpm/p@1/node_modules/p/P.sol': `${head}import {Q} from "q/Q.sol";\ncontract P is Q {}`,
		'node_modules/.pnpm/q@1/node_modules/q/Q.sol': `${head}contract Q { uint256 public q; }`,
	})
	fs.symlinkSync('.pnpm/p@1/node_modules/p', join(p.root, 'node_modules/p'))
	fs.symlinkSync('../../q@1/node_modules/q', join(p.root, 'node_modules/.pnpm/p@1/node_modules/q'))
	assert.throws(() => today.build(p), /Could not resolve import q\/Q\.sol/)
	assert.throws(() => improved.build(p), /Could not resolve import q\/Q\.sol/)
	assert.ok(contract(sealed.build(p), 'A'))
})

test('one real file behind two symlinks is compiled once', () => {
	const p = project({
		'src/A.sol': `${head}import "../one/T.sol";\nimport "../two/T.sol";\ncontract A is T {}`,
		'shared/T.sol': `${head}contract T { uint256 public t; }`,
	})
	fs.symlinkSync('shared', join(p.root, 'one'))
	fs.symlinkSync('shared', join(p.root, 'two'))
	assert.throws(() => today.build(p), /Compilation failed/)
	assert.ok(contract(sealed.build(p), 'A'))
})

test('monorepo: a package hoisted above the root keeps a portable name', () => {
	const make = () => {
		const repo = write(freshDir('mono'), {
			'node_modules/@acme/tokens/package.json': '{"name":"@acme/tokens"}',
			'node_modules/@acme/tokens/T.sol': `${head}contract T { uint256 public t; }`,
			'apps/web/src/A.sol': `${head}import {T} from "@acme/tokens/T.sol";\ncontract A is T {}`,
		})
		const root = join(repo, 'apps/web')
		return { root, entry: join(root, 'src/A.sol'), remappings: {}, libs: [] }
	}
	const [one, two] = [sealed.build(make()), sealed.build(make())]
	assert.deepEqual(Object.keys(one.input.sources), ['@acme/tokens/T.sol', 'src/A.sol'])
	assert.deepEqual(one.input, two.input)
})

test('monorepo: a remapping that points above the root leaks no machine path', () => {
	const make = () => {
		const repo = write(freshDir('mono'), {
			'contracts/T.sol': `${head}contract T { uint256 public t; }`,
			'apps/web/src/A.sol': `${head}import {T} from "@shared/T.sol";\ncontract A is T {}`,
		})
		const root = join(repo, 'apps/web')
		return { root, entry: join(root, 'src/A.sol'), remappings: { '@shared/': `${repo}/contracts/` }, libs: [], repo }
	}
	const [one, two] = [make(), make()]
	const [a, b] = [sealed.build(one), sealed.build(two)]
	assert.deepEqual(a.input, b.input)
	assert.ok(!JSON.stringify(a.input).includes(one.repo))
	assert.equal(runtime(contract(a, 'A')), runtime(contract(b, 'A')))
})

test('pragmas that solc accepts are accepted', () => {
	for (const pragma of ['pragma solidity ^0.8;', 'pragma solidity 0.8.24 || ^0.8.30;', 'pragma solidity >=0.8.0 <1;']) {
		const p = project({ 'src/A.sol': `${pragma}\ncontract A {}` })
		assert.throws(() => today.build(p), /No valid pragma/)
		assert.ok(contract(sealed.build(p), 'A'))
	}
	// Control: solc still enforces the constraint.
	assert.throws(
		() => sealed.build(project({ 'src/A.sol': 'pragma solidity ^0.7;\ncontract A {}' })),
		/different compiler version/,
	)
})

test('all broken imports are reported together with their positions', () => {
	const p = project({
		'src/A.sol': `${head}import "./Gone.sol";\nimport "./B.sol";\nimport "nope/X.sol";`,
		'src/B.sol': `${head}import "./AlsoGone.sol";`,
	})
	assert.throws(
		() => sealGraph(p),
		(error) => {
			assert.ok(error instanceof SealError)
			const at = error.problems.map(({ file, line, column }) => `${file.slice(p.root.length + 1)}:${line}:${column}`)
			assert.deepEqual(at, ['src/A.sol:2:9', 'src/A.sol:4:9', 'src/B.sol:2:9'])
			return true
		},
	)
})

test('no machine path reaches the compiler input', () => {
	assert.ok(JSON.stringify(built['today']?.alice.input).includes(alice.root))
	assert.ok(!JSON.stringify(built['sealed']?.alice.input).includes(alice.root))
})
