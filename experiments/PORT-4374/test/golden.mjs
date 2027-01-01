/** Rewrites test/golden from the original packages: node test/golden.mjs --tevm <built checkout> --solc <native solc> */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { nativeSolc } from '../improved/native-solc.mjs'
import { FORMATS, loadOriginal } from './original.mjs'

const { values } = parseArgs({ options: { tevm: { type: 'string' }, solc: { type: 'string' } } })
const at = (name) => fileURLToPath(new URL(name, import.meta.url))
const { code, error } = (await loadOriginal(values.tevm, nativeSolc(values.solc)))(at('fixtures/Market.sol'))
if (error) throw new Error(error)
for (const format of ['mjs', 'dts']) writeFileSync(at(`golden/Market.${format}.txt`), code[FORMATS.indexOf(format)])
const digests = Object.fromEntries(
	FORMATS.map((format, i) => [format, createHash('sha256').update(code[i]).digest('hex')]),
)
writeFileSync(at('golden/sha256.json'), `${JSON.stringify(digests, null, '\t')}\n`)
