import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/** Minimal LSP-over-stdio client that drives every server in the comparison identically. */
export class LspClient {
	#next = 1
	#pending = new Map()
	#buffer = Buffer.alloc(0)
	#versions = new Map()
	#listeners = new Set()
	diagnostics = new Map()
	stderr = ''
	exited = false

	constructor(command, args, cwd) {
		this.child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
		this.child.stdout.on('data', (chunk) => this.#read(chunk))
		this.child.stderr.on('data', (chunk) => {
			this.stderr += chunk
		})
		this.child.on('exit', () => {
			this.exited = true
			for (const { reject } of this.#pending.values()) reject(new Error('server exited'))
			this.#pending.clear()
		})
		this.child.stdin.on('error', () => {})
	}

	#read(chunk) {
		this.#buffer = Buffer.concat([this.#buffer, chunk])
		for (;;) {
			const headerEnd = this.#buffer.indexOf('\r\n\r\n')
			if (headerEnd < 0) return
			const match = /Content-Length: (\d+)/i.exec(this.#buffer.toString('ascii', 0, headerEnd))
			if (!match) {
				this.#buffer = this.#buffer.subarray(headerEnd + 4)
				continue
			}
			const end = headerEnd + 4 + Number(match[1])
			if (this.#buffer.length < end) return
			const message = JSON.parse(this.#buffer.toString('utf8', headerEnd + 4, end))
			this.#buffer = this.#buffer.subarray(end)
			this.#dispatch(message)
		}
	}

	#dispatch(message) {
		if (message.method && message.id !== undefined) {
			const result = message.method === 'workspace/configuration' ? message.params.items.map(() => null) : null
			this.#send({ jsonrpc: '2.0', id: message.id, result })
			return
		}
		if (message.method === 'textDocument/publishDiagnostics') {
			this.diagnostics.set(message.params.uri, message.params)
			for (const listener of this.#listeners) listener(message.params)
			return
		}
		const pending = this.#pending.get(message.id)
		if (!pending) return
		this.#pending.delete(message.id)
		if (message.error) pending.reject(new Error(message.error.message))
		else pending.resolve(message.result)
	}

	#send(message) {
		if (this.exited) return
		const body = JSON.stringify(message)
		this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
	}

	request(method, params, timeoutMs = 60_000) {
		if (this.exited) return Promise.reject(new Error('server exited'))
		const id = this.#next++
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id)
				reject(new Error(`timeout: ${method}`))
			}, timeoutMs)
			const settle = (fn) => (value) => {
				clearTimeout(timer)
				fn(value)
			}
			this.#pending.set(id, { resolve: settle(resolve), reject: settle(reject) })
			this.#send({ jsonrpc: '2.0', id, method, params })
		})
	}

	notify(method, params) {
		this.#send({ jsonrpc: '2.0', method, params })
	}

	async initialize(root) {
		const result = await this.request('initialize', {
			processId: process.pid,
			rootUri: pathToFileURL(root).href,
			workspaceFolders: [{ uri: pathToFileURL(root).href, name: 'workspace' }],
			capabilities: {
				textDocument: {
					publishDiagnostics: { versionSupport: true },
					definition: {},
					references: {},
					rename: { prepareSupport: true },
				},
				workspace: { configuration: true, workspaceEdit: { documentChanges: true } },
			},
			initializationOptions: {},
		})
		this.notify('initialized', {})
		return result
	}

	open(file, languageId, text) {
		const uri = pathToFileURL(file).href
		this.#versions.set(uri, 1)
		this.notify('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } })
	}

	change(file, text) {
		const uri = pathToFileURL(file).href
		const version = (this.#versions.get(uri) ?? 1) + 1
		this.#versions.set(uri, version)
		this.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] })
		return version
	}

	/** Resolves with the first publishDiagnostics for `file` that satisfies `accept`, or undefined on timeout. */
	waitForDiagnostics(file, accept, timeoutMs) {
		const uri = pathToFileURL(file).href
		return new Promise((resolve) => {
			const finish = (value) => {
				clearTimeout(timer)
				this.#listeners.delete(listener)
				resolve(value)
			}
			const listener = (params) => {
				if (params.uri === uri && accept(params)) finish(params)
			}
			const timer = setTimeout(() => finish(undefined), timeoutMs)
			this.#listeners.add(listener)
		})
	}

	stop() {
		this.child.stdin.end()
		this.child.kill()
	}
}

/** Zero-based LSP position of the `occurrence`-th match of `needle` plus `delta` characters. */
export const positionOf = (text, needle, occurrence = 0, delta = 0) => {
	let index = -1
	for (let i = 0; i <= occurrence; i++) {
		index = text.indexOf(needle, index + 1)
		if (index < 0) throw new Error(`needle not found: ${needle}`)
	}
	const before = text.slice(0, index + delta)
	const line = before.split('\n').length - 1
	return { line, character: before.length - (before.lastIndexOf('\n') + 1) }
}
