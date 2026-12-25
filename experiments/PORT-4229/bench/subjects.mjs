import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot, ts } from '../src/deps.mjs'
import { LspClient } from './lspClient.mjs'
import { requireFrom } from './setup.mjs'

const languageOf = (file) => (file.endsWith('.sol') ? 'solidity' : 'typescript')

/** Any language server that speaks LSP over stdio. */
export class LspSubject {
	constructor(name, args) {
		this.name = name
		this.args = args
	}
	async start(root) {
		this.client = new LspClient(process.execPath, this.args, root)
		await this.client.initialize(root)
	}
	open(file, text) {
		this.client.open(file, languageOf(file), text)
	}
	edit(file, text) {
		this.client.change(file, text)
	}
	alive() {
		return !this.client.exited
	}
	async #locations(method, file, position, extra) {
		const { pathToFileURL } = await import('node:url')
		const result = await this.client.request(
			method,
			{ textDocument: { uri: pathToFileURL(file).href }, position, ...extra },
			15_000,
		)
		return (Array.isArray(result) ? result : result ? [result] : []).map((item) => ({
			file: fileURLToPath(item.uri ?? item.targetUri),
			...(item.range ?? item.targetSelectionRange).start,
		}))
	}
	definition(file, position) {
		return this.#locations('textDocument/definition', file, position)
	}
	references(file, position) {
		return this.#locations('textDocument/references', file, position, { context: { includeDeclaration: true } })
	}
	/** Returns edits as `{ file, edits: [{ range, newText }] }`, or undefined when nothing is offered. */
	async rename(file, position, newName) {
		const { pathToFileURL } = await import('node:url')
		const result = await this.client.request(
			'textDocument/rename',
			{ textDocument: { uri: pathToFileURL(file).href }, position, newName },
			30_000,
		)
		const changes = result?.documentChanges?.map(({ textDocument, edits }) => ({
			file: fileURLToPath(textDocument.uri),
			edits,
		}))
		return changes?.length ? changes : undefined
	}
	/** Resolves with elapsed milliseconds once diagnostics for `file` satisfy `accept`. */
	async waitForErrors(file, accept, timeoutMs, act) {
		const started = performance.now()
		const waiting = this.client.waitForDiagnostics(
			file,
			({ diagnostics }) => accept(diagnostics.filter(({ severity }) => severity === 1).map(({ message }) => message)),
			timeoutMs,
		)
		await act()
		const found = await waiting
		return found && performance.now() - started
	}
	stop() {
		this.client.stop()
	}
}

/** `@tevm/ts-plugin` inside tsserver. VS Code never sends `.sol` buffers to tsserver, so an edit has to be saved. */
export class TsPluginSubject {
	name = 'ts-plugin (after save)'
	savesOnEdit = true
	#sequence = 0
	#pending = new Map()
	#buffer = ''
	#exited = false

