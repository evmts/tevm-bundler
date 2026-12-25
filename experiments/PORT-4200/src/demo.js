/** Builds one contract in two directories, as today and sealed, and prints what each machine would deploy. */
import { join } from 'node:path'
import { sealed, today } from './arms.js'
import { rebuildFromRepository } from './checks.js'
import { freshDir, solidityFiles, vaultProject, write } from './fixtures.js'

const laptop = vaultProject(freshDir('laptop'))
const ci = vaultProject(write(join(freshDir('ci'), 'runner/work'), { '.keep': '' }))
for (const arm of [today, sealed]) {
	console.log(`\n${arm.name}`)
	for (const [where, project] of Object.entries({ laptop, ci })) {
		const { output, entry } = arm.build(project)
		const { evm, metadata } = output.contracts[entry].Vault
		const { missing } = rebuildFromRepository(metadata, solidityFiles(project.root))
		console.log(
			`  ${where.padEnd(7)} metadata hash …${evm.bytecode.object.slice(-46, -22)}  sources missing from repo: ${missing.length}`,
		)
	}
}
