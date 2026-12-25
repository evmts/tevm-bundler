// Random programs that stress name lookup, overloads, inheritance and reachability.
//   SOLC=<native solc> node fuzz.mjs [COUNT] [SEED]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createSolface } from '../js/index.mjs'

const TYPES = [
	'uint256',
	'uint8',
	'int256',
	'address',
	'bool',
	'bytes32',
	'bytes4',
	'string memory',
	'bytes memory',
	'S memory',
	'En',
	'U',
	'uint8[] memory',
	'uint256[2] memory',
	'I',
]
const VALUES = {
	uint256: [
		'1',
		'256',
		'uint256(7)',
		'2 ** 9',
		'block.timestamp',
		's.a',
		'uint256(x)',
		'type(uint8).max',
		"uint256(bytes32('a'))",
		'ar.length',
	],
	uint8: ['1', 'uint8(3)', 'U.unwrap(u)', 'uint8(en)', '200 + 55'],
	int256: ['1', '-1', 'int256(5)', '-int256(2)'],
	address: [
		'msg.sender',
		'address(this)',
		'address(0)',
		'0x00000000219ab540356cBB839Cbe05303d7705Fa',
		'address(i)',
		'payable(msg.sender)',
	],
	bool: ['true', '1 < 2', '!false', 'msg.sender == address(0)'],
	bytes32: ['0x0', 'bytes32(uint256(1))', "'abc'", 'keccak256("a")', 'blockhash(1)'],
	bytes4: ['0x01020304', 'msg.sig', 'bytes4(keccak256("a"))', 'I.ext.selector', "'ab'"],
	'string memory': ['"abc"', 'string(b)', 'string.concat("a", "b")', "unicode'é'"],
	'bytes memory': ['hex"00"', 'msg.data', 'abi.encode(1)', 'bytes("q")', '"raw"'],
	'S memory': ['S(1, true)', 's', 'S({b: false, a: 2})'],
	En: ['En.A', 'en', 'En(1)'],
	U: ['U.wrap(1)', 'u'],
	'uint8[] memory': ['new uint8[](2)', 'ar'],
	'uint256[2] memory': ['[uint256(1), 2]', 'fx'],
	I: ['I(address(this))', 'i'],
}

/** A generator of numbers below n with a fixed seed. */
export const random = (seed) => (n) => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) % n
}

