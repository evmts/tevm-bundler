// Stands in for the `solc` npm package: same `version()` and `compile()`, backed by the static solc.
// `compile` must answer at once, so an input it has not seen is thrown back as NeedsSolc. The caller
// runs solc without blocking, up to one process per CPU, and asks again.
import { spawn, spawnSync } from 'node:child_process'
import { availableParallelism } from 'node:os'

const bin = process.env.TEVMC_SOLC

export class NeedsSolc extends Error {
	constructor(input) {
		super('solc has not run for this input yet')
		this.input = input
	}
}

const answers = new Map()
const queue = []
let free = availableParallelism()

const start = () => {
	if (free === 0 || queue.length === 0) return
	free--
	const { input, resolve, reject } = queue.shift()
	const child = spawn(bin, ['--standard-json'], { stdio: ['pipe', 'pipe', 'inherit'] })
	const chunks = []
	child.on('error', reject)
	child.stdin.on('error', () => {})
	child.stdout.on('data', (chunk) => chunks.push(chunk))
	child.on('close', (status) => {
		free++
		start()
		if (status === 0) resolve(Buffer.concat(chunks).toString('utf8'))
		else reject(new Error(`solc exited with ${status}`))
	})
	// Ask for the entry file only. It is the first source in the pipeline's input.
	const request = JSON.parse(input)
	const entry = Object.keys(request.sources)[0]
	request.settings.outputSelection = { [entry]: request.settings.outputSelection['*'] }
	child.stdin.end(JSON.stringify(request))
}

/** Calls `attempt` again once solc has answered the input it stopped at. */
export const withSolc = async (attempt) => {
	try {
		return await attempt()
	} catch (error) {
		if (!(error instanceof NeedsSolc)) throw error
		const answer = await new Promise((resolve, reject) => {
			queue.push({ input: error.input, resolve, reject })
			start()
		})
		answers.set(error.input, answer)
		return attempt()
	}
}

let version
export default {
	version: () => (version ??= spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.match(/Version: (\S+)/)[1]),
	compile: (input) => {
		const answer = answers.get(input)
		if (answer === undefined) throw new NeedsSolc(input)
		answers.delete(input)
		return answer
	},
}
