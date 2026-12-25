/**
 * The same edit as `editor.mjs`, over LSP, in the native TypeScript 7 language server. This is the
 * strongest form of "keep today's declarations and make the checker faster".
 *
 *   TSC=/path/to/typescript-7/native/tsc BASELINE_NODE=... node bench/editor-native.mjs [edits]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadCorpus, root } from '../support/fixtures.mjs'
import { consumer } from '../support/project.mjs'
import { loadVariants, summary } from '../support/variants.mjs'

const EDITS = Number(process.argv[2] ?? 30)
const compiler = process.env['TSC']
if (!compiler) throw new Error('Set TSC to the native TypeScript 7 executable. See README.md.')
const corpus = loadCorpus()

/** A JSON-RPC client for one server. */
const connect = () => {
	const child = spawn(compiler, ['--lsp', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] })
	const waiting = new Map()
	let buffer = Buffer.alloc(0)
	let id = 0
	const send = (message) => {
		const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
		child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`)
		child.stdin.write(body)
	}
	child.stdout.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk])
		for (;;) {
			const end = buffer.indexOf('\r\n\r\n')
			if (end < 0) return
			const length = Number(/Content-Length: (\d+)/i.exec(buffer.toString('latin1', 0, end))[1])
			if (buffer.length < end + 4 + length) return
			const message = JSON.parse(buffer.toString('utf8', end + 4, end + 4 + length))
			buffer = buffer.subarray(end + 4 + length)
			// Requests from the server (configuration, capability registration) only need an answer.
			if (message.method && message.id !== undefined)
				send({ id: message.id, result: message.method === 'workspace/configuration' ? [] : null })
			else if (waiting.has(message.id)) waiting.get(message.id)(message)
		}
	})
	return {
		child,
		notify: (method, params) => send({ method, params }),
		request: (method, params) =>
			new Promise((resolve, reject) => {
				const key = ++id
				waiting.set(key, ({ result, error }) => {
					waiting.delete(key)
					error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result)
				})
				send({ id: key, method, params })
			}),
	}
}

const open = async (directory, names, generate) => {
	mkdirSync(directory)
	for (const name of names) writeFileSync(path.join(directory, `${name}.sol.d.ts`), generate(name, corpus[name]))
	const compilerOptions = {
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		target: 'es2022',
		module: 'esnext',
		moduleResolution: 'bundler',
		types: [],
	}
	writeFileSync(path.join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions, files: ['use.ts'] }))
	const file = path.join(directory, 'use.ts')
	let text = consumer(corpus, names, 5)
	writeFileSync(file, text)
	const uri = pathToFileURL(file).href
	const server = connect()
	const rootUri = pathToFileURL(directory).href
	const capabilities = { textDocument: { diagnostic: {}, synchronization: {} } }
	await server.request('initialize', {
		processId: process.pid,
		rootUri,
		workspaceFolders: [{ uri: rootUri, name: 'bench' }],
		capabilities,
	})
	server.notify('initialized', {})
	let version = 1
	server.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'typescript', version, text } })
	const diagnose = async (suffix, expected) => {
		text += suffix
		version++
		const start = performance.now()
		server.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] })
		const { items } = await server.request('textDocument/diagnostic', { textDocument: { uri } })
		const wall = performance.now() - start
		if (items.length !== expected)
			throw new Error(`Expected ${expected} diagnostics: ${JSON.stringify(items.slice(0, 2))}`)
		return wall
	}
	return { server, diagnose }
}

mkdirSync(path.join(root, 'output'), { recursive: true })
const workspace = mkdtempSync(path.join(root, 'output', 'editor-native-'))
const version = JSON.parse(readFileSync(path.join(path.dirname(compiler), '../package.json'), 'utf8')).version
for (const names of [['ERC20'], ['Pool'], ['ERC20', 'Governor', 'Pool', 'Safe', 'SwapRouter']]) {
	const editors = []
	for (const [label, generate] of Object.entries(loadVariants())) {
		editors.push({
			label,
			edit: [],
			...(await open(path.join(workspace, `${label}-${names.length}-${names[0]}`), names, generate)),
		})
	}
	for (const { diagnose } of editors) for (let i = 0; i < 3; i++) await diagnose(`export const warm${i} = ${i}\n`, 0)
	for (let i = 0; i < EDITS; i++) {
		for (let j = 0; j < editors.length; j++) {
			const { diagnose, edit } = editors[(i + j) % editors.length]
			edit.push(await diagnose(`export const edit${i} = ${i}\n`, 0))
		}
	}
	// A server that skipped the check would look fast, so each one must still report a mistake.
	for (const { diagnose } of editors) await diagnose("export const mistake: number = 'text'\n", 1)
	for (const { server } of editors) server.child.kill()
	console.log(
		`\nTypeScript ${version} (native), ${names.join(' + ')}: ms per edit, ${EDITS} interleaved edits, load ${loadavg()[0].toFixed(1)}`,
	)
	console.table(
		Object.fromEntries(
			editors.map(({ label, edit }) => {
				const { median, p25, p75, p90 } = summary(edit)
				return [label, { diagnostics: median, p25, p75, p90 }]
			}),
		),
	)
}