export const program = (seed) => {
	const r = random(seed)
	const pick = (list) => list[r(list.length)]
	const some = (n, f) => Array.from({ length: r(n + 1) }, (_, i) => f(i))
	const value = (t) => pick(VALUES[t])
	const params = () => some(2, () => pick(TYPES.slice(0, r(3) ? 4 : TYPES.length)))
	const typed = (ps) => ps.map((t, i) => (r(3) ? `${t} p${i}` : t)).join(', ')
	const plain = (ps) => ps.map((t) => t.replace(' memory', '') + (r(2) ? ` n${r(1000)}` : '')).join(', ')
	const signals = Object.fromEntries(['E0', 'E1', 'E2', 'E3', 'V0', 'V1', 'V2'].map((n) => [n, params()]))
	const declare = (n) => `${n[0] === 'E' ? 'error' : 'event'} ${n}(${plain(signals[n])});`
	const scopeOf = {} // signal -> where it is declared
	for (const n of Object.keys(signals)) scopeOf[n] = pick(['', 'L0', 'I', 'C0'])
	const raise = () => {
		const n = pick(Object.keys(signals))
		const q = scopeOf[n] && (scopeOf[n] !== 'C0' || r(2)) ? `${scopeOf[n]}.${n}` : n
		const args = signals[n].map(value).join(', ')
		if (n[0] === 'V') return `emit ${q}(${args});`
		return pick([
			`revert ${q}(${args});`,
			`require(${value('bool')}, ${q}(${args}));`,
			`bytes4 q${r(1e6)} = ${q}.selector;`,
		])
	}
	const pool = [] // callable names with parameters
	const call = () => {
		if (!pool.length) return raise()
		const f = pick(pool)
		const ps = r(6) ? f.params : params()
		const args = ps.map(value)
		if (f.lib && ps.length && r(2))
			return `${pick([args[0], ps[0].startsWith('uint256') && ps[0] === 'uint256' ? 'x' : args[0]])}.${f.name}(${args.slice(1).join(', ')});`
		return `${f.lib && r(8) ? `${f.lib}.` : ''}${f.name}(${args.join(', ')});`
	}
	let supers = []
	// A line that starts with a tab holds one statement that can be removed on its own.
	const line = (text) => `\n\t${text}\n`
	const statement = (d = 0, wrapped = false) => {
		switch (r(d > 2 ? 5 : wrapped ? 11 : 12)) {
			case 0:
			case 1:
				return line(raise())
			case 2:
			case 3:
			case 4:
				return line(call())
			case 5:
				return `if (${value('bool')}) { ${block(d + 1, wrapped)} } else { ${statement(d + 1, wrapped)} }`
			case 6:
				return `for (uint256 k = 0; k < 2; k++) { ${block(d + 1, wrapped)} }`
			case 7:
				return `{ ${line(`${pick(TYPES)} ${pick(['z', 'x', 'g0', 'f1'])};`)} ${block(d + 1, wrapped)} }`
			case 8: {
				if (!supers.length) return line(call())
				const f = pick(supers)
				return line(`super.${f.name}(${f.params.map(value).join(', ')});`)
			}
			case 9: {
				const f = pick(pool.length ? pool : [{ name: 'none', params: [] }])
				const n = `fp${r(1e6)}`
				return line(
					`function(${f.params.join(', ')}) internal ${n} = ${f.lib ? `${f.lib}.` : ''}${f.name}; ${r(2) ? `${n}(${f.params.map(value).join(', ')});` : ''}`,
				)
			}
			case 10:
				return `try i.ext(${value('uint256')}) returns (uint256 e) { ${block(d + 1, wrapped)} } catch { ${block(d + 1, wrapped)} }`
			default:
				return `{ unchecked { ${block(d + 1, true)} } }`
		}
	}
	const block = (d, wrapped) => some(2, () => statement(d, wrapped)).join(' ')
	const locals = 'uint256 x;  uint8[] memory ar; bytes memory b; uint256[2] memory fx; S memory s; En en; U u; I i; '
	const body = () => `{ ${locals}${some(3, () => statement()).join(' ')} }`
	const doc = () =>
		r(4)
			? ''
			: pick([
					`/// n${r(100)}\n`,
					`/// @notice a${r(9)}\n/// @dev d\n`,
					`/** @notice b\n *  c${r(9)}\n */\n`,
					'/// @dev only\n',
				])

	let out = `pragma solidity ^0.8.26;\nstruct S { uint256 a; bool b; }\nenum En { A, B }\ntype U is uint8;\n`
	const inside = (where) =>
		Object.keys(signals)
			.filter((n) => scopeOf[n] === where)
			.map((n) => doc() + declare(n))
			.join('\n')
	out += `${inside('')}\ninterface I {\n${inside('I')}\nfunction ext(uint256) external returns (uint256);\n}\n`
	const seen = new Set()
	const fresh = (name, ps) => {
		const k = `${name}(${ps})`
		return seen.has(k) ? false : seen.add(k)
	}
	const free = some(3, () => ({ name: pick(['g0', 'g1']), params: params() })).filter((f) => fresh(f.name, f.params))
	const lib = [0, 1].map((l) =>
		some(4, () => ({ name: pick(['g0', 'h0', 'h1', 'f0']), params: params(), lib: `L${l}` })).filter((f) =>
			fresh(`L${l}.${f.name}`, f.params),
		),
	)
	for (const f of free) out += `function ${f.name}(${typed(f.params)}) ${body()}\n`
	pool.push(...free, ...lib[0], ...lib[1])
	const usings = () =>
		some(2, () => pick([`using L${r(2)} for ${pick(TYPES).replace(' memory', '')};`, `using L${r(2)} for *;`])).join(
			' ',
		)
	lib.forEach((fs, l) => {
		out += `library L${l} {\n${inside(`L${l}`)}\n${usings()}\n${fs.map((f) => `${doc()}function ${f.name}(${typed(f.params)}) ${pick(['internal', 'internal', 'public', 'private'])} ${body()}`).join('\n')}\n}\n`
	})
	/** contract -> { bases, own: Map(signature -> f) } */
	const made = []
	for (let c = 0; c < 4; c++) {
		const bases = [...new Set(some(2, () => r(c || 1)))].filter((b) => b < c).sort((a, b) => a - b)
		const chain = new Set()
		const visit = (k) => {
			for (const b of made[k].bases) visit(b)
			chain.add(k)
		}
		bases.forEach(visit)
		const above = [...chain].flatMap((k) => made[k].own)
		supers = above
		const own = some(3, () =>
			above.length && r(2) ? pick(above) : { name: pick(['f0', 'f1', 'f2']), params: params() },
		).filter((f) => fresh(`C${c}.${f.name}`, f.params))
		const exposed = (k, key) =>
			made[k].own.some((f) => key === `${f.name}(${f.params})`) ? [k] : made[k].bases.flatMap((b) => exposed(b, key))
		made.push({ bases, own: own.map((f) => ({ name: f.name, params: f.params })) })
		const saved = pool.length
		pool.push(...above, ...own.map((f) => ({ name: f.name, params: f.params })))
		const modifier = `modifier m${c}(uint256 v) { ${locals} ${line(pick([raise, call])())} _; }`
		const text = own.map((f) => {
			const key = `${f.name}(${f.params})`
			const from = [...new Set(bases.flatMap((b) => exposed(b, key)))]
			const over = from.length
				? from.length > 1
					? `override(${from.map((k) => `C${k}`).join(', ')})`
					: 'override'
				: ''
			const visible = key.length % 2 ? 'public' : 'internal'
			return `${doc()}function ${f.name}(${typed(f.params)}) ${visible} virtual ${over} ${r(4) ? '' : `m${c}(${r(9)})`} ${body()}`
		})
		const has = r(2)
		made[c].argument = has && r(2)
		const ctor = !has
			? ''
			: `${doc()}constructor(${made[c].argument ? 'uint256 w' : ''}) ${pick(['', 'payable'])} ${body()}`
		const extra = [
			r(3)
				? ''
				: `uint256 v${c} = hook${c}(); function hook${c}() private returns (uint256) { ${locals} ${line(raise())} }`,
			r(3) ? '' : `${doc()}mapping(address who => S) public m${c}x;`,
			chain.size || r(3) ? '' : `receive() external payable ${body()}`,
		]
		out += `${doc()}${r(3) ? '' : 'abstract '}contract C${c}${bases.length ? ` is ${bases.map((b) => `C${b}${made[b].argument ? '(3)' : ''}`).join(', ')}` : ''} {\n${inside(`C${c}`)}\n${usings()}\n${modifier}\n${extra.join('\n')}\n${ctor}\n${text.join('\n')}\n}\n`
		pool.length = saved
	}
	return out
}

