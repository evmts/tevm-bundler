import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, loadavg, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const root = dirname(dirname(fileURLToPath(import.meta.url)))

export const option = (name, args = process.argv) => {
	const index = args.indexOf(name)
	return index === -1 ? undefined : args[index + 1]
}

/** `node_modules` with TypeScript 7, solc, `@tevm/contract` and the baseline bundles. */
export const modulesPath = () => realpathSync(resolve(option('--modules') ?? 'node_modules'))

/** The native mapper: `SOLMAP_BIN`, or the release build of this crate. */
export const solmapPath = () => {
	const target = process.env.CARGO_TARGET_DIR ?? join(root, 'target')
	const path = process.env.SOLMAP_BIN ?? join(target, 'release', 'solmap')
	if (!existsSync(path)) throw new Error(`${path} does not exist. Run "cargo build --release" first.`)
	return path
}

/** The WebAssembly build, which is optional. */
export const wasmPath = () =>
	join(process.env.CARGO_TARGET_DIR ?? join(root, 'target'), 'wasm32-wasip1/release/solmap.wasm')

/** The native TypeScript 7 compiler, without its Node launcher. */
export const tsc7Path = (modules) => {
	const require = createRequire(join(modules, 'x.js'))
	for (const name of ['typescript', 'ts7']) {
		const manifest = join(modules, name, 'package.json')
		if (!existsSync(manifest) || !require(manifest).version.startsWith('7.')) continue
		const platform = `@typescript/typescript-${process.platform}-${process.arch}/package.json`
		return join(dirname(createRequire(manifest).resolve(platform)), 'lib', 'tsc')
	}
	throw new Error(`No TypeScript 7 in ${modules}`)
}

/** Where the numbers come from. Rosetta makes an Apple Silicon Mac report `x64`. */
export const machine = () => {
	let rosetta = false
	if (process.platform === 'darwin') {
		try {
			rosetta = execFileSync('sysctl', ['-in', 'sysctl.proc_translated']).toString().trim() === '1'
		} catch {}
	}
	return {
		platform: `${process.platform}-${process.arch}`,
		appleSiliconNative: process.platform === 'darwin' && process.arch === 'arm64' && !rosetta,
		cpu: `${cpus()[0]?.model ?? 'unknown'} x${cpus().length}`,
		node: process.version,
		load: loadavg().map((n) => Number(n.toFixed(1))),
	}
}

export const stats = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
	return { n: sorted.length, median: at(0.5), p95: at(0.95), min: at(0), max: at(1) }
}
export const ms = (value) => `${value < 10 ? value.toFixed(2) : value.toFixed(0)} ms`

/**
 * Creates a project that imports the demo contracts.
 *
 * `arm` picks what answers for `.sol` files: `solmap` (native front end), `wasm` (the same
 * front end as WebAssembly in Node), `solc` (today's pipeline behind the same TypeScript 7
 * protocol), or `none` (today's plugin configuration).
 */
export const createProject = (modules, arm, files = {}) => {
	const project = realpathSync(mkdtempSync(join(process.env.SOLMAP_TMP ?? tmpdir(), `solmap-${arm}-`)))
	const nodeModules = join(project, 'node_modules')
	mkdirSync(nodeModules)
	for (const name of [
		'@tevm',
		'@openzeppelin',
		'abitype',
		'viem',
		'solc',
		'.solmap-baseline',
		...(arm === 'none' ? ['typescript'] : []),
	]) {
		if (existsSync(join(modules, name))) symlinkSync(join(modules, name), join(nodeModules, name))
	}
	if (arm === 'solmap') {
		cpSync(join(root, 'mapper'), join(nodeModules, 'tevm-solmap'), { recursive: true })
		const name = `tevm-solmap-${{ 'darwin-arm64': 'darwin-arm64', 'linux-x64': 'linux-x64-gnu' }[`${process.platform}-${process.arch}`]}`
		mkdirSync(join(nodeModules, name))
		cpSync(solmapPath(), join(nodeModules, name, 'solmap'))
	}
	if (arm === 'wasm') {
		cpSync(join(root, 'bench/wasm-mapper'), join(nodeModules, 'wasm-mapper'), { recursive: true })
		cpSync(wasmPath(), join(nodeModules, 'wasm-mapper/solmap.wasm'))
	}
	if (arm === 'solc') cpSync(join(root, 'bench/solc-mapper'), join(nodeModules, 'solc-mapper'), { recursive: true })
	if (arm === 'none') {
		mkdirSync(join(nodeModules, 'today-plugin'))
		writeFileSync(join(nodeModules, 'today-plugin/package.json'), '{"name":"today-plugin","main":"index.cjs"}')
		writeFileSync(
			join(nodeModules, 'today-plugin/index.cjs'),
			`module.exports = require(${JSON.stringify(join(modules, '.solmap-baseline/ts-plugin.cjs'))})`,
		)
	}
	cpSync(join(root, 'demo'), project, { recursive: true })
	const mapper = { solmap: 'tevm-solmap', wasm: 'wasm-mapper', solc: 'solc-mapper' }[arm]
	const compilerOptions = {
		strict: true,
		module: 'preserve',
		moduleResolution: 'bundler',
		target: 'esnext',
		noEmit: true,
		skipLibCheck: true,
		types: [],
		...(arm === 'none' ? { plugins: [{ name: 'today-plugin' }] } : {}),
	}
	const config = { compilerOptions, include: ['src'], ...(mapper ? { contentMappers: [{ package: mapper }] } : {}) }
	writeFileSync(join(project, 'tsconfig.json'), JSON.stringify(config, null, '\t'))
	writeFileSync(join(project, 'tevm.config.json'), '{}')
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(project, name)), { recursive: true })
		writeFileSync(join(project, name), text)
	}
	return project
}

