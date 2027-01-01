// Calls the pipeline functions quoted in the engineering video and prints what they return.
// node trace.mjs BUILT_CHECKOUT DEMO_PROJECT
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [repo, demo] = process.argv.slice(2).map((p) => path.resolve(p))
process.chdir(demo)
const load = (file) => import(pathToFileURL(path.join(repo, 'packages', file)).href)
const { moduleFactory } = await load('resolutions/src/moduleFactory.js')
const { resolveImportPath } = await load('resolutions/src/utils/resolveImportPath.js')
const { compileContract } = await load('compiler/src/compiler/compileContracts.js')
const requireFrom = (name) => createRequire(path.join(repo, 'packages', name, 'package.json'))
const { either, runPromise } = await import(requireFrom('resolutions').resolve('effect/Effect'))
const solc = requireFrom('base-bundler')('solc')

const relative = (file) => path.relative(demo, file)
const fao = {
	readFile: (file, encoding) => fs.promises.readFile(file, encoding),
	readFileSync: fs.readFileSync,
	existsSync: fs.existsSync,
	exists: async (file) => fs.existsSync(file),
}
const config = { remappings: { '@utils/': `${demo}/vendor/utils/` }, libs: [] }
const entry = path.join(demo, 'contracts/Counter.s.sol')

const source = fs.readFileSync(entry, 'utf8')
const modules = await runPromise(moduleFactory(entry, source, config.remappings, config.libs, fao, false))
for (const [id, module] of modules) console.log('visited', relative(id), 'imports', module.importedIds.map(relative))

const resolve = (specifier) => runPromise(either(resolveImportPath(entry, specifier, config.remappings, [], false)))
console.log('@utils/Math.sol ->', relative((await resolve('@utils/Math.sol')).right))
console.log('@utils/../../secret.sol ->', (await resolve('@utils/../../secret.sol')).left.name)

const { solcInput, artifacts } = await compileContract(entry, demo, config, false, true, fao, console, solc)
console.log('solc sources', Object.keys(solcInput.sources).map(relative))
console.log('solc selection', solcInput.settings.outputSelection['*']['*'])
console.log('bytecode starts', artifacts.Counter.evm.bytecode.object.slice(0, 10))
