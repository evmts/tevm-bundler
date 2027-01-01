'use strict'
/**
 * Times the module graph of the original addon, the JS resolver that bundler users run today and the candidate.
 *
 *   node bench/run.cjs [--native <dir>] [--js <resolutions/src/index.js>] [--entry <file.sol>]
 *                     [--slow-open <slow-open.so>] [--solc <solc package dir>] [--rounds 25]
 *
 * Every option is optional, and a part whose input is missing is skipped. All engines run in turn within each
 * round on the same input, and every result string is touched, so lazily built strings are paid for.
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { performance } = require('perf_hooks')
const { pathToFileURL } = require('url')
const engine = require('../index.cjs')
const { createProject, canonical } = require('../project.cjs')

const option = (name) => {
	const at = process.argv.indexOf(`--${name}`)
	return at === -1 ? undefined : process.argv[at + 1]
}
const loadNative = () => (option('native') ? require(path.resolve(option('native'))) : undefined)
const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
const median = (values) =>
	at(
		values.slice().sort((a, b) => a - b),
		0.5,
	)
const describe = (values) => {
	const sorted = values.slice().sort((a, b) => a - b)
	return `${at(sorted, 0.5).toFixed(2).padStart(8)} ms   p10-p90 ${at(sorted, 0.1).toFixed(2)}-${at(sorted, 0.9).toFixed(2)}`
}
/** Reading the last character makes V8 build the whole string. */
const touch = (modules) => {
	let sum = 0
	for (const { code } of modules) sum += code.charCodeAt(code.length - 1) || 0
	return sum
}
const timed = async (run) => {
	const start = performance.now()
	const graph = await run()
	touch(graph instanceof Map ? graph.values() : Object.values(graph))
	return performance.now() - start
}

const agrees = (run, input, reference) => {
	const edges = (module) => module?.importedIds.join('\n')
	try {
		const graph = run(input)
		const ids = Object.keys(reference)
		return graph.size === ids.length && ids.every((id) => edges(graph.get(id)) === edges(reference[id]))
	} catch {
		return false
	}
}

const runChild = async () => {
	const [which, caseFile] = process.argv.slice(process.argv.indexOf('--child') + 1)
	const { entry, code, remappings, libs } = JSON.parse(fs.readFileSync(caseFile, 'utf8'))
	const start = performance.now()
	if (which !== 'none') {
		const run = which === 'original' ? loadNative().moduleFactoryJs : require('../index.cjs')[which]
		touch(Object.values(await run(entry, code, remappings, libs)))
	}
	const ms = performance.now() - start
	const status = fs.readFileSync('/proc/self/status', 'utf8')
	const threads = Number(/Threads:\s*(\d+)/.exec(status)[1])
	// Not `ru_maxrss`: Linux carries that value over from the parent process.
	const rss = Number(/VmHWM:\s*(\d+)/.exec(status)[1]) / 1024
	console.log(JSON.stringify({ ms, threads, rss }))
}
const child = (which, caseFile, env) => {
	const args = [__filename, '--native', option('native') || '', '--child', which, caseFile]
	const { stdout, stderr } = spawnSync(process.execPath, args, {
		env: Object.assign({}, process.env, env),
		encoding: 'utf8',
	})
	if (!stdout) throw new Error(stderr)
	return JSON.parse(stdout)
}

