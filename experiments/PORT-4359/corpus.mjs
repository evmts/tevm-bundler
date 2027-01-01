// Solidity projects for the tests and benchmarks.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PACKAGES = [
	'@openzeppelin/contracts',
	'@openzeppelin/contracts-upgradeable',
	'@uniswap/v3-core',
	'@uniswap/v3-periphery',
	'@uniswap/v4-core',
	'solady',
	'solmate',
	'forge-std',
]

/** Every `.sol` file below a `node_modules` directory, in a stable order. */
export const solidityFiles = (modules) =>
	PACKAGES.flatMap((name) => {
		try {
			return readdirSync(join(modules, name), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile() && entry.name.endsWith('.sol'))
				.map((entry) => join(entry.parentPath, entry.name))
				.sort()
		} catch {
			return []
		}
	})

/** Foundry-style remappings for the packages above. */
export const remappings = (modules) => PACKAGES.map((name) => [`${name}/`, join(modules, name)])

/** An entry source that imports every contract of one package except its tests. */
export const entryFor = (modules, name) => {
	const root = `${join(modules, name)}/`
	const paths = solidityFiles(modules).flatMap((file) => (file.startsWith(root) ? [file.slice(root.length)] : []))
	const lines = paths.filter((path) => !/(?:^|\/)tests?\//.test(path)).map((path) => `import "${name}/${path}";\n`)
	return { file: join(modules, '../src/All.sol'), code: `pragma solidity ^0.8.0;\n${lines.join('')}` }
}

/** Writes `count` modules, each importing up to three later ones, with `body` bytes of code. */
export const syntheticProject = (root, count, body) => {
	mkdirSync(root, { recursive: true })
	const line = '        total += amount * 3 / 7; // keep "quotes" and { braces } out of the scan\n'
	const filler = line.repeat(Math.ceil(body / line.length))
	const source = (i) => {
		const imports = [2 * i + 1, 2 * i + 2, i + 7].filter((n) => n < count)
		return [
			'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n',
			...imports.map((n) => `import {C${n} as D${n}} from "./C${n}.sol";\n`),
			`contract C${i} {\n    uint256 total;\n    function f(uint256 amount) public {\n${filler}    }\n}\n`,
		].join('')
	}
	for (let i = 0; i < count; i++) writeFileSync(join(root, `C${i}.sol`), source(i))
	const file = join(root, 'C0.sol')
	return { file, code: readFileSync(file, 'utf8') }
}
