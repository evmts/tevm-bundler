// Loads one binding and generates one module with it: an engine build or a build of packages/runtime-rs.
const path = require('path')
const { createHash } = require('crypto')
const fixtures = path.join(__dirname, '..', 'test', 'fixtures')
const selectors = require(path.join(fixtures, 'selectors.json'))
const main = async () => {
	const file = path.resolve(process.argv[2])
	const binding = require(file)
	const report = process.report?.getReport().header
	const libc = report?.glibcVersionRuntime ? `glibc ${report.glibcVersionRuntime}` : 'musl'
	if (binding.generateRuntimeJs) {
		const contracts = {
			C: { abi: [{ type: 'function', name: 'f', inputs: [], outputs: [], stateMutability: 'view' }] },
		}
		return `ok ${binding.generateRuntimeJs(JSON.stringify(contracts), 'mjs', false, '@tevm/contract').length > 100} ${libc}`
	}
	const { createImporter } = await import('../js/index.mjs')
	const { code } = createImporter({ engine: file, selector: (s) => parseInt(selectors[s], 16) }).generate(
		path.join(fixtures, 'Market.sol'),
	)
	const same = createHash('sha256').update(code).digest('hex') === require('../test/golden/sha256.json').mjs
	return same ? `ok identical ${libc}` : 'WRONG OUTPUT'
}
main().then(console.log, (error) => console.log(`FAIL ${error.message.split('\n')[0].replace(/^\S*\//, '')}`))
