import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createProject, entrySource, sol } from '../test/helpers.mjs'

const runs = Number(process.env.RUNS ?? 5)
const edits = Number(process.env.EDITS ?? 5)
if (![runs, edits].every((value) => Number.isSafeInteger(value) && value > 0)) {
	throw new Error('RUNS and EDITS must be positive integers')
}
const arms = ['maintained', 'separate', 'live', 'live, 3 workers']

const bases = [
	['ERC20', 'token/ERC20/ERC20.sol', 'ERC20("N","N")'],
	['ERC721', 'token/ERC721/ERC721.sol', 'ERC721("N","N")'],
	['ERC1155', 'token/ERC1155/ERC1155.sol', 'ERC1155("N")'],
]
const project = (/** @type {number} */ count) => {
	const files = {
		'c/Shared.sol': sol('abstract contract Shared { function shared() external pure returns (uint256) { return 1; } }'),
		'c/Leaf.s.sol': sol(`import "./Shared.sol";
contract Leaf is Shared { function leaf() external pure returns (uint256) { return 1; } }`),
	}
	for (let i = 0; i < count; i++) {
		const [name, path, parent] = bases[i % bases.length]
		// One in four imports asks for bytecode, which is what costs solc the most.
		files[`c/C${i}${i % 4 === 0 ? '.s' : ''}.sol`] =
			sol(`import {${name}} from "@openzeppelin/contracts/${path}"; import "./Shared.sol";
contract C${i} is ${name}, Shared { constructor() ${parent} {} function f${i}(uint256 a) external pure returns (uint256) { return a + ${i}; } }`)
	}
	const paths = Object.keys(files).filter((name) => name !== 'c/Shared.sol')
	return { ...files, 'src/app.js': entrySource(paths.map((name) => `../${name}`)) }
}

const scenario = fileURLToPath(new URL('./scenario.mjs', import.meta.url))
const run = (arm, root, count) => {
	const output = execFileSync(process.execPath, [scenario, arm, root, String(count)], {
		encoding: 'utf8',
		timeout: 300_000,
		maxBuffer: 2 ** 28,
	})
	return JSON.parse(output.trim().split('\n').at(-1))
}
const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b)
	const middle = sorted.length >> 1
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const show = (values) =>
	`${median(values).toFixed(0)} [${Math.min(...values).toFixed(0)}-${Math.max(...values).toFixed(0)}]`

console.log(`node ${process.version}, ${cpus().length} x ${cpus()[0].model}, ${runs} runs, ${edits} edits per run`)
for (const count of (process.env.SIZES ?? '0,8,40').split(',').map(Number)) {
	const data = Object.fromEntries(arms.map((arm) => [arm, { cold: [], warm: [] }]))
	let identical = 0
	for (let i = 0; i < runs; i++) {
		// Bytecode embeds a hash of absolute source paths, so arms must share one directory to be comparable.
		const root = createProject(project(count))
		const hashes = new Set()
		// Rotate the order so no arm always runs first.
		for (const arm of arms.map((_, k) => arms[(k + i) % arms.length])) {
			const cold = run(arm, root, 0)
			const warm = run(arm, root, edits)
			data[arm].cold.push(cold)
			data[arm].warm.push(warm)
			for (const hash of [cold.hash, warm.hash, warm.finalHash]) hashes.add(hash)
		}
		if (hashes.size !== 1) throw new Error(`Bundle mismatch in run ${i + 1} for ${count + 1} imports`)
		identical++
	}
	console.log(
		`\n${count + 1} Solidity imports, ms as median [min-max], all arms byte-identical in ${identical}/${runs} runs`,
	)
	console.table(
		Object.fromEntries(
			arms.map((arm) => {
				const { cold, warm } = data[arm]
				return [
					arm,
					{
						'cold start': show(cold.map((r) => r.ready)),
						'warm start': show(warm.map((r) => r.ready)),
						'edit one contract': show(warm.flatMap((r) => r.leaf)),
						'edit shared file': show(warm.flatMap((r) => r.shared)),
						'nothing changed': show(warm.map((r) => r.unchanged)),
						'longest stall, cold': show(cold.map((r) => r.stall)),
						'RSS MB': show(warm.map((r) => r.rssMb)),
					},
				]
			}),
		),
	)
}
