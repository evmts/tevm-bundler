// Runs one arm once in a fresh process and prints a JSON line. Started by bench.mjs.
const started = performance.now()
const [arm, root, editsArgument] = process.argv.slice(2)
const edits = Number(editsArgument)
process.chdir(root)
for (const method of ['log', 'warn', 'error']) console[method] = () => {}

const { readFileSync, writeFileSync } = await import('node:fs')
const { createHash } = await import('node:crypto')
const { setTimeout: sleep } = await import('node:timers/promises')
const { esbuild, esbuildOptions, loadMaintained } = await import('../test/helpers.mjs')
const load = async (options) => (await import('../src/index.mjs')).liveSolidity(options)
const arms = {
	maintained: async () => (await loadMaintained())(),
	separate: () => load({ batch: false, prefetch: false, workers: 1, cacheDir: '.tevm/separate' }),
	live: () => load(),
	'live, 3 workers': () => load({ workers: 3, cacheDir: '.tevm/pool' }),
}

const plugin = await arms[arm]()
let longestStall = 0
let last = performance.now()
const timer = setInterval(() => {
	const now = performance.now()
	longestStall = Math.max(longestStall, now - last - 5)
	last = now
}, 5)

const context = await esbuild.context({ ...esbuildOptions(root), plugins: [plugin] })
const rebuild = async () => {
	const from = performance.now()
	const result = await context.rebuild()
	return { ms: performance.now() - from, text: result.outputFiles[0].text }
}
const first = await rebuild()
const ready = performance.now() - started
await sleep(100)
const stall = longestStall

const measure = async (file) => {
	const source = readFileSync(file, 'utf8')
	const times = []
	for (let i = 0; i < edits; i++) {
		// Let the maintained plugin finish its unawaited cache write, so it is not charged for it.
		await sleep(150)
		writeFileSync(file, source.replace('return 1;', `return ${i + 2};`))
		times.push((await rebuild()).ms)
	}
	writeFileSync(file, source)
	await sleep(150)
	await rebuild()
	return times
}
const result = { ready, stall, hash: createHash('sha256').update(first.text).digest('hex') }
if (edits) {
	// The compiler of the live arm loads after the first build. Edits start once it has.
	await sleep(1500)
	result.leaf = await measure('c/Leaf.s.sol')
	result.shared = await measure('c/Shared.sol')
	await sleep(150)
	result.unchanged = (await rebuild()).ms
	result.finalHash = createHash('sha256')
		.update((await rebuild()).text)
		.digest('hex')
}
result.rssMb = process.memoryUsage().rss / 2 ** 20
clearInterval(timer)
await context.dispose()
process.stdout.write(`${JSON.stringify(result)}\n`)
process.exit(0)
