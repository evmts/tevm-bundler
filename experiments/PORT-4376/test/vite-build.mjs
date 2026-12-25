/**
 * A real Vite production build with the original plugin and with this one.
 *
 *   node test/vite-build.mjs --repo <built checkout> --work <directory>
 *
 * Passes when both bundles are byte-identical, no module went through the fallback, and a contract that does not compile
 * fails the build with solc's message.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const option = (/** @type {string} */ name) =>
	path.resolve(/** @type {string} */ (process.argv[process.argv.indexOf(`--${name}`) + 1]))
const repo = option('repo')
const here = fileURLToPath(new URL('..', import.meta.url))
const url = (/** @type {string} */ p) => pathToFileURL(p).href
const vite = createRequire(`${repo}/packages/vite/`).resolve('vite/package.json')
const { build } = await import(url(path.join(path.dirname(vite), 'dist/node/index.js')))
const { vitePluginTevm } = await import(url(`${repo}/packages/vite/dist/index.js`))
const { solidity } = await import('../src/plugin.mjs')

const root = mkdtempSync(path.join(option('work'), 'vite-'))
const write = (/** @type {string} */ name, /** @type {string} */ text) => {
	mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
	writeFileSync(path.join(root, name), text)
}
cpSync(path.join(here, 'demo/contracts'), path.join(root, 'src/contracts'), { recursive: true })
cpSync(
	path.join(here, 'node_modules/@openzeppelin/contracts'),
	path.join(root, 'node_modules/@openzeppelin/contracts'),
	{
		recursive: true,
		dereference: true,
		filter: (p) => !p.includes(`contracts${path.sep}build`),
	},
)
write('package.json', '{"private":true,"type":"module"}')
write('tsconfig.json', '{"compilerOptions":{"plugins":[{"name":"@tevm/ts-plugin"}]}}')
write('remappings.txt', '@demo/=src/contracts/\r\n')
write('node_modules/@tevm/contract/package.json', '{"name":"@tevm/contract","type":"module","exports":"./index.js"}')
write('node_modules/@tevm/contract/index.js', 'export const createContract = (c) => ({ ...c, made: true })\n')
write(
	'src/contracts/Token.sol',
	`// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Votes} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Votes.sol";
import {ERC20Permit, Nonces} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {Counter} from "@demo/Counter.sol";
/// @notice A voting token
contract Token is ERC20, ERC20Permit, ERC20Votes, Counter {
	constructor() ERC20("T", "T") ERC20Permit("T") {}
	function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Votes) { super._update(from, to, value); }
	function nonces(address who) public view override(ERC20Permit, Nonces) returns (uint256) { return super.nonces(who); }
}
`,
)
write('index.html', '<!doctype html><script type="module" src="/src/main.js"></script>')
write(
	'src/main.js',
	"import { Token } from './contracts/Token.sol'\nimport { Governor } from '@openzeppelin/contracts/governance/Governor.sol'\ndocument.body.textContent = JSON.stringify([Token, Governor])\n",
)
process.chdir(root)

const run = async (/** @type {any} */ plugin) => {
	const from = performance.now()
	const result = /** @type {any} */ (
		await build({ root, logLevel: 'silent', plugins: [plugin], build: { write: false, minify: false } })
	)
	return { ms: performance.now() - from, code: result.output.find((/** @type {any} */ o) => o.isEntry).code }
}
/** @type {string[]} */
const log = []
const candidate = () =>
	solidity({ original: () => Promise.reject(new Error('fell back')), solcFrom: here, log: (l) => log.push(l) })

const theirs = await run(vitePluginTevm())
const ours = await run(candidate())
assert.equal(ours.code, theirs.code)
assert.equal(log.filter((l) => l.endsWith('via front end')).length, 2)
assert.equal(log.filter((l) => l.startsWith('confirmed')).length, 2)
console.log(`identical bundles of ${ours.code.length} characters`)

const token = readFileSync('src/contracts/Token.sol', 'utf8')
writeFileSync('src/contracts/Token.sol', token.replace('return super.nonces(who);', 'return who;'))
await assert.rejects(run(candidate()), /Return argument type address is not implicitly convertible/)
console.log('a contract with a type error fails the build')