	async start(root) {
		this.child = spawn(
			process.execPath,
			[
				path.join(path.dirname(ts.sys.getExecutingFilePath()), 'tsserver.js'),
				'--globalPlugins',
				'@tevm/ts-plugin',
				'--pluginProbeLocations',
				root,
				'--disableAutomaticTypingAcquisition',
			],
			{ cwd: root, stdio: ['pipe', 'pipe', 'ignore'] },
		)
		this.child.on('exit', () => {
			this.#exited = true
		})
		this.child.stdout.on('data', (chunk) => {
			this.#buffer += chunk
			for (let end = this.#buffer.indexOf('\n'); end >= 0; end = this.#buffer.indexOf('\n')) {
				const line = this.#buffer.slice(0, end).trim()
				this.#buffer = this.#buffer.slice(end + 1)
				if (!line.startsWith('{')) continue
				const message = JSON.parse(line)
				if (message.type === 'response') this.#pending.get(message.request_seq)?.(message)
			}
		})
	}
	#request(command, args, timeoutMs = 20_000) {
		const seq = ++this.#sequence
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`timeout: ${command}`)), timeoutMs)
			this.#pending.set(seq, (message) => {
				clearTimeout(timer)
				this.#pending.delete(seq)
				if (message.success) resolve(message.body)
				else reject(new Error(message.message))
			})
			this.child.stdin.write(`${JSON.stringify({ seq, type: 'request', command, arguments: args })}\n`)
		})
	}
	open(file, text) {
		if (file.endsWith('.sol')) return
		this.child.stdin.write(
			`${JSON.stringify({ seq: ++this.#sequence, type: 'request', command: 'open', arguments: { file, fileContent: text } })}\n`,
		)
	}
	edit(file, text) {
		writeFileSync(file, text)
	}
	alive() {
		return !this.#exited
	}
	async #spans(command, file, { line, character }) {
		if (file.endsWith('.sol')) throw new Error('.sol files are not opened in tsserver')
		const body = await this.#request(command, { file, line: line + 1, offset: character + 1 })
		return (body?.refs ?? body ?? []).map((span) => ({
			file: span.file,
			line: span.start.line - 1,
			character: span.start.offset - 1,
		}))
	}
	definition(file, position) {
		return this.#spans('definition', file, position)
	}
	references(file, position) {
		return this.#spans('references', file, position)
	}
	async rename(file, { line, character }) {
		if (file.endsWith('.sol')) return undefined
		const body = await this.#request('rename', { file, line: line + 1, offset: character + 1 })
		if (!body?.info?.canRename || !body.locs.length) return undefined
		return body.locs.map(({ file: target, locs }) => ({
			file: target,
			edits: locs.map(({ start, end }) => ({
				range: {
					start: { line: start.line - 1, character: start.offset - 1 },
					end: { line: end.line - 1, character: end.offset - 1 },
				},
			})),
		}))
	}
	async errors(file) {
		const body = await this.#request('semanticDiagnosticsSync', { file, includeLinePosition: false })
		return (body ?? []).filter(({ category }) => category === 'error').map(({ text }) => text)
	}
	async waitForErrors(file, accept, timeoutMs, act) {
		const started = performance.now()
		await act()
		while (performance.now() - started < timeoutMs) {
			if (accept(await this.errors(file))) return performance.now() - started
			await new Promise((resolve) => setTimeout(resolve, 10))
		}
		return undefined
	}
	stop() {
		this.child.stdin.end()
		this.child.kill()
	}
}

/**
 * Builds the extension's server from `packages/vscode/scripts/build.js` options. `repaired` switches off the
 * `alwaysStrict` that esbuild inherits from the tsconfig, which is what breaks the shipped bundle at start-up.
 */
export const buildExtensionServer = async (outdir, { repaired }) => {
	const extensionRoot = path.join(repoRoot, 'packages/vscode')
	const require = requireFrom(path.join(extensionRoot, 'package.json'))
	const outfile = path.join(outdir, repaired ? 'repaired.js' : 'shipped.js')
	mkdirSync(outdir, { recursive: true })
	const { compilerOptions } = JSON.parse(readFileSync(path.join(extensionRoot, 'tsconfig.json'), 'utf8'))
	await require('esbuild').build({
		absWorkingDir: extensionRoot,
		entryPoints: ['../lsp/src/index.ts'],
		bundle: true,
		outfile,
		external: ['vscode'],
		format: 'cjs',
		platform: 'node',
		minify: true,
		logLevel: 'silent',
		define: { 'process.env.NODE_ENV': '"production"' },
		...(repaired
			? { tsconfigRaw: { compilerOptions: { ...compilerOptions, alwaysStrict: false } } }
			: { tsconfig: './tsconfig.json' }),
		plugins: [
			{
				name: 'esm-language-services',
				setup(build) {
					build.onResolve({ filter: /^(vscode-.*-languageservice|jsonc-parser)/ }, (args) => ({
						path: require
							.resolve(args.path, { paths: [args.resolveDir] })
							.replace(`${path.sep}umd${path.sep}`, `${path.sep}esm${path.sep}`),
					}))
				},
			},
		],
	})
	return outfile
}

export const experimentServer = path.join(repoRoot, 'experiments/PORT-4229/src/server.mjs')
