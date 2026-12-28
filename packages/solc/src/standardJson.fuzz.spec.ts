import { beforeAll, expect, it } from 'vitest'
import { type Solc, solcCompile } from './index.js'
import { artifact, file, input, local, source } from './testing-utils.local.js'

let compiler: Solc
beforeAll(async () => {
	compiler = await local()
})
const seed = Number(process.env['TEST_SEED'] ?? 20261227) >>> 0
type PickInt = (max: number) => number
const samples = (stream: number, check: (pick: PickInt) => void) => () => {
	let state = (seed + stream) >>> 0
	const pick = (max: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * max)
	}
	for (let i = 0; i < 12; i++) {
		try {
			check(pick)
		} catch (cause) {
			throw new Error(`TEST_SEED=${seed} stream=${stream} sample=${i}`, { cause })
		}
	}
}
const types = ['uint8', 'uint32', 'uint256', 'int128', 'bytes4', 'bool', 'address']
const rows = (pick: PickInt) =>
	Array.from({ length: 1 + pick(6) }, (_, i) => ({ name: `field${i}x${pick(99)}`, type: types[pick(types.length)]! }))
it(
	'generated public state variables have matching typed getters regardless of emission order',
	samples(1, (pick) => {
		const fields = rows(pick)
		const body = `contract Entry {${fields.map((f) => `${f.type} public ${f.name};`).join(' ')}}`
		const getters = artifact(compiler.compile(input(body))).abi
		expect(getters).toHaveLength(fields.length)
		for (const field of fields)
			expect(getters).toContainEqual(
				expect.objectContaining({
					name: field.name,
					type: 'function',
					inputs: [],
					outputs: [expect.objectContaining({ type: field.type })],
				}),
			)
	}),
)
it(
	'tuple fields remain in declaration order with their source names',
	samples(2, (pick) => {
		const fields = rows(pick)
		const body = `contract Entry {struct Data {${fields.map((f) => `${f.type} ${f.name};`).join(' ')}} function stage(Data calldata data) external {} }`
		expect(artifact(compiler.compile(input(body))).abi).toMatchObject([
			{ inputs: [{ name: 'data', type: 'tuple', components: fields }] },
		])
	}),
)
it(
	'generated event indexing patterns stay aligned with their parameter names',
	samples(3, (pick) => {
		const fields = rows(pick).map((field, i) => ({ ...field, indexed: i < 3 && pick(2) === 1 }))
		const body = `contract Entry { event Batch(${fields.map((f) => f.type + (f.indexed ? ' indexed ' : ' ') + f.name).join(',')}); }`
		expect(artifact(compiler.compile(input(body))).abi).toMatchObject([{ type: 'event', inputs: fields }])
	}),
)
it(
	'generated packed storage layouts follow slot boundaries across the complete row',
	samples(4, (pick) => {
		const widths = Array.from({ length: 2 + pick(9) }, () => 1 + pick(32))
		const body = `contract Entry {${widths.map((w, i) => `uint${w * 8} value${i};`).join(' ')}}`
		const result = artifact(compiler.compile(input(body, { '*': { '*': ['storageLayout'] } })))
		let bytes = 0
		const expected = widths.map((width, i) => {
			if ((bytes % 32) + width > 32) bytes += 32 - (bytes % 32)
			const row = { label: `value${i}`, slot: String(Math.floor(bytes / 32)), offset: bytes % 32 }
			bytes += width
			return row
		})
		expect(result.storageLayout.storage).toMatchObject(expected)
	}),
)
it(
	'the direct helper and raw adapter preserve a generated source unit id and full ABI',
	samples(5, (pick) => {
		const label = `Item${pick(10000)}`
		const path = `pkg ${pick(12)}/${label}.sol`
		const request = input('')
		request.sources = { [path]: { content: source(`contract ${label} { bool public ready; }`) } }
		const result = solcCompile(compiler, request)
		expect(artifact(result, label, path).abi).toMatchObject([{ name: 'ready' }])
		expect(JSON.parse(compiler.compile(JSON.stringify(request)))).toEqual(result)
	}),
)
it(
	'generated remappings preserve both callback paths and imported members',
	samples(6, (pick) => {
		const name = `Base${pick(999)}`
		const target = `vendor${pick(999)}/`
		const request = input(`import "pkg/${name}.sol"; contract Entry is ${name} {}`, undefined, {
			remappings: [`pkg/=${target}`],
		})
		const seen: string[] = []
		const result = compiler.compile(request, {
			import: (path) => {
				seen.push(path)
				return { contents: source(`contract ${name} { uint public available; }`) }
			},
		})
		expect(seen).toEqual([`${target + name}.sol`])
		expect(artifact(result).abi).toMatchObject([{ name: 'available' }])
	}),
)
it(
	'a generated type diagnostic identifies the unresolved source spelling after arbitrary whitespace',
	samples(7, (pick) => {
		const name = `Missing${pick(10000)}`
		const body = `contract Entry {${' \n'.repeat(pick(7))}${name} data; }`
		const location = compiler.compile(input(body)).errors!.find((e) => e.severity === 'error')!.sourceLocation!
		expect(location.file).toBe(file)
		expect(source(body).slice(location.start, location.end)).toBe(name)
	}),
)
it(
	'generated literal metadata round-trips Unicode comments and identifier text',
	samples(8, (pick) => {
		const text = Array.from({ length: 1 + pick(20) }, () => ['λ', 'A', '🌻', '字', '"', ' '][pick(6)]).join('')
		const body = `// ${text}\ncontract Entry {}`
		const result = artifact(
			compiler.compile(input(body, { '*': { '*': ['metadata'] } }, { metadata: { useLiteralContent: true } })),
		)
		expect(JSON.parse(result.metadata).sources[file].content).toBe(source(body))
	}),
)