const main = async () => {
	const rounds = Number(option('rounds') || 25)
	const native = loadNative()
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4360-bench-')))
	const project = (name, options) => {
		const root = path.join(base, name)
		fs.mkdirSync(root)
		return Object.assign(
			{ name },
			createProject(Object.assign({ root, seed: 4360, adverse: false, links: false }, options)),
		)
	}
	const cases = [
		project('small-8', { modules: 8, size: 2000 }),
		project('large-400', { modules: 400, size: 4000, fanout: 5 }),
		project('hostile-400', { modules: 400, size: 4000, fanout: 5, adverse: true, links: true }),
		project('chain-300', { modules: 300, size: 1500, fanout: 1 }),
	]
	// The worst input for bounded lexing: the word sits at the very end of every file.
	const late = project('late-word-64', { modules: 64, size: 60000 })
	for (const id of Object.keys(late.expected)) {
		if (id !== late.entry) fs.appendFileSync(id, '// important')
	}
	delete late.expected
	cases.push(late)
	if (option('entry')) {
		const entry = fs.realpathSync(option('entry'))
		cases.unshift({ name: path.basename(entry), entry, code: fs.readFileSync(entry, 'utf8'), remappings: [], libs: [] })
	}
	let js
	if (option('js')) {
		const file = path.resolve(option('js'))
		const { moduleFactory } = await import(pathToFileURL(file).href)
		const { runSync } = await import(
			pathToFileURL(require.resolve('effect/Effect', { paths: [path.dirname(file)] })).href
		)
		const fao = { readFileSync: fs.readFileSync, existsSync: fs.existsSync }
		// This resolver joins a remapping target and the rest of the path as plain text, so a target needs its slash.
		js = ({ entry, code, remappings, libs }) => {
			const map = {}
			for (const [prefix, target] of remappings) map[prefix] = target.replace(/\/?$/, '/')
			return runSync(moduleFactory(entry, code, map, libs, fao, true))
		}
	}

	const host = `${process.platform}/${process.arch}, node ${process.version}, ${os.cpus().length} x ${os.cpus()[0]?.model}`
	console.log(`host: ${host}\nrounds: ${rounds}\n`)
	// Files that changed under two seconds ago are read again by design, so let the new projects settle.
	await new Promise((resume) => setTimeout(resume, 2100))
	const checks = []
	const check = (name, ratio, limit) => checks.push({ name, ratio, limit, ok: ratio <= limit })

	for (const { name, entry, code, remappings, libs, expected } of cases) {
		const input = [entry, code, remappings, libs]
		const reference = engine.moduleFactorySync(...input)
		if (expected) {
			if (canonical(reference) !== canonical(expected))
				throw new Error(`${name}: candidate differs from the known graph`)
		}
		const session = new engine.Session({ remappings, libs })
		session.moduleFactory(entry, code)
		const ids = Object.keys(reference)
		const edited = ids[ids.length >> 1]
		const engines = {
			original: native && (() => native.moduleFactoryJs(...input)),
			'JS resolver': js && (() => js({ entry, code, remappings, libs })),
			'candidate, sync': () => engine.moduleFactorySync(...input),
			'candidate, async': () => engine.moduleFactoryJs(...input),
			'candidate, no change': () => session.moduleFactory(entry, code),
			'candidate, one edit': () => session.moduleFactory(entry, code),
		}
		if (js && !agrees(js, { entry, code, remappings, libs }, reference)) {
			// It keeps the link in the path of a linked package, so imports from inside that package go wrong.
			console.log(`${name}: the JS resolver finds another graph or none, so it is not timed`)
			engines['JS resolver'] = undefined
		}
		for (const key of Object.keys(engines)) if (!engines[key]) delete engines[key]
		if (native && canonical(await native.moduleFactoryJs(...input)) !== canonical(reference)) {
			throw new Error(`${name}: candidate differs from the original`)
		}
		const times = {}
		const keys = Object.keys(engines)
		const editedText = fs.readFileSync(edited, 'utf8')
		for (let round = -3; round < rounds; round++) {
			for (let i = 0; i < keys.length; i++) {
				const key = keys[(i + Math.abs(round)) % keys.length]
				if (key === 'candidate, one edit') fs.writeFileSync(edited, `${editedText}\n// ${round}`)
				const ms = await timed(engines[key])
				if (key === 'candidate, one edit') fs.writeFileSync(edited, editedText)
				if (round >= 0) (times[key] = times[key] || []).push(ms)
			}
		}
		const kilobytes = ids.reduce((sum, id) => sum + Buffer.byteLength(reference[id].rawCode), 0) / 1024
		console.log(`${name}: ${ids.length} modules, ${kilobytes.toFixed(0)} KiB`)
		const baseline = times.original ? 'original' : 'JS resolver'
		const ratioOf = (key) => (median(times[key]) / median(times[baseline])).toFixed(2)
		for (const key of keys) {
			console.log(
				`  ${key.padEnd(21)}${describe(times[key])}${times[baseline] ? `   ${ratioOf(key)}x ${baseline}` : ''}`,
			)
		}
		if (times.original) {
			const worst = Math.max(median(times['candidate, sync']), median(times['candidate, async']))
			check(`${name}: cold graph`, worst / median(times.original), 1)
			check(`${name}: graph after one edit`, median(times['candidate, one edit']) / median(times.original), 0.25)
		}
		console.log()
	}

	const processCase = option('entry') ? cases[0] : cases[1]
	const save = (input) => {
		const file = path.join(base, `${input.name}.json`)
		fs.writeFileSync(file, JSON.stringify(input))
		return file
	}
	const kinds = ['none'].concat(native ? ['original'] : [], ['moduleFactorySync', 'moduleFactoryJs'])
	const inChildren = (runs, input, env) => {
		const caseFile = save(input)
		const seen = {}
		for (let run = 0; run < runs; run++) {
			for (const kind of kinds) (seen[kind] = seen[kind] || []).push(child(kind, caseFile, env))
		}
		return seen
	}
	const fresh = inChildren(9, processCase, {})
	console.log(`fresh process, first graph of ${processCase.name} (engine load included)`)
	for (const kind of kinds) {
		const pick = (field) => median(fresh[kind].map((result) => result[field]))
		console.log(
			`  ${kind.padEnd(21)}${describe(fresh[kind].map(({ ms }) => ms))}   max RSS ${pick('rss').toFixed(1)} MiB   ${pick('threads')} threads`,
		)
	}
	if (native) {
		for (const field of ['ms', 'rss']) {
			const worst = Math.max(...kinds.slice(2).map((kind) => median(fresh[kind].map((result) => result[field]))))
			check(`fresh process: ${field}`, worst / median(fresh.original.map((result) => result[field])), 1)
		}
	}
	if (option('slow-open')) {
		// In a chain each file names the next one, so nobody can read ahead.
		for (const input of [processCase, cases.find(({ name }) => name === 'chain-300')]) {
			const slow = inChildren(5, input, { LD_PRELOAD: path.resolve(option('slow-open')), SLOW_OPEN_US: '2000' })
			console.log(`\nfresh process, ${input.name}, 2 ms added to every .sol open (simulated slow disk)`)
			for (const kind of kinds.slice(1)) console.log(`  ${kind.padEnd(21)}${describe(slow[kind].map(({ ms }) => ms))}`)
			if (native) {
				const ms = (kind) => median(slow[kind].map((result) => result.ms))
				check(`slow disk, ${input.name}: async cold graph`, ms('moduleFactoryJs') / ms('original'), 2)
			}
		}
	}
	if (option('solc')) {
		const solc = require(path.resolve(option('solc')))
		const { entry, code } = processCase
		const graph = engine.moduleFactorySync(entry, code, processCase.remappings, processCase.libs)
		const sources = {}
		for (const id of Object.keys(graph)) sources[id] = { content: graph[id].code }
		const outputSelection = { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } }
		const start = performance.now()
		const output = JSON.parse(
			solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection } })),
		)
		const ms = performance.now() - start
		const errors = (output.errors || []).filter(({ severity }) => severity === 'error')
		console.log(
			`\nsolc on the resolved graph of ${processCase.name}: ${ms.toFixed(0)} ms, ${errors.length} errors, ${Object.keys(output.contracts || {}).length} files with contracts`,
		)
		if (errors.length > 0) console.log(errors[0].formattedMessage)
	}

	if (checks.length > 0) {
		console.log('\nthreshold (candidate / original)')
		for (const { name, ratio, limit, ok } of checks) {
			console.log(`  ${ok ? 'met   ' : 'MISSED'} ${name}: ${ratio.toFixed(2)} (limit ${limit})`)
		}
		const isMet = checks.every(({ ok }) => ok)
		if (process.arch === 'arm')
			console.log(`verdict on this ARM host: ${isMet ? 'the switch threshold is met' : 'STAY'}`)
		else console.log(`${process.arch} is a reference only. The decision needs this output from a 32-bit ARM host.`)
	}
	console.log(`temporary files are in ${base}`)
}

;(process.argv.includes('--child') ? runChild() : main()).catch((error) => {
	console.error(error)
	process.exitCode = 1
})
