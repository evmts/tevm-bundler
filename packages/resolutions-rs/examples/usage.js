const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { moduleFactoryJs, resolveImportsJs } = require('../index.js')

async function run() {
	const dir = await mkdtemp(join(tmpdir(), 'tevm-resolutions-'))
	try {
		const file = join(dir, 'Counter.sol')
		const code = 'import "./Base.sol";\ncontract Counter is Base {}'
		await writeFile(join(dir, 'Base.sol'), 'contract Base {}')
		await writeFile(file, code)

		const imports = await resolveImportsJs(file, code)
		const modules = await moduleFactoryJs(file, code)
		console.log('Direct imports:', imports.map((item) => item.original))
		console.log('Modules:', Object.keys(modules).length)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}

run().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
