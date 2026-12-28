import { existsSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { MANAGERS } from '../../../site/src/components/installCommands.js'

const root = new URL('../', import.meta.url)
const repo = new URL('../../', root)
const sourceBase = 'https://github.com/evmts/tevm-bundler/blob/main/'
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const optionsPage = 'docs/variables/vitePluginTevm.md'

it.each(['npm', 'pnpm', 'yarn', 'bun'] as const)('copies a separate runtime install for %s', (manager) => {
	const install = manager === 'npm' ? 'npm install' : `${manager} add`
	const dev = manager === 'npm' || manager === 'pnpm' ? '--save-dev' : '--dev'
	expect(MANAGERS[manager].split('\n')).toEqual([
		`${install} ${dev} @tevm/vite-plugin @tevm/ts-plugin`,
		`${install} @tevm/contract`,
	])
})

describe.each(['README.md', 'docs/README.md', 'docs/globals.md', optionsPage])('%s', (page) => {
	const url = new URL(page, root)
	const body = readFileSync(url, 'utf8')

	it('imports the installed plugin in the Vite config', () => {
		const imports = [...body.matchAll(/import \{ vitePluginTevm \} from ['"]([^'"]+)['"]/g)]
		expect(imports.map((match) => match[1])).toEqual([manifest.name])
	})

	it('links to tracked files and the current repository', () => {
		for (const [, link] of body.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
			const target = link.startsWith(sourceBase) ? new URL(link.slice(sourceBase.length), repo) : new URL(link, url)
			if (target.protocol === 'file:') expect(existsSync(target), link).toBe(true)
		}
		expect(body).not.toContain('github.com/evmts/tevm-monorepo/')
	})

	it('keeps prose out of executable examples', () => {
		for (const [, language, code] of body.matchAll(/```(js|javascript|ts|typescript)\n([\s\S]*?)```/g)) {
			const result = ts.transpileModule(code, {
				reportDiagnostics: true,
				fileName: language.startsWith('j') ? 'example.js' : 'example.ts',
				compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
			})
			expect(result.diagnostics?.map((d) => d.messageText)).toEqual([])
		}
	})
})

it('points to the scoped editor plugin and explains when Vite can update a module', () => {
	const api = readFileSync(new URL(optionsPage, root), 'utf8')
	expect(api).toContain('"name": "@tevm/ts-plugin"')
	expect(api).toContain('HMR')
})

it('documents the optional Foundry setup and links to the generated options page', () => {
	const home = readFileSync(new URL('docs/README.md', root), 'utf8')
	expect(home).toContain('Foundry is optional')
	const options = home.match(/\[Plugin options\]\(([^)]+)\)/)?.[1]
	expect(new URL(options ?? '', `${sourceBase}packages/vite/docs/`).href).toBe(
		`${sourceBase}packages/vite/${optionsPage}`,
	)
})
