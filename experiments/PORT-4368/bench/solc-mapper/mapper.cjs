/**
 * The strongest version of today's stack: the repository's own import resolution, solc,
 * code generation and disk cache behind the TypeScript 7 content mapper protocol.
 *
 * It improves on `@tevm/ts-plugin` in three ways: it works with TypeScript 7 at all, it sees
 * unsaved buffers, and it keeps the last good types when a compile fails. solc is loaded on the
 * first cache miss, so a warm start does not pay for it.
 */
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { bundler, createCache } = require('.solmap-baseline/pipeline.cjs')

// The pipeline logs compile errors to stdout, which carries the protocol here.
console.log = console.error

const solc = {
	version: () => require('solc/package.json').version,
	compile: (...args) => require('solc').compile(...args),
}
const silent = { info() {}, log() {}, warn() {}, error() {} }
const config = { remappings: {}, libs: [], jsonAsConst: [], foundryProject: false, cacheDir: '.tevm' }
const digest = (text) => createHash('sha1').update(text).digest()

const sources = (directory) =>
	fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(directory, entry.name)
		if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sources(file)
		return entry.name.endsWith('.sol') ? [file] : []
	})

const projects = new Map()
const lastGood = new Map()

const transform = ({ fileName, content, projectHandle }) => {
	const base = projects.get(projectHandle)
	// The cache validates by modification time, so an unsaved buffer gets one from its content,
	// exactly as the repository's language server does.
	const mtimeMs = digest(content).readUIntBE(0, 6)
	const live = (file) => path.resolve(file) === fileName
	const files = {
		existsSync: (file) => live(file) || fs.existsSync(file),
		readFileSync: (file, encoding) => (live(file) ? content : fs.readFileSync(file, encoding)),
		statSync: (file) => (live(file) ? { mtimeMs } : fs.statSync(file)),
		writeFileSync: fs.writeFileSync,
		renameSync: fs.renameSync,
		mkdirSync: fs.mkdirSync,
	}
	const diagnostics = []
	let code = lastGood.get(fileName)
	try {
		const cache = createCache(config.cacheDir, files, base)
		const plugin = bundler(config, silent, files, solc, cache, '@tevm/contract')
		code = plugin.resolveDtsSync(fileName, base, false, fileName.endsWith('.s.sol')).code
		lastGood.set(fileName, code)
	} catch (error) {
		diagnostics.push({ messageText: String(error.message ?? error), start: 0, length: 0, code: 1 })
	}
	// The generator writes a .d.ts body; inside a .ts module the same constants need `declare`.
	const text = code?.replaceAll('export const ', 'export declare const ') ?? 'export {}\n'
	const mappings = []
	for (const match of text.matchAll(/export declare const (\w+): Contract</g)) {
		const declared = new RegExp(`\\b(?:contract|interface|library)\\s+(${match[1]})\\b`).exec(content)
		if (!declared) continue
		const start = declared.index + declared[0].length - match[1].length
		mappings.push([match.index + 'export declare const '.length, match[1].length, start, match[1].length, 0])
	}
	return { text, extension: '.ts', mappings, diagnostics }
}

const handlers = {
	initialize: () => ({ positionEncoding: 'utf-16', diagnosticSource: 'solc' }),
	openProject: ({ projectHandle, configFileName }) => {
		const base = path.dirname(configFileName)
		projects.set(projectHandle, base)
		const watchedFiles = sources(base)
		const configIdentity = digest(watchedFiles.map((file) => fs.readFileSync(file)).join('\0')).toString('hex')
		return { configIdentity, watchedFiles }
	},
	transform,
	closeProject: () => null,
}

let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
	buffer = Buffer.concat([buffer, chunk])
	for (;;) {
		const end = buffer.indexOf('\r\n\r\n')
		if (end < 0) return
		const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1])
		if (buffer.length < end + 4 + length) return
		const { id, method, params } = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString())
		buffer = buffer.subarray(end + 4 + length)
		if (id === undefined) continue
		const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: handlers[method](params) }))
		process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`)
		process.stdout.write(body)
	}
})
process.stdin.on('end', () => process.exit(0))
