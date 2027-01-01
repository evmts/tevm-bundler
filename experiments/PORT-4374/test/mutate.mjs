/**
 * Token-level mutations of real sources, judged by upstream solc. When solc still accepts a mutant, the engine must
 * produce the same ABI and userdoc or decline. When solc rejects it, the engine only has to survive.
 *
 *   node test/mutate.mjs --solc <native solc> --corpus <node_modules> --keccak <module> [--runs 2000] [--seed 1] pkg...
 *
 * Set DUMP to a directory to keep the mutants that differ.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createImporter } from '../js/index.mjs'
import { loadSelector, solidityFiles, TEST_CODE } from '../js/support.mjs'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		solc: { type: 'string' },
		corpus: { type: 'string' },
		keccak: { type: 'string' },
		runs: { type: 'string', default: '2000' },
		seed: { type: 'string', default: '1' },
	},
})
const selector = await loadSelector(values.keccak)
let state = Number(values.seed) >>> 0
const random = (n) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0
	return Math.floor((state / 2 ** 32) * n)
}
const pick = (list) => list[random(list.length)]
const files = positionals.flatMap((name) => solidityFiles(path.join(values.corpus, name), TEST_CODE))
const TOKEN =
	/\/\/\/?[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[A-Za-z_$][\w$]*|\d[\w.]*|\s+|[^\s\w]/g
const GROUPS = [
	['public', 'external', 'internal', 'private'],
	['view', 'pure', 'payable', ''],
	['uint256', 'uint', 'int256', 'address', 'bytes32', 'bytes', 'string', 'bool', 'uint8', 'uint8[]', 'uint256[3]'],
	['memory', 'calldata', 'storage'],
	['abstract', ''],
	['virtual', ''],
	['override', ''],
	['indexed', ''],
	['library', 'contract', 'interface'],
	['revert', 'require', ''],
	['///', '//', '/**/'],
	['constant', 'immutable', ''],
]
const mutate = (text) => {
	const tokens = text.match(TOKEN)
	const solid = tokens.map((t, i) => (/^\s/.test(t) ? -1 : i)).filter((i) => i >= 0)
	for (let n = 1 + random(2); n; n--) {
		const i = pick(solid)
		switch (random(7)) {
			case 0: {
				const swappable = solid.filter((k) => GROUPS.some((g) => g.includes(tokens[k])))
				if (!swappable.length) break
				const k = pick(swappable)
				tokens[k] = pick(GROUPS.find((g) => g.includes(tokens[k])))
				break
			}
			case 1:
				tokens[i] = ''
				break
			case 2:
				tokens[i] += ` ${tokens[pick(solid)]}`
				break
			case 3: {
				const k = pick(solid)
				;[tokens[i], tokens[k]] = [tokens[k], tokens[i]]
				break
			}
			case 4: {
				const names = solid.filter((k) => /^[A-Za-z_$]/.test(tokens[k]))
				tokens[pick(names)] = tokens[pick(names)]
				break
			}
			case 5: {
				const comments = solid.filter((k) => tokens[k].startsWith('/'))
				if (!comments.length) break
				const k = pick(comments)
				tokens[k] = pick([
					'',
					'/// note',
					'/** @notice block\n * more */',
					'/// @inheritdoc X',
					'/// @dev only dev',
					'// plain',
					'/*** stars */',
				])
				if (/^\/\//.test(tokens[k])) tokens[k] += '\n'
				break
			}
			case 6: {
				const lines = tokens.join('').split('\n')
				const from = random(lines.length)
				lines.splice(from, random(3), ...(random(2) ? [lines[random(lines.length)]] : []))
				return lines.join('\n')
			}
		}
	}
	return tokens.join('')
}

const count = { accepted: 0, equal: 0, declined: 0, different: 0, engineRejects: 0, bothReject: 0, onlyEngine: 0 }
let slowest = 0
for (let run = 0; run < Number(values.runs); run++) {
	const file = pick(files)
	const original = readFileSync(file, 'utf8')
	const text = mutate(original)
	const importer = createImporter({ selector })
	let native
	const started = performance.now()
	try {
		native = importer.generate(file, 'artifacts', undefined, new Map([[file, text]]))
	} catch (error) {
		native = { error }
	}
	slowest = Math.max(slowest, performance.now() - started)
	let paths = native.files
	if (!paths) {
		try {
			paths = createImporter().generate(file, 'artifacts').files
		} catch {
			continue
		}
	}
	const sources = Object.fromEntries(paths.map((f) => [f, { content: f === file ? text : readFileSync(f, 'utf8') }]))
	const input = {
		language: 'Solidity',
		sources,
		settings: { outputSelection: { [file]: { '*': ['abi', 'userdoc'] } } },
	}
	const run1 = spawnSync(values.solc, ['--standard-json'], { input: JSON.stringify(input), maxBuffer: 1 << 30 })
	const output = JSON.parse(run1.stdout.toString())
	const failed = output.errors?.some((e) => e.severity === 'error')
	if (failed) {
		count[native.error ? 'bothReject' : 'onlyEngine']++
		continue
	}
	count.accepted++
	const contracts = output.contracts?.[file]
	if (native.error) {
		if (!contracts || native.error.code === 'TEVM_DECLINED') count.declined++
		else {
			count.engineRejects++
			console.log('ENGINE REJECTS', path.relative(values.corpus, file), run, native.error.message.slice(0, 200))
		}
		continue
	}
	const want = JSON.stringify(
		Object.entries(contracts)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([n, c]) => [n, c.abi, c.userdoc]),
	)
	const got = JSON.stringify(Object.entries(JSON.parse(native.code)).map(([n, c]) => [n, c.abi, c.userdoc]))
	if (want === got) count.equal++
	else {
		count.different++
		const i = [...want].findIndex((c, k) => c !== got[k])
		console.log(
			'DIFFERENT',
			path.relative(values.corpus, file),
			run,
			'\n  solc:  ',
			want.slice(Math.max(0, i - 150), i + 150),
			'\n  engine:',
			got.slice(Math.max(0, i - 150), i + 150),
		)
		if (process.env.DUMP) writeFileSync(path.join(process.env.DUMP, `mutant-${run}.sol`), text)
	}
}
console.log(JSON.stringify({ seed: values.seed, ...count, slowestMs: Math.round(slowest) }))
process.exitCode = count.different + count.engineRejects ? 1 : 0
