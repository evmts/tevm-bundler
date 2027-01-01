import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'

/** File access for driving the current pipeline directly. */
export const fao = {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
	mkdir,
	readFile,
	stat,
	writeFile,
	exists: async (/** @type {string} */ path) => existsSync(path),
}
