/**
 * Lets plain Node.js (22.15 or later) import Solidity without a bundler or a compiler:
 *
 *   node --import ./js/register.mjs script.mjs
 *
 * where script.mjs says `import { ERC20 } from '@openzeppelin/contracts/token/ERC20/ERC20.sol'`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createImporter, resolveSpecifier } from './index.mjs'

const config = existsSync('tevm.config.json') ? JSON.parse(readFileSync('tevm.config.json', 'utf8')) : {}
const { remappings = {}, libs = [] } = config

/** Overload order needs keccak256, which every viem or tevm project already has installed. */
const findSelector = () => {
	const require = createRequire(path.resolve('index.js'))
	for (const name of ['@noble/hashes/sha3.js', '@noble/hashes/sha3'])
		try {
			const { keccak_256 } = require(name)
			return (signature) => new DataView(keccak_256(new TextEncoder().encode(signature)).buffer).getUint32(0)
		} catch {}
}
const importer = createImporter({ remappings, libs, selector: findSelector() })

registerHooks({
	resolve(specifier, context, next) {
		// Generated modules import @tevm/contract. Resolve it from the project, because the .sol file may belong to a package.
		if (context.parentURL?.endsWith('.sol'))
			return next(specifier, { ...context, parentURL: pathToFileURL(path.resolve('index.js')).href })
		if (!specifier.endsWith('.sol') || !context.parentURL?.startsWith('file:')) return next(specifier, context)
		const file = specifier.startsWith('file:')
			? fileURLToPath(specifier)
			: resolveSpecifier(fileURLToPath(context.parentURL), specifier, remappings, libs)
		return { url: pathToFileURL(file).href, format: 'module', shortCircuit: true }
	},
	load(url, context, next) {
		if (!url.startsWith('file:') || !url.endsWith('.sol')) return next(url, context)
		return { source: importer.generate(fileURLToPath(url), 'mjs').code, format: 'module', shortCircuit: true }
	},
})
