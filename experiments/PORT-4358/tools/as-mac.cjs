'use strict'

// Preload with `node -r` to see what a package's loader does on a Mac, without having one.
// PORT_4358_ARCH is the architecture that Node reports: x64 on an Intel Mac and under Rosetta 2.
//
// JavaScript runs for real. A `.node` file cannot, so its header is checked the way dyld would check
// it, and its exports fail when they are called. That proves a binary is present and has the right
// architecture. It does not prove that macOS can load it.

const Module = require('node:module')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const path = require('node:path')

Object.defineProperty(process, 'platform', { value: 'darwin' })
Object.defineProperty(process, 'arch', { value: process.env.PORT_4358_ARCH })

const macho = import(pathToFileURL(path.join(__dirname, 'macho.mjs')))
let readMachO
// The loader below is synchronous, so the consumer waits for this before it requires the package.
globalThis.asMacReady = macho.then((module) => {
	readMachO = module.readMachO
})

Module._extensions['.node'] = (module, file) => {
	const slices = readMachO(fs.readFileSync(file)).map(({ arch }) => arch)
	if (slices.length === 0) throw new Error(`dlopen(${file}): not a mach-o file`)
	if (!slices.includes(process.arch)) {
		throw new Error(`dlopen(${file}): incompatible architecture (have '${slices}', need '${process.arch}')`)
	}
	const notRun = () => {
		throw Object.assign(new Error('native code was not run'), { code: 'NATIVE_NOT_RUN' })
	}
	module.exports = { moduleFactoryJs: notRun, resolveImportsJs: notRun }
}
