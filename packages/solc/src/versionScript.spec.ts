import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'

function runLookup(scenario: string) {
	const root = mkdtempSync(join(tmpdir(), 'version-test-'))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	const scriptDir = join(root, 'packages/solc/scripts/version')
	const notes = join(root, '.changeset')
	const scratch = join(root, 'tmp')
	mkdirSync(scriptDir, { recursive: true })
	mkdirSync(scratch)
	mkdirSync(notes)
	if (scenario === 'existing-note') writeFileSync(join(notes, 'solc-0-8-39.md'), 'keep')
	const script = join(scriptDir, 'index.cjs')
	copyFileSync(join(__dirname, '../scripts/version/index.cjs'), script)
	const mock = join(root, 'mock.cjs')
	writeFileSync(
		mock,
		`
const child = require('node:child_process')
child.execSync = child.execFileSync = (command, args) => {
	if (command.startsWith('npm')) {
		if (process.env.SCENARIO === 'install-error' && (command.includes('install') || args[0] === 'install')) throw new Error('Install failed')
		return ''
	}
	if (command === process.execPath || command.startsWith('node ')) return process.env.SCENARIO === 'invalid' ? 'unknown' : '0.8.39+commit.ce47f2c8.Emscripten.clang'
	throw new Error('Unexpected command')
}
`,
	)
	const result = spawnSync(process.execPath, ['--require', mock, script, '0.8.39'], {
		cwd: root,
		encoding: 'utf8',
		env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, SCENARIO: scenario },
	})
	expect(readdirSync(scratch)).toEqual([])
	return { ...result, notes }
}

it('prints a compiler id without a filename extension and writes a patch note', () => {
	const result = runLookup('success')
	expect(result.status, result.stderr).toBe(0)
	expect(result.stdout).toContain('"0.8.39": "v0.8.39+commit.ce47f2c8",')
	const files = readdirSync(result.notes)
	expect(files).toHaveLength(1)
	const note = readFileSync(join(result.notes, files[0]!), 'utf8')
	expect(note).toContain('"@tevm/solc": patch')
	expect(note).toContain('0.8.39')
})

it.each(['install-error', 'invalid'])('fails cleanly on %s', (scenario) => {
	const result = runLookup(scenario)
	expect(result.status).toBe(1)
	expect(readdirSync(result.notes)).toEqual([])
})

it('reports a failed write and preserves an existing note', () => {
	const result = runLookup('existing-note')
	expect(result.status).toBe(1)
	expect(readFileSync(join(result.notes, 'solc-0-8-39.md'), 'utf8')).toBe('keep')
})
