import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { packagesDirectory } from '../src/deps.mjs'

const hoisted = createRequire(`${packagesDirectory}../node_modules/.pnpm/node_modules/`)
/** @type {typeof import('esbuild')} */
export const esbuild = hoisted('esbuild')

/** The maintained plugin, used as the oracle. It must be built first (see README.md). */
export const loadMaintained = async () => (await import(`${packagesDirectory}esbuild/dist/index.js`)).esbuildPluginTevm

const linked = {
	'@tevm/contract': `${packagesDirectory}unplugin/node_modules/@tevm/contract`,
	'@openzeppelin/contracts': `${packagesDirectory}compiler/node_modules/@openzeppelin/contracts`,
}

export const sol = (/** @type {string} */ body) =>
	`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${body}\n`

export const write = (/** @type {string} */ root, /** @type {Record<string, string>} */ files) => {
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true })
		writeFileSync(join(root, name), content)
	}
}

export const createProject = (/** @type {Record<string, string>} */ files) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'port-4169-')))
	write(root, {
		'package.json': '{"type":"module"}',
		'tsconfig.json': '{"compilerOptions":{"plugins":[{"name":"@tevm/ts-plugin"}]}}',
		...files,
	})
	for (const [name, target] of Object.entries(linked)) {
		mkdirSync(dirname(join(root, 'node_modules', name)), { recursive: true })
		symlinkSync(realpathSync(target), join(root, 'node_modules', name))
	}
	return root
}

/** Imports every listed `.sol` file so nothing is tree shaken. */
export const entrySource = (/** @type {string[]} */ paths) =>
	`${paths.map((path, i) => `import * as m${i} from '${path}'`).join('\n')}\nconsole.log(${paths.map((_, i) => `m${i}`)})\n`

export const esbuildOptions = (/** @type {string} */ root) =>
	/** @type {const} */ ({
		absWorkingDir: root,
		entryPoints: ['src/app.js'],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'node',
		external: ['@tevm/contract'],
		logLevel: 'silent',
	})
