import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'))
const bin = resolve(__dirname, '../..', manifest.bin['tevm-gen'])
const run = (cwd: string, ...args: string[]) =>
	execFileSync(process.execPath, [bin, ...args], {
		cwd,
		encoding: 'utf8',
		timeout: 60000,
		stdio: 'pipe',
	})

it('describes the runtime .sol.ts output for both help flags', () => {
	const help = run(__dirname, '--help')
	expect(help).toContain('.sol.ts')
	expect(help).toContain('@tevm/contract')
	expect(run(__dirname, '-h')).toBe(help)
}, 130000)

it('compiles the selected contracts with the packaged binary in a different working directory', () => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-gen-'))
	try {
		mkdirSync(join(root, 'src'))
		writeFileSync(join(root, 'tevm.config.json'), '{}')
		for (const name of ['Box', 'Skip', 'Asset']) {
			writeFileSync(
				join(root, 'src', `${name}.sol`),
				`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract ${name} {function value() public pure returns(uint256){return 42;}}`,
			)
		}
		run(__dirname, root, 'src/Box.sol,src/Asset.sol')
		for (const name of ['Box', 'Asset']) {
			const content = readFileSync(join(root, 'src', `${name}.sol.ts`), 'utf8')
			expect(content).toContain('@tevm/contract')
			expect(content).toContain(name)
			expect(content).toContain('value')
		}
		expect(existsSync(join(root, 'src/Skip.sol.ts'))).toBe(false)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}, 70000)

it.each(['esm', 'cjs'])(
	'loads solc through the %s plugin entry point',
	(mode) => {
		const output = execFileSync(process.execPath, [resolve(__dirname, 'fixtures/plugin-consumer.mjs'), mode], {
			encoding: 'utf8',
			timeout: 60000,
			stdio: 'pipe',
		})
		expect(output).toContain('function value()')
	},
	70000,
)

it.each(['src/{Box,Asset}.sol', '<root>/src/*.sol'])(
	'writes bindings beside each source for the glob %s',
	(pattern) => {
		const root = mkdtempSync(join(tmpdir(), 'tevm-gen-glob-'))
		try {
			mkdirSync(join(root, 'src'))
			writeFileSync(join(root, 'tevm.config.json'), '{}')
			for (const name of ['Box', 'Asset']) {
				writeFileSync(
					join(root, 'src', `${name}.sol`),
					`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract ${name} {function value() public pure returns(uint256){return 42;}}`,
				)
			}
			run(root, '.', pattern.replace('<root>', root.replaceAll('\\', '/')))
			for (const name of ['Box', 'Asset']) {
				expect(readFileSync(join(root, 'src', `${name}.sol.ts`), 'utf8')).toContain(name)
			}
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	},
	70000,
)
