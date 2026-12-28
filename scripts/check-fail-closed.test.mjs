import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./check-fail-closed.sh', import.meta.url))
const metadataPath = 'packages/bundler-cache/src/getMetadataPath.js'
const importPath = 'packages/resolutions/src/utils/resolveImportPath.js'
const sources = {
	[metadataPath]: 'const dir = getCacheEntryDir(entryModuleId, cwd, cacheDir)\n',
	[importPath]: 'if (remappingKeys.length > 1) remappingKeys.sort((a, b) => b.length - a.length)\n',
}

/** Runs the script in a scratch repository where `node` is a shell stub. */
const run = (t, only, nodeStub) => {
	const root = mkdtempSync(join(tmpdir(), 'bundler-fail-closed-'))
	t.after(() => rmSync(root, { recursive: true, force: true }))
	for (const [file, text] of Object.entries(sources)) {
		mkdirSync(dirname(join(root, file)), { recursive: true })
		writeFileSync(join(root, file), text)
	}
	for (const dir of ['scripts', 'bin']) mkdirSync(join(root, dir))
	const copy = join(root, 'scripts', 'check-fail-closed.sh')
	copyFileSync(script, copy)
	writeFileSync(join(root, 'bin', 'node'), `#!/bin/sh\n${nodeStub}\n`, { mode: 0o755 })
	const result = spawnSync('bash', [copy, '--only', only], {
		encoding: 'utf8',
		env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
	})
	for (const [file, text] of Object.entries(sources)) assert.equal(readFileSync(join(root, file), 'utf8'), text)
	return result
}

test('a gate that cannot run is a setup error, not a rejected mutation', (t) => {
	const result = run(t, 'bench', 'exit 127')
	assert.equal(result.status, 2, result.stdout)
	assert.match(result.stderr, /fails without a mutation/)
	assert.doesNotMatch(result.stdout, /rejected/)
})

test('unknown and empty selections are rejected', (t) => {
	for (const only of ['typo', 'bench,typo', '']) {
		const result = run(t, only, 'exit 0')
		assert.equal(result.status, 2, `--only '${only}': ${result.stdout}`)
		assert.match(result.stderr, /unknown case/)
	}
})

test('a gate that passes unmutated and rejects each mutation is accepted', (t) => {
	const result = run(t, 'bench', `grep -q -- '-x' ${metadataPath} && exit 1\ngrep -q 'remappingKeys.sort' ${importPath}`)
	assert.equal(result.status, 0, result.stderr)
	assert.match(result.stdout, /2\/2 mutations rejected/)
})