/** Minimal LSP client. Counts nothing and retries nothing: a request is one round trip. */
export class LanguageServer {
	#buffer = Buffer.alloc(0)
	#waiting = new Map()
	#next = 1
	watchers = []
	log = []

	constructor(command, args, cwd) {
		this.cwd = cwd
		this.process = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
		this.process.stdout.on('data', (chunk) => this.#receive(chunk))
	}

	static async start(modules, project) {
		const server = new LanguageServer(tsc7Path(modules), ['--lsp', '--stdio'], project)
		const rootUri = pathToFileURL(project).href
		await server.request('initialize', {
			processId: process.pid,
			rootUri,
			workspaceFolders: [{ uri: rootUri, name: 'project' }],
			initializationOptions: { runExternalCode: true },
			capabilities: {
				textDocument: {
					hover: { contentFormat: ['markdown'] },
					definition: { linkSupport: true },
					completion: {},
					signatureHelp: { signatureInformation: { documentationFormat: ['markdown'] } },
				},
				workspace: { configuration: true, didChangeWatchedFiles: { dynamicRegistration: true } },
			},
		})
		server.notify('initialized', {})
		return server
	}

	#receive(chunk) {
		this.#buffer = Buffer.concat([this.#buffer, chunk])
		for (;;) {
			const end = this.#buffer.indexOf('\r\n\r\n')
			if (end < 0) return
			const length = Number(/Content-Length: (\d+)/i.exec(this.#buffer.subarray(0, end).toString())?.[1])
			if (this.#buffer.length < end + 4 + length) return
			const message = JSON.parse(this.#buffer.subarray(end + 4, end + 4 + length).toString())
			this.#buffer = this.#buffer.subarray(end + 4 + length)
			if (message.method && message.id !== undefined) {
				const items = message.params?.items
				this.#send({ jsonrpc: '2.0', id: message.id, result: items ? items.map(() => null) : null })
			} else if (message.method === 'window/logMessage') {
				this.log.push(message.params.message)
			} else if (!message.method) {
				const { done, fail } = this.#waiting.get(message.id)
				this.#waiting.delete(message.id)
				if (message.error) fail(new Error(message.error.message))
				else done(message.result)
			}
		}
	}

	#send(message) {
		const body = Buffer.from(JSON.stringify(message))
		this.process.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
	}

	request(method, params) {
		const id = this.#next++
		return new Promise((done, fail) => {
			this.#waiting.set(id, { done, fail })
			this.#send({ jsonrpc: '2.0', id, method, params })
		})
	}

	notify(method, params) {
		this.#send({ jsonrpc: '2.0', method, params })
	}

	uri(file) {
		return pathToFileURL(join(this.cwd, file)).href
	}

	open(file, text, languageId = 'typescript') {
		this.notify('textDocument/didOpen', { textDocument: { uri: this.uri(file), languageId, version: 1, text } })
	}

	change(file, version, text) {
		this.notify('textDocument/didChange', {
			textDocument: { uri: this.uri(file), version },
			contentChanges: [{ text }],
		})
	}

	saved(file) {
		this.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: this.uri(file), type: 2 }] })
	}

	async diagnostics(file) {
		const result = await this.request('textDocument/diagnostic', { textDocument: { uri: this.uri(file) } })
		return result.items.map((item) => `TS${item.code}: ${item.message.split('\n')[0]}`)
	}

	/** Position requests take the text that precedes the cursor's token. */
	at(method, file, text, marker, offset = 0) {
		const index = text.indexOf(marker) + offset
		const before = text.slice(0, index).split('\n')
		const position = { line: before.length - 1, character: before.at(-1).length }
		return this.request(`textDocument/${method}`, {
			textDocument: { uri: this.uri(file) },
			position,
			...(method === 'references' ? { context: { includeDeclaration: false } } : {}),
		})
	}

	stop() {
		this.process.kill()
	}
}
