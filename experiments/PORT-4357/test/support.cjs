'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

/** A repeatable source of random numbers. */
function randomFrom(seed) {
	let state = seed >>> 0
	const next = () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return state / 2 ** 32
	}
	const below = (n) => Math.floor(next() * n)
	return { below, pick: (list) => list[below(list.length)], chance: (p) => next() < p }
}

/**
 * Creates files in a new directory. A value of the form `-> target` makes a symbolic link.
 * @param {Record<string, string>} files
 * @returns {string} the real path of the directory
 */
function project(files) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4357-')))
	for (const [name, content] of Object.entries(files)) put(path.join(root, name), content)
	return root
}

function put(file, content) {
	fs.mkdirSync(path.dirname(file), { recursive: true })
	if (content.startsWith('-> ')) fs.symlinkSync(content.slice(3), file)
	else fs.writeFileSync(file, content)
}

module.exports = { project, put, randomFrom }
