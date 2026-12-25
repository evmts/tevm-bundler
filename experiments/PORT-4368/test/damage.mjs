/**
 * Damaged input must never stop the mapper: a crash would take every contract's types with it.
 *
 *   node test/damage.mjs --modules <node_modules> [--cases 20000] [--seed 1]
 *
 * Sends real contracts with random cuts, deletions, duplications and stray tokens through one
 * process, as TypeScript would, and checks that each gets an answer whose mappings are in range.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { modulesPath, option, solmapPath, stats } from '../bench/lib.mjs'

const cases = Number(option('--cases') ?? 20_000)
let state = Number(option('--seed') ?? 1)
/** mulberry32: a seeded generator, so that a failure can be repeated. */
const random = (limit) => {
	state = (state + 0x6d2b79f5) | 0
	let t = Math.imul(state ^ (state >>> 15), 1 | state)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) % limit
}

const contracts = join(modulesPath(), '@openzeppelin/contracts')
const files = readdirSync(contracts, { recursive: true })
	.filter((name) => name.endsWith('.sol'))
	.map((name) => join(contracts, name))
const stray = [
	'{',
	'}',
	'(',
	')',
	';',
	'"',
	"'",
	'/*',
	'*/',
	'//',
	'[',
	'function',
	'contract',
	'is',
	'struct',
	'=',
	',',
	'\\',
	'é',
	'😀',
	'\0',
	'unicode"',
	'mapping(',
	'0x',
]

const damage = (text) => {
	for (let edits = 1 + random(4); edits > 0; edits--) {
		const at = random(text.length + 1)
		const span = random(80)
		switch (random(5)) {
			case 0:
				text = text.slice(0, at)
				break
			case 1:
				text = text.slice(0, at) + text.slice(at + span)
				break
			case 2:
				text = text.slice(0, at) + text.slice(at, at + span) + text.slice(at)
				break
			default:
				text = text.slice(0, at) + stray[random(stray.length)] + text.slice(at)
		}
	}
	return text.toWellFormed()
}

const mapper = spawn(solmapPath(), { stdio: ['pipe', 'pipe', 'inherit'] })
let settle
let exited = false
mapper.on('exit', (code, signal) => {
	exited = true
	settle?.fail(new Error(`the mapper stopped: ${signal ?? code}`))
})
let buffer = Buffer.alloc(0)
mapper.stdout.on('data', (chunk) => {
	buffer = Buffer.concat([buffer, chunk])
	const end = buffer.indexOf('\r\n\r\n')
	if (end < 0) return
	const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end))[1])
	if (buffer.length < end + 4 + length) return
	const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString())
	buffer = buffer.subarray(end + 4 + length)
	settle.done(message.result)
})
let id = 0
const request = (method, params) => {
	const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: `t${++id}`, method, params }))
	return new Promise((done, fail) => {
		settle = { done, fail }
		if (exited) return fail(new Error('the mapper is not running'))
		mapper.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
		mapper.stdin.write(body)
	})
}

const { positionEncoding } = await request('initialize', { positionEncodings: ['utf-8', 'utf-16'] })
const size = (text) => (positionEncoding === 'utf-8' ? Buffer.byteLength(text) : text.length)
const projectHandle = 'project'
await request('openProject', {
	configFileName: join(contracts, 'tsconfig.json'),
	projectHandle,
	options: {},
	compilerOptions: {},
})
const times = []
let mapped = 0
for (let i = 0; i < cases; i++) {
	const fileName = files[random(files.length)]
	const content = damage(readFileSync(fileName, 'utf8'))
	const started = performance.now()
	const { text, mappings } = await request('transform', { fileName, content, projectHandle }).catch((error) => {
		throw new Error(`case ${i}, ${fileName}: ${error.message}\n${JSON.stringify(content)}`)
	})
	times.push(performance.now() - started)
	const [virtual, original] = [size(text), size(content)]
	for (const [virtualStart, virtualLength, start, length] of mappings) {
		assert.ok(virtualStart + virtualLength <= virtual && start + length <= original, `case ${i}: mapping out of range`)
		mapped++
	}
}
const { median, p95, max } = stats(times)
console.log(
	`${cases} damaged contracts answered, ${mapped} mappings in range; ${median.toFixed(2)} ms median, ${p95.toFixed(2)} ms p95, ${max.toFixed(1)} ms max`,
)
mapper.stdin.end()
