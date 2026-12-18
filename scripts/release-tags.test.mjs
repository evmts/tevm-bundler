import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('bundler publishes its Effect 1.x line under legacy and other packages under latest', (t) => {
	const legacy = JSON.parse(readFileSync(new URL('../packages/effect/package.json', import.meta.url)))
	assert.match(legacy.version, /^1\./)
	assert.equal(legacy.private, false)
	assert.equal(legacy.publishConfig.tag, 'legacy')

	const root = mkdtempSync(join(tmpdir(), 'bundler-publish-'))
	t.after(() => rmSync(root, { recursive: true, force: true }))
	const write = (name, data) => writeFileSync(join(root, name), JSON.stringify(data))
	for (const path of ['.changeset', 'bin', 'effect', 'bundler']) mkdirSync(join(root, path))
	write('package.json', { name: 'release-fixture', private: true, workspaces: ['effect', 'bundler'] })
	write('.changeset/config.json', { access: 'public', baseBranch: 'main', changelog: false })
	write('effect/package.json', { name: legacy.name, version: legacy.version, publishConfig: legacy.publishConfig })
	write('bundler/package.json', { name: '@tevm/base-bundler', version: '1.0.0' })

	const shim = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'info') console.log(JSON.stringify({error: {code: 'E404'}}))
else if (args[0] === '--version') console.log('9.15.9')
else if (args[0] === 'publish') {
  const path = args[1].startsWith('--') ? process.cwd() : args[1]
  const pkg = JSON.parse(fs.readFileSync(require('node:path').join(path, 'package.json')))
  fs.appendFileSync(process.env.TAG_LOG, pkg.name + ' ' + args[args.indexOf('--tag') + 1] + '\\n')
  console.log('{}')
} else process.exit(1)
`
	for (const name of ['npm', 'pnpm']) writeFileSync(join(root, 'bin', name), shim, { mode: 0o755 })

	const log = join(root, 'tags')
	const cli = fileURLToPath(import.meta.resolve('@changesets/cli/bin.js'))
	for (const tag of [undefined, 'next']) {
		writeFileSync(log, '')
		execFileSync(process.execPath, [cli, 'publish', '--no-git-tag', ...(tag ? ['--tag', tag] : [])], {
			cwd: root,
			env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TAG_LOG: log },
			stdio: 'pipe',
		})
		assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').sort(), [
			`@tevm/base-bundler ${tag ?? 'latest'}`,
			`@tevm/effect ${tag ?? 'legacy'}`,
		])
	}
})