const compile = (path, content) =>
	new Promise((resolve) => {
		const child = spawn(process.env.SOLC, ['--standard-json'], { stdio: ['pipe', 'pipe', 'ignore'] })
		let text = ''
		child.stdout.on('data', (d) => (text += d))
		child.on('close', () => resolve(JSON.parse(text)))
		child.stdin.end(
			JSON.stringify({
				language: 'Solidity',
				sources: { [path]: { content } },
				settings: { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } },
			}),
		)
	})

/** Generates `count` programs and counts agreement with the compiler. */
export const fuzz = async (count, seed, { corrupt = (/** @type {string} */ code) => code } = {}) => {
	const tally = { valid: 0, equal: 0, undecided: 0, wrong: 0, invalid: 0 }
	const wrong = []
	const why = {}
	const wasm = fs.readFileSync(process.env.WASM ?? new URL('../solface.wasm', import.meta.url))
	let source = ''
	const solface = createSolface(wasm, { readFile: () => source, stamp: () => source })
	let next = 0
	const job = async () => {
		while (next < count) {
			const n = seed + next++
			let text = program(n)
			let output
			let errors
			// Removes statements that do not compile, until the rest does.
			for (;;) {
				output = await compile('/f.sol', text)
				errors = (output.errors ?? []).filter((e) => e.severity === 'error')
				const bytes = Buffer.from(text)
				const lines = new Set(
					errors.map(
						(e) =>
							bytes
								.subarray(0, e.sourceLocation?.start ?? 0)
								.toString()
								.split('\n').length - 1,
					),
				)
				const kept = text
					.split('\n')
					.filter((l, i) => !(l[0] === '\t' && lines.has(i)))
					.join('\n')
				if (!errors.length || kept === text) break
				text = kept
			}
			if (errors.length) {
				tally.invalid++
				const k = errors[0].message.slice(0, 70)
				why[k] = (why[k] ?? 0) + 1
				continue
			}
			tally.valid++
			source = text
			const result = solface.generate(['/f.sol'], { format: 'json' })['/f.sol']
			if (result.code === undefined) {
				tally.undecided++
				const k = `undecided: ${result.reason.replace(/`.*`/, '`..`')}`
				why[k] = (why[k] ?? 0) + 1
			} else if (corrupt(result.code) === JSON.stringify(output.contracts['/f.sol'])) tally.equal++
			else {
				tally.wrong++
				wrong.push(n)
			}
		}
	}
	await Promise.all(Array.from({ length: 4 }, job))
	return { ...tally, seeds: wrong, why }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const result = await fuzz(+(process.argv[2] ?? 300), +(process.argv[3] ?? 1))
	console.log(JSON.stringify(result, null, 1))
	process.exitCode = result.wrong ? 1 : 0
}
