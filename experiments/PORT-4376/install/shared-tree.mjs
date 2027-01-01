/**
 * One project folder, two Node architectures.
 *
 * On a Windows on ARM laptop an arm64 Node in the terminal and an x64 Node inside another program often use the same
 * node_modules, but npm installs platform packages for the architecture that ran it. This script builds that situation
 * with the repository's own loader and real binaries, then runs every layout under every Node it was given.
 *
 *   NODE_ARM64=... NODE_X64=... node install/shared-tree.mjs --repo <checkout> --work <directory>
 *        --arm64 <tevm_runtime_rs for arm64> --x64 <tevm_runtime_rs for x64>
 *
 * Without --arm64 and --x64 only the published state and the candidate are run. See ../bench/nodes.mjs for emulators.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodes } from '../bench/nodes.mjs'

/** @type {Record<string, string>} */
const options = {}
for (let i = 2; i < process.argv.length; i += 2)
	options[/** @type {string} */ (process.argv[i]).slice(2)] = path.resolve(/** @type {string} */ (process.argv[i + 1]))
const { repo = '', work = '' } = options
const here = fileURLToPath(new URL('..', import.meta.url))
const host = process.platform
const abi = { win32: '-msvc', linux: '-gnu' }[/** @type {'win32'} */ (host)] ?? ''

/** @param {string[]} platformPackages architectures to install @param {boolean} filled whether they contain a binary */
const native = (platformPackages, filled) => {
	const dir = mkdtempSync(path.join(work, 'tree-'))
	const parent = path.join(dir, 'node_modules', '@tevm', 'runtime-rs')
	mkdirSync(parent, { recursive: true })
	copyFileSync(path.join(repo, 'packages/runtime-rs/index.js'), path.join(parent, 'index.js'))
	writeFileSync(path.join(parent, 'package.json'), '{"name":"@tevm/runtime-rs","main":"index.js"}')
	for (const arch of platformPackages) {
		const name = `runtime-rs-${host}-${arch}${abi}`
		const file = `tevm_runtime_rs.${host}-${arch}${abi}.node`
		const child = path.join(dir, 'node_modules', '@tevm', name)
		mkdirSync(child, { recursive: true })
		writeFileSync(path.join(child, 'package.json'), JSON.stringify({ name: `@tevm/${name}`, main: file, cpu: [arch] }))
		if (filled) copyFileSync(/** @type {string} */ (options[arch]), path.join(child, file))
	}
	const contracts = JSON.stringify({
		A: {
			contractName: 'A',
			abi: [
				{ type: 'function', name: 'x', inputs: [], outputs: [{ type: 'uint256', name: '' }], stateMutability: 'view' },
			],
			userdoc: { kind: 'user', methods: {}, version: 1 },
		},
	})
	writeFileSync(
		path.join(dir, 'main.cjs'),
		`const { generateRuntimeJs } = require('@tevm/runtime-rs')\nPromise.resolve(generateRuntimeJs(${JSON.stringify(contracts)}, 'mjs', false, '@tevm/contract')).then((code) => console.log(code.includes('function x() view returns (uint256)') ? 'works' : 'wrong output'))\n`,
	)
	return dir
}
const candidate = () => {
	const dir = mkdtempSync(path.join(work, 'tree-'))
	const target = path.join(dir, 'node_modules', 'port-4376-any-arch-solidity')
	cpSync(path.join(here, 'src'), path.join(target, 'src'), { recursive: true })
	copyFileSync(path.join(here, 'package.json'), path.join(target, 'package.json'))
	cpSync(path.join(here, 'node_modules', 'js-sha3'), path.join(dir, 'node_modules', 'js-sha3'), {
		recursive: true,
		dereference: true,
	})
	writeFileSync(
		path.join(dir, 'A.sol'),
		'pragma solidity ^0.8.20;\ncontract A { uint256 public x; function f(uint8) external {} function f(uint16) external {} }\n',
	)
	writeFileSync(
		path.join(dir, 'main.cjs'),
		"import('port-4376-any-arch-solidity').then(({ createEngine }) => createEngine({ fallback: async () => { throw new Error('fell back') } }).load(__dirname + '/A.sol')).then(({ code }) => console.log(code.includes('function x() view returns (uint256)') ? 'works' : 'wrong output'))\n",
	)
	return dir
}

const both = options['arm64'] !== undefined && options['x64'] !== undefined
const layouts = {
	'runtime-rs as published: platform packages without a binary': native(['arm64', 'x64'], false),
	...(both
		? {
				'runtime-rs repaired, installed by arm64 Node': native(['arm64'], true),
				'runtime-rs repaired, installed by x64 Node': native(['x64'], true),
				'runtime-rs repaired, both architectures installed': native(['arm64', 'x64'], true),
			}
		: {}),
	'candidate, installed by either': candidate(),
}
const list = nodes()
console.table(
	Object.fromEntries(
		Object.entries(layouts).map(([name, dir]) => [
			name,
			Object.fromEntries(
				list.map(({ label, command: [exe = '', ...args] }) => {
					const run = spawnSync(exe, [...args, 'main.cjs'], { cwd: dir, encoding: 'utf8' })
					return [
						`${label} Node`,
						run.status === 0
							? run.stdout.trim()
							: `fails: ${(run.stderr.match(/^(?:Error|\w+Error|SyntaxError): .*/m)?.[0] ?? 'crash').slice(0, 60)}`,
					]
				}),
			),
		]),
	),
)
