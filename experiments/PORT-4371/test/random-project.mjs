/** Seeded generator of solc outputs, weighted towards the inputs that are easy to get wrong. */
export const randomProject = (seed, moduleCount) => {
	let state = seed >>> 0
	const random = () => {
		// mulberry32
		state = (state + 0x6d2b79f5) >>> 0
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
	}
	const int = (limit) => Math.floor(random() * limit)
	const pick = (values) => values[int(values.length)]
	const chance = (probability) => random() < probability
	const times = (count, make) => Array.from({ length: count }, (_, index) => make(index))

	const contractNames = [
		...['Token', 'Vault', 'A', '_A', 'A$', '$', '_', 'Contract', '_ContractType', 'createContract', 'artifacts'],
		...['class', 'await', 'eval', 'package', 'arguments', '__proto__', 'constructor', 'toString', 'Tevm$636c617373'],
	]
	const identifiers = ['a', 'b', 'value', 'owner', '_x', '$y', 'from', 'type', 'constructor', '__proto__', 'x1']
	const types = ['uint256', 'address', 'bytes', 'bytes32[]', 'string', 'bool', 'int8[3][]', 'uint256[2]', 'Lib.Kind']

	const param = (depth = 0, isEvent = false) => {
		const isTuple = depth < 4 && chance(0.25)
		const members = {
			...(isTuple ? { components: times(1 + int(3), () => param(depth + 1)) } : {}),
			...(isEvent ? { indexed: chance(0.5) } : {}),
			...(chance(0.7) ? { internalType: isTuple ? 'struct Lib.Item[]' : pick(['uint256', 'contract IERC20']) } : {}),
			name: chance(0.2) ? '' : pick(identifiers),
			type: isTuple ? `tuple${pick(['', '[]', '[2]', '[][3]'])}` : pick(types),
		}
		return members
	}
	const mutability = () => pick(['pure', 'view', 'payable', 'nonpayable'])
	const item = () => {
		const type = pick(['function', 'function', 'function', 'event', 'error'])
		const inputs = times(int(4), () => param(0, type === 'event'))
		const name = pick(identifiers)
		if (type === 'event') return { anonymous: chance(0.15), inputs, name, type }
		if (type === 'error') return { inputs, name, type }
		return { inputs, name, outputs: times(int(3), () => param()), stateMutability: mutability(), type }
	}
	const abi = () => {
		const items = times(int(8), item)
		if (chance(0.5))
			items.push({ inputs: times(int(3), () => param()), stateMutability: mutability(), type: 'constructor' })
		if (chance(0.3)) items.push({ stateMutability: pick(['payable', 'nonpayable']), type: 'fallback' })
		if (chance(0.3)) items.push({ stateMutability: 'payable', type: 'receive' })
		return items.sort(() => random() - 0.5)
	}
	const hex = (digits) => times(digits, () => pick([...'0123456789abcdefABCDEF'])).join('')
	const code = () => {
		const text = chance(0.1) ? hex(2 * (4000 + int(9000))) : hex(2 * int(40))
		const object = pick([
			...[text, text, text, `0x${text}`, '', '0x'],
			// A library placeholder, an odd digit count and odd prefixes. Only the last is deployable.
			...[
				`${text}__$0123456789abcdef0123456789abcdef01$__${text}`,
				`${text}f`,
				`0x0x${text}`,
				`1x${text}`,
				`0X${text}`,
			],
		])
		return { linkReferences: {}, object, opcodes: 'PUSH1 0x80 ', sourceMap: '1:2:3:-:0;;;' }
	}
	const contract = () => ({
		...(chance(0.95) ? { abi: abi() } : {}),
		devdoc: { kind: 'dev', methods: {}, version: 1, details: '\u0001 "quoted" \\ \u{1f600} \ud7ff' },
		...(chance(0.95)
			? {
					evm: {
						...(chance(0.95) ? { bytecode: code() } : {}),
						...(chance(0.95) ? { deployedBytecode: { immutableReferences: {}, ...code() } } : {}),
						methodIdentifiers: { 'f()': '26121ff0' },
					},
				}
			: {}),
		metadata: '',
		userdoc: { kind: 'user', methods: {}, version: 1 },
	})
	const contracts = Object.fromEntries(
		times(moduleCount, (index) => {
			const module = {}
			for (let count = int(5); count > 0; count--) {
				Object.defineProperty(module, pick(contractNames), { value: contract(), enumerable: true, configurable: true })
			}
			return [`src/module-${index}.sol`, module]
		}),
	)
	const sources = {
		'src/module-0.sol': { ast: { nodes: [-0.5e-3, 1e9, null, true, { id: 0, text: '\\"}]' }] }, id: 0 },
	}
	const output = { contracts, errors: [], sources }
	return chance(0.5) ? output : { id: 'build', input: { contracts: 'not these' }, output }
}
