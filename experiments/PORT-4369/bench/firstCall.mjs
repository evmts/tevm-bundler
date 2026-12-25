/** Child process for macosX64.mjs: loads one generator, makes one call, prints the time and an output digest. */
const [variant, location, artifactsPath] = process.argv.slice(2)
const { createHash } = await import('node:crypto')
const { readFileSync } = await import('node:fs')
const json = readFileSync(/** @type {string} */ (artifactsPath), 'utf8')
const cpu = process.cpuUsage()
const start = performance.now()
let output = ''
if (variant === 'native') {
	const { createRequire } = await import('node:module')
	output = createRequire(import.meta.url)(/** @type {string} */ (location)).generateRuntimeJs(
		json,
		'mjs',
		true,
		'@tevm/contract',
	)
} else if (variant === 'reference') {
	const { loadReference } = await import('../test/support/dependencies.mjs')
	output = (await loadReference())(JSON.parse(json), 'mjs', true, '@tevm/contract')
} else if (variant === 'ahead') {
	const { generateRuntimeJs } = await import('../src/index.js')
	output = generateRuntimeJs(json, 'mjs', true, '@tevm/contract')
}
const ms = performance.now() - start
const { user, system } = process.cpuUsage(cpu)
console.log(
	JSON.stringify({ ms, cpuMs: (user + system) / 1000, digest: createHash('sha256').update(output).digest('hex') }),
)
