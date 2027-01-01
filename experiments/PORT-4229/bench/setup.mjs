import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { repoRoot } from '../src/deps.mjs'

export const fixture = path.join(repoRoot, 'experiments/PORT-4229/fixtures/shop')

const contractPackage = () => {
	const store = path.join(repoRoot, 'node_modules/.pnpm')
	const entry = readdirSync(store).find((name) => name.startsWith('@tevm+contract@'))
	return realpathSync(path.join(store, entry, 'node_modules/@tevm/contract'))
}

/** Copies the fixture to a new temporary project and links the packages a real project would install. */
export const createProject = ({ prepare } = {}) => {
	const base = process.env.PORT_4229_TMP ?? os.tmpdir()
	mkdirSync(base, { recursive: true })
	const root = realpathSync(mkdtempSync(path.join(base, 'port-4229-')))
	cpSync(fixture, root, { recursive: true })
	mkdirSync(path.join(root, 'node_modules/@tevm'), { recursive: true })
	symlinkSync(contractPackage(), path.join(root, 'node_modules/@tevm/contract'))
	symlinkSync(path.join(repoRoot, 'packages/ts-plugin'), path.join(root, 'node_modules/@tevm/ts-plugin'))
	prepare?.(root)
	return root
}

/** `@tevm/lsp` reads `tevm.config.json` from the directory of each `.sol` file and exits when there is none. */
export const addConfigNextToSources = (root) => {
	for (const dir of ['contracts', 'contracts/lib']) writeFileSync(path.join(root, dir, 'tevm.config.json'), '{}\n')
}

/**
 * Adds a dependency-heavy contract: `count` chained modules imported by the Ledger, as a large protocol would have.
 * Every module is distinct, and all of them are reachable from the file that is being edited.
 */
export const addScale = (root, count) => {
	const dir = path.join(root, 'contracts/modules')
	mkdirSync(dir, { recursive: true })
	for (let i = 0; i < count; i++) {
		const functions = Array.from({ length: 12 }, (_, j) => {
			const call = i ? `Module${i - 1}.step${j}(x + ${i}, y)` : 'x + y'
			return `
    function step${j}(uint256 x, uint256 y) internal pure returns (uint256 z) {
        uint256 acc = x ^ ${i * 31 + j};
        for (uint256 k = 0; k < 4; k++) {
            acc = (acc * 31 + y) % 1_000_003;
            if (acc > ${1000 + j}) revert Overflow${i}(acc, k);
        }
        z = acc + ${call};
    }`
		})
		const header = i ? `import {Module${i - 1}} from "./Module${i - 1}.sol";\n` : ''
		writeFileSync(
			path.join(dir, `Module${i}.sol`),
			`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n\n${header}\nlibrary Module${i} {\n    error Overflow${i}(uint256 value, uint256 round);\n${functions.join('\n')}\n}\n`,
		)
	}
	return `import {Module${count - 1}} from "./modules/Module${count - 1}.sol";\n`
}

export const requireFrom = (file) => createRequire(file)
export const exists = existsSync
