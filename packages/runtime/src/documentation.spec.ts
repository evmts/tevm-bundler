import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import { expect, it } from 'vitest'
import { generateTevmBody } from './generateTevmBody.js'
import type { ModuleType } from './types.js'

const comments = (docs: Record<string, unknown>, mode: ModuleType = 'mjs', code = true) => {
	const artifacts = Object.fromEntries(
		Object.entries(docs).map(([name, userdoc]) => [name, { abi: [], userdoc }]),
	) as unknown as Artifacts
	const output = runSync(generateTevmBody(artifacts, mode, code))
	return Array.from(output.matchAll(/\/\*\*[\s\S]*?\*\//g), (match) => match[0])
}
const doc = (userdoc: unknown, mode: ModuleType = 'mjs', code = true) =>
	comments({ Vault: userdoc }, mode, code)[0] ?? ''
it('uses plain notice text at runtime and an explicit notice tag in declarations', () => {
	const details = { notice: 'Stores items' }
	expect(doc(details)).toContain(' * Stores items\n')
	expect(doc(details, 'dts')).toContain(' * @notice Stores items\n')
})
it('method notices follow contract documentation even when supplied first', () => {
	const text = doc({ methods: { 'get()': { notice: 'Reads' } }, notice: 'Storage' })
	expect(text).toContain(' * Storage\n * @property get() Reads')
})
it('retains the original order of overloaded method signatures', () => {
	const text = doc({ methods: { 'read(uint256)': { notice: 'at index' }, 'read()': { notice: 'last' } } })
	expect(text).toContain('@property read(uint256) at index\n * @property read() last')
})
it('preserves bare solc 0.5 constructor notices together with wrapped methods', () => {
	const methods = { constructor: 'Sets the owner', 'owner()': { notice: 'Current owner' } }
	expect(doc({ methods }, 'dts')).toContain('@property constructor Sets the owner\n * @property owner() Current owner')
})
it('legacy and modern constructor documentation have identical generated comments', () => {
	expect(doc({ methods: { constructor: 'Initializes' } })).toBe(
		doc({ methods: { constructor: { notice: 'Initializes' } } }),
	)
})
it('declaration interface mode preserves bare notices even after deployment advice', () => {
	expect(doc({ methods: { constructor: 'Starts empty' } }, 'dts', false)).toContain(
		'@property constructor Starts empty',
	)
})
it('mixed line endings are normalized without discarded blank lines', () => {
	expect(doc({ notice: 'A\r\n\r\nB\nC' })).toContain(' * A\n * \n * B\n * C')
})
it('indentation in multiline method examples survives comment formatting', () => {
	const text = doc({ methods: { 'run()': { notice: 'Example\n  run()\n    next()' } } }, 'cjs')
	expect(text).toContain('@property run() Example\n *   run()\n *     next()')
})
it('declaration property descriptions are separated from the next property after multiline text', () => {
	const text = doc({ methods: { 'a()': { notice: 'first\r\ncontinued' }, 'b()': { notice: 'second' } } }, 'dts')
	expect(text).toContain(' * continued\n * @property b() second')
})
it('Unicode and inline Markdown are unchanged in a method notice', () => {
	const notice = '返却値 **α** — café 🪙'
	expect(doc({ methods: { 'value()': { notice } } }, 'ts')).toContain(notice)
})
it('tuple and array syntax is retained in NatSpec method identifiers', () => {
	const method = 'push((uint256,address)[],bytes32[2])'
	expect(doc({ methods: { [method]: { notice: 'Append' } } })).toContain('@property ' + method + ' Append')
})
it('empty contract notices do not create an empty declaration tag', () => {
	expect(doc({ notice: '' }, 'dts')).not.toContain('@notice')
})
it('an omitted notice on a method stays distinct from a literal undefined string', () => {
	const methods = { 'a()': {}, 'b()': { notice: 'undefined' } }
	expect(doc({ methods })).toContain('@property a() \n * @property b() undefined')
})
it('per-contract notices are never inherited by a sibling without documentation', () => {
	const blocks = comments({ A: { notice: 'First' }, B: undefined, C: { notice: 'Last' } })
	expect(blocks).toHaveLength(3)
	expect(blocks[0]).toContain('First')
	expect(blocks[1]).not.toMatch(/First|Last/)
	expect(blocks[2]).toContain('Last')
})
it('a reserved export retains its public name in declaration documentation', () => {
	const [block] = comments({ default: { notice: 'Primary' } }, 'dts')
	expect(block).toContain('default Contract')
	expect(block).not.toContain('_tevm_default')
})
it('only explicitly interface-mode declarations suggest switching to a script', () => {
	expect(doc({}, 'dts', false)).toContain('.s.sol')
	expect(doc({}, 'dts', true)).not.toContain('.s.sol')
})
it('each generated contract has exactly one contract documentation link', () => {
	const blocks = comments({ A: { notice: 'Alpha' }, B: {}, C: { methods: { 'c()': 'Hello' } } }, 'ts')
	expect(blocks.map((block) => block.match(/@see \[contract docs\]/g)?.length)).toEqual([1, 1, 1])
})
it('all executable formats present the same method documentation', () => {
	const details = { notice: 'Entry', methods: { 'work()': { notice: 'Updates\ncurrent value' } } }
	const runtime = doc(details)
	expect(doc(details, 'ts')).toBe(runtime)
	expect(doc(details, 'cjs')).toBe(runtime)
})
