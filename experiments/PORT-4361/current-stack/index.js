'use strict'
// Best case for today's packaging: one optional package per platform, plus the JavaScript path
// when the installer did not bring the right one. Only the platforms of the comparison are listed.
const { readFileSync } = require('node:fs')

const isGlibc = () => {
	try {
		return !readFileSync('/usr/bin/ldd', 'utf8').includes('musl')
	} catch {
		return Boolean(process.report.getReport().header.glibcVersionRuntime)
	}
}
const platform = `${process.platform}-${process.arch}${process.platform === 'linux' ? (isGlibc() ? '-gnu' : '-musl') : ''}`
let core
let reason
try {
	core = require(`${require('./package.json').name}-${platform}`)
} catch (error) {
	reason = error.message.split('\n')[0]
}

const moduleFactorySync = (path, code, remappings = [], libs = []) => {
	const pairs = [...remappings].sort(([a], [b]) => b.length - a.length)
	const modules = core?.moduleFactorySync(path, code, pairs, libs)
	if (modules) return new Map(modules.map((module) => [module.id, module]))
	const { JavaScriptGraph } = require('./graph.js')
	const config = { remappings: pairs, libs, cwd: process.cwd() }
	return new JavaScriptGraph(config, 0).build(path, code, new Map())
}
const moduleFactoryJs = async (...args) => Object.fromEntries(moduleFactorySync(...args))

module.exports = {
	backend: core ? { name: 'native' } : { name: 'javascript', reason },
	moduleFactoryJs,
	moduleFactorySync,
}
