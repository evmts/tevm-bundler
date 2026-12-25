// Downloads the pinned public Solidity repositories and assembles the evaluation projects.
// Only .sol files and the config files the loaders read are kept. Nothing from here is vendored.
// Usage: node fetch.mjs <corpus-dir> [corpus.json]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.resolve(process.argv[2] ?? 'corpus')
const { repos, projects } = JSON.parse(fs.readFileSync(process.argv[3] ?? path.join(here, 'corpus.json'), 'utf8'))
const KEEP = /\.sol$|^(remappings\.txt|foundry\.toml|package\.json)$/

const copy = (from, to) => {
	fs.mkdirSync(to, { recursive: true })
	for (const e of fs.readdirSync(from, { withFileTypes: true })) {
		if (e.isDirectory()) copy(path.join(from, e.name), path.join(to, e.name))
		else if (e.isFile() && KEEP.test(e.name)) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name))
	}
}

for (const [name, [slug, sha]] of Object.entries(repos)) {
	if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${name} is not pinned to a commit`)
	const dir = path.join(out, 'pinned', `${name}-${sha.slice(0, 12)}`)
	if (fs.existsSync(dir)) continue
	const tgz = path.join(out, `${name}.tgz`)
	fs.mkdirSync(`${dir}.partial`, { recursive: true })
	execFileSync('curl', ['-sSfL', '--max-time', '120', `https://codeload.github.com/${slug}/tar.gz/${sha}`, '-o', tgz])
	execFileSync('tar', ['xzf', tgz, '-C', `${dir}.partial`, '--strip-components=1'])
	fs.renameSync(`${dir}.partial`, dir)
	console.log('fetched', name)
}
const pinned = (ref) => {
	const [name, sub = ''] = ref.split(':')
	return path.join(out, 'pinned', `${name}-${repos[name][1].slice(0, 12)}`, sub)
}
for (const [name, p] of Object.entries(projects)) {
	const dir = path.join(out, 'projects', name)
	copy(pinned(p.repo), dir)
	for (const [at, ref] of Object.entries(p.libs)) copy(pinned(ref), path.join(dir, at))
	console.log('assembled', name)
}
