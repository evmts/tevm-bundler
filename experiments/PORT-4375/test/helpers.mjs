import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'

const need = (name) => {
	const value = process.env[name]
	if (!value) throw new Error(`Set ${name}. \`setup.sh\` writes an env.sh with every variable.`)
	return value
}
export const tevmcPath = need('TEVMC')
export const solcPath = need('TEVMC_SOLC')
/** A copy of `fixture/` with its dependencies installed. */
export const project = realpathSync(need('PORT_PROJECT'))
/** `packages/` of a built copy of this workspace. */
export const packages = need('PORT_PACKAGES')
export const scratch = need('PORT_SCRATCH')

export const newDirectory = (name) => mkdtempSync(join(scratch, `${name}-`))

/** Copies the project without its dependencies and links them, so tests can edit sources freely. */
export const copyProject = (name) => {
	const directory = newDirectory(name)
	cpSync(project, directory, {
		recursive: true,
		preserveTimestamps: true,
		filter: (source) => !/\/(\.tevm|out|node_modules)$/.test(source) && !/\.sol\.(ts|mjs|cjs|d\.ts)$/.test(source),
	})
	symlinkSync(join(project, 'node_modules'), join(directory, 'node_modules'))
	return directory
}

export const tevmc = (args, { input, env = {}, cwd } = {}) => {
	const { status, stdout, stderr, error } = spawnSync(tevmcPath, args, {
		input,
		cwd,
		encoding: 'utf8',
		maxBuffer: 1 << 30,
		env: { TEVMC_SOLC: solcPath, ...env },
	})
	if (error) throw error
	const stats = stderr.split('\n').find((line) => line.startsWith('{"solc"'))
	return { status, stdout, stderr, stats: stats && JSON.parse(stats) }
}

export const load = (request, args = []) => {
	const result = tevmc(['load', '--quiet', '--no-cache', ...args], { input: JSON.stringify(request) })
	if (result.status !== 0) throw new Error(result.stderr)
	return JSON.parse(result.stdout)
}
