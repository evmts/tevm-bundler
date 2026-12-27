import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'

const { packDevelopmentExtension } = require('../scripts/pack-dev.js')
const manifest = require('../package.json')

it.each(['success', 'failure'])('isolates the development VSIX and cleans staging on %s', async (outcome) => {
	const repo = mkdtempSync(join(tmpdir(), 'tevm-vsix-test-'))
	onTestFinished(() => rmSync(repo, { recursive: true, force: true }))
	const root = join(repo, 'packages', 'vscode')
	mkdirSync(join(root, 'dist'), { recursive: true })
	writeFileSync(join(repo, 'LICENSE'), 'fixture')
	for (const file of ['README.md', 'CHANGELOG.md', 'dist/client.js', 'dist/server.js', 'dist/client.js.map']) {
		writeFileSync(join(root, file), file)
	}
	const source = JSON.stringify(manifest)
	writeFileSync(join(root, 'package.json'), source)
	let staging: string | undefined
	const failure = new Error('pack failed')
	const pack = packDevelopmentExtension(root, async (options: { cwd: string }) => {
		staging = options.cwd
		expect(options).toMatchObject({
			dependencies: false,
			preRelease: true,
			packagePath: join(root, 'dist/tevm-language-features-dev.vsix'),
		})
		expect(readdirSync(join(staging, 'dist')).sort()).toEqual(['client.js', 'server.js'])
		const staged = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'))
		expect(staged).toMatchObject({
			private: true,
			name: 'tevm-language-features-dev',
			publisher: manifest.publisher,
			main: manifest.main,
			version: manifest.version,
			engines: manifest.engines,
			contributes: manifest.contributes,
		})
		for (const key of ['scripts', 'publishConfig', 'devDependencies']) expect(staged).not.toHaveProperty(key)
		if (outcome === 'failure') throw failure
	})
	if (outcome === 'failure') await expect(pack).rejects.toBe(failure)
	else await pack
	expect(staging).toBeDefined()
	expect(existsSync(staging!)).toBe(false)
	expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(source)
})
