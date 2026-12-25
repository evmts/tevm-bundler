/**
 * Files that today's pipeline refuses because their pragma names another compiler release. The oracle is the official
 * compiler that the pragma asks for, so this checks that the engine needs no compiler of the matching version.
 *
 *   node test/pinned-compilers.mjs --solcs <dir with solc-X.Y.Z> --corpus <node_modules> --keccak <module> pkg...
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createImporter, resolveSpecifier } from '../js/index.mjs'
import { loadSelector, solidityFiles, TEST_CODE } from '../js/support.mjs'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		solcs: { type: 'string' },
		corpus: { type: 'string' },
		keccak: { type: 'string' },
		remap: { type: 'string', default: '{}' },
	},
})
const selector = await loadSelector(values.keccak)
const versions = readdirSync(values.solcs)
	.map((name) => /^solc-(\d+)\.(\d+)\.(\d+)$/.exec(name)?.slice(1).map(Number))
	.filter(Boolean)
	.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const allows = (pragma, version) =>
	pragma.split('||').some((alternative) =>
		[...alternative.matchAll(/(>=|<=|>|<|=|\^|~)?\s*(\d+)\.(\d+)(?:\.(\d+))?/g)].every(
			([, op = '=', x, y, z = '0']) => {
				const c = cmp(version, [+x, +y, +z])
				if (op === '^') return c >= 0 && version[0] === +x && version[1] === +y
				if (op === '~') return c >= 0 && version[0] === +x && version[1] === +y
				return { '=': c === 0, '>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0 }[op]
			},
		),
	)

const remappings = JSON.parse(values.remap)
const total = { equal: 0, different: 0, declined: 0, noCompiler: 0, compilerError: 0, noContracts: 0 }
const used = {}
for (const name of positionals)
	for (const file of solidityFiles(path.join(values.corpus, name), TEST_CODE)) {
		const importer = createImporter({ selector, remappings })
		let result
		try {
			result = importer.generate(file, 'artifacts')
		} catch (error) {
			if (/no contracts in/.test(error.message)) total.noContracts++
			else {
				total.declined++
				console.log('declined', path.relative(values.corpus, file), error.message.slice(0, 160))
			}
			continue
		}
		const texts = new Map(result.files.map((f) => [f, readFileSync(f, 'utf8')]))
		const pragmas = [...texts.values()].flatMap((t) =>
			[...t.matchAll(/^\s*pragma\s+solidity\s+([^;]+);/gm)].map((m) => m[1]),
		)
		const version = versions.find((v) => pragmas.every((p) => allows(p, v)))
		if (!version) {
			total.noCompiler++
			continue
		}
		const maps = new Set()
		for (const [f, t] of texts)
			for (const [, spec] of t.matchAll(/^\s*import\b[^'";]*['"]([^'"]+)['"]/gm))
				if (!spec.startsWith('.')) maps.add(`${f}:${spec}=${resolveSpecifier(f, spec, remappings)}`)
		const input = {
			language: 'Solidity',
			sources: Object.fromEntries([...texts].map(([f, content]) => [f, { content }])),
			settings: { remappings: [...maps], outputSelection: { [file]: { '*': ['abi'] } } },
		}
		const v = version.join('.')
		const run = spawnSync(path.join(values.solcs, `solc-${v}`), ['--standard-json'], {
			input: JSON.stringify(input),
			maxBuffer: 1 << 30,
		})
		const output = JSON.parse(run.stdout.toString())
		const contracts = output.contracts?.[file]
		if (!contracts || output.errors?.some((e) => e.severity === 'error')) {
			total.compilerError++
			console.log(
				'compiler error',
				v,
				path.relative(values.corpus, file),
				output.errors?.find((e) => e.severity === 'error')?.message?.slice(0, 120),
			)
			continue
		}
		used[v] = (used[v] ?? 0) + 1
		const plain = (abi) => JSON.stringify(abi.map(({ constant, payable, ...item }) => item))
		const want = Object.entries(contracts)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([n, c]) => [n, plain(c.abi)])
		const got = Object.entries(JSON.parse(result.code)).map(([n, c]) => [n, plain(c.abi)])
		if (JSON.stringify(want) === JSON.stringify(got)) total.equal++
		else {
			total.different++
			const i = want.findIndex(([n, abi], k) => got[k]?.[0] !== n || got[k][1] !== abi)
			const a = JSON.parse(want[i][1]).map((x) => JSON.stringify(x))
			const b = JSON.parse(got[i][1]).map((x) => JSON.stringify(x))
			console.log(
				'different',
				v,
				path.relative(values.corpus, file),
				want[i][0],
				'\n  compiler:',
				a
					.filter((x) => !b.includes(x))
					.join(' ')
					.slice(0, 300),
				'\n  native:  ',
				b
					.filter((x) => !a.includes(x))
					.join(' ')
					.slice(0, 300),
				a.length,
				b.length,
			)
		}
	}
console.log(JSON.stringify({ ...total, used }))
process.exitCode = total.different ? 1 : 0
