/**
 * What does npm put on a Windows machine, and is there anything in it that could load?
 *
 *   node install/matrix.mjs [--work <empty directory>]
 *
 * npm resolves for win32 with either CPU through its own --os and --cpu flags, so this part is a real install from the
 * registry on any host. Lifecycle scripts stay off. Each `.node` file is identified by its header, not by its name.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const at = process.argv.indexOf('--work')
const work = mkdtempSync(path.join(at === -1 ? tmpdir() : /** @type {string} */ (process.argv[at + 1]), 'matrix-'))
const here = fileURLToPath(new URL('..', import.meta.url))
const npmCli =
	process.env['npm_execpath'] ??
	path.join(
		path.dirname(process.execPath),
		process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js',
	)
const npm = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
	spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' })

/** @param {string} dir @returns {string[]} */
const walk = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : [],
	)

/** Machine that a native module is built for. @param {string} file */
const machine = (file) => {
	const fd = openSync(file, 'r')
	const head = Buffer.alloc(4096)
	readSync(fd, head, 0, 4096, 0)
	closeSync(fd)
	if (head.toString('latin1', 0, 2) === 'MZ') {
		const pe = head.readUInt32LE(0x3c)
		return { 34404: 'win32-x64', 43620: 'win32-arm64', 332: 'win32-ia32' }[head.readUInt16LE(pe + 4)] ?? 'win32-other'
	}
	return head.readUInt32BE(0) === 0x7f454c46 ? 'linux' : 'other'
}

const pack = JSON.parse(
	execFileSync(process.execPath, [npmCli, 'pack', '--json', '--pack-destination', work], {
		cwd: here,
		encoding: 'utf8',
	}),
)
const candidate = path.join(work, (Array.isArray(pack) ? pack : Object.values(pack))[0].filename)

const specs = [
	['@tevm/runtime-rs@latest', '@tevm/runtime-rs'],
	['@tevm/runtime-rs@next', '@tevm/runtime-rs'],
	['@tevm/runtime-rs@rc', '@tevm/runtime-rs'],
	['@tevm/runtime-rs-win32-arm64-msvc@latest', '@tevm/runtime-rs-win32-arm64-msvc'],
	['@tevm/runtime-rs-win32-arm64-msvc@rc', '@tevm/runtime-rs-win32-arm64-msvc'],
	['@tevm/runtime-rs-win32-x64-msvc@latest', '@tevm/runtime-rs-win32-x64-msvc'],
	[candidate, 'port-4376-any-arch-solidity'],
]
const rows = []
for (const [spec = '', name = ''] of specs) {
	for (const cpu of ['arm64', 'x64']) {
		const dir = mkdtempSync(path.join(work, `${cpu}-`))
		// npm applies --os and --cpu to optional dependencies, which is also how a platform package is meant to arrive.
		const platformPackage = /-win32-/.test(spec)
		writeFileSync(
			path.join(dir, 'package.json'),
			JSON.stringify({
				private: true,
				...(platformPackage ? { optionalDependencies: { [name]: spec.slice(name.length + 1) } } : {}),
			}),
		)
		const result = npm(
			[
				'install',
				'--os=win32',
				`--cpu=${cpu}`,
				'--ignore-scripts',
				'--no-audit',
				'--no-fund',
				'--no-package-lock',
				...(platformPackage ? [] : [spec]),
			],
			dir,
		)
		/** @type {Record<string, unknown>} */
		const row = {
			spec: path.basename(spec) === spec || spec.startsWith('@') ? spec : path.basename(spec),
			cpu,
			npm: result.status === 0 ? 'ok' : (result.stderr.match(/npm error code (\w+)/)?.[1] ?? 'failed'),
		}
		const root = path.join(dir, 'node_modules')
		if (result.status === 0 && !existsSync(path.join(root, name))) row['usable on win32'] = 'no: npm skipped it'
		else if (result.status === 0) {
			const native = walk(root)
				.filter((f) => f.endsWith('.node'))
				.map(machine)
			row['version'] = JSON.parse(readFileSync(path.join(root, name, 'package.json'), 'utf8')).version
			row['files in it'] = walk(path.join(root, name)).length
			row['native modules'] = native.join(' ') || 'none'
			row['usable on win32'] =
				name === 'port-4376-any-arch-solidity'
					? 'needs no native module'
					: native.includes(`win32-${cpu}`)
						? 'yes'
						: 'no: nothing to load'
		}
		rows.push(row)
	}
}
console.table(rows)

// The candidate as packed must also run, not only install.
const run = mkdtempSync(path.join(work, 'run-'))
writeFileSync(path.join(run, 'package.json'), '{"private":true,"type":"module"}')
npm(
	[
		'install',
		'--os=win32',
		'--cpu=arm64',
		'--ignore-scripts',
		'--no-audit',
		'--no-fund',
		'--no-package-lock',
		candidate,
	],
	run,
)
mkdirSync(path.join(run, 'src'))
writeFileSync(path.join(run, 'src', 'A.sol'), 'pragma solidity ^0.8.20;\ncontract A { uint256 public x; }\n')
writeFileSync(
	path.join(run, 'main.mjs'),
	"import { createEngine } from 'port-4376-any-arch-solidity'\nconst r = createEngine({ fallback: async () => { throw new Error('fell back') } }).tryLoad(process.cwd() + '/src/A.sol')\nconsole.log(r.code.includes('function x() view returns (uint256)') ? 'the tree installed for win32-arm64 runs here unchanged' : 'FAILED')\n",
)
console.log(execFileSync(process.execPath, ['main.mjs'], { cwd: run, encoding: 'utf8' }).trim())
