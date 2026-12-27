#!/usr/bin/env node

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function lookupRelease(version) {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'solc-version-'))
	try {
		execFileSync('npm', ['init', '-y'], { cwd, stdio: 'ignore' })
		execFileSync('npm', ['install', `solc@${version}`], { cwd, stdio: 'ignore' })

		const output = execFileSync(process.execPath, ['-p', "require('solc').version()"], { cwd, encoding: 'utf8' }).trim()
		const match = output.match(/^(\d+\.\d+\.\d+)\+commit\.([0-9a-f]+)(?:\.|$)/)
		if (!match) throw new Error(`Could not parse version output: ${output}`)

		const [, versionNumber, commitHash] = match
		return { versionNumber, release: `v${versionNumber}+commit.${commitHash}` }
	} finally {
		fs.rmSync(cwd, { recursive: true, force: true })
	}
}

try {
	const version = process.argv[2]
	if (!version) throw new Error('Usage: pnpm solc:version <version>')

	const { versionNumber, release } = lookupRelease(version)
	console.log(`1. Add "${versionNumber}" to SolcVersions in src/solcTypes.ts`)
	console.log('2. Add this entry to Releases in src/solcTypes.ts and releases in src/solc.js')
	console.log(`   "${versionNumber}": "${release}",`)
	console.log(`3. Update solc in package.json to version ${versionNumber}`)

	const changeset = path.resolve(
		__dirname,
		'../../../..',
		'.changeset',
		`solc-${versionNumber.replaceAll('.', '-')}.md`,
	)
	fs.writeFileSync(
		changeset,
		`---
"@tevm/solc": patch
---

Add support for Solidity version ${versionNumber}.
`,
		{ flag: 'wx' },
	)
	console.log(`Created ${changeset}`)
} catch (error) {
	console.error(error.message)
	process.exitCode = 1
}
