import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { cases, writeTree } from './bench/fixtures.js'
import { createFsHost } from './src/hosts.js'
import { Linker } from './src/linker.js'

/** `node demo.js [project] [entry]`. Without arguments it links a sample with two OpenZeppelin versions. */
const [given, entry = 'src/App.sol'] = process.argv.slice(2)
const root = given ?? mkdtempSync(path.join(tmpdir(), 'port-4153-demo-'))
if (!given) cases.find(({ name }) => name.endsWith('undeclared') && name.startsWith('two libraries'))?.write(root)

const linker = new Linker(createFsHost(root))
const show = () => {
	const start = performance.now()
	const { modules, merged } = linker.linkSync([entry])
	const elapsed = (performance.now() - start).toFixed(2)
	for (const [file, { imports }] of modules) {
		for (const { spec, target, rule, scope } of imports) {
			if (rule !== 'relative')
				console.log(`${file}\n  ${spec}\n  = ${target}  [${rule}, asked ${scope || 'the project'}]`)
		}
	}
	console.log(`${modules.size} files linked, ${merged.size} identical copies merged, ${elapsed} ms\n`)
}
show()
if (!given) {
	console.log('A library is added and imported while the linker keeps running.\n')
	writeTree(root, {
		'lib/fresh/src/Fresh.sol': 'pragma solidity ^0.8.20; contract Fresh {}',
		[entry]: 'pragma solidity ^0.8.20; import "fresh/Fresh.sol"; import "token/Token.sol";',
	})
	linker.changed('lib/fresh')
	linker.changed(entry)
	show()
}
