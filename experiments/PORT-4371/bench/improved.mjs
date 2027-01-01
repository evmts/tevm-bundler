// node improved.mjs <solc-output.json> <out-dir> <types>
// Best case for the current stack: still a Node addon, but it reads and writes the files itself.
import { createRequire } from 'node:module'
import path from 'node:path'

const [input, out, types] = process.argv.slice(2)
const { generateProject } = createRequire(import.meta.url)(path.resolve(process.env.TEVM_MODGEN_ADDON))
const { failures } = generateProject(input, out, types.split(','), true, '@tevm/contract')
if (failures.length > 0) throw new Error(failures.join('\n'))
