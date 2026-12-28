import { mkdtempDisposableSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { requirejsFileAccessObject as fs, requirejsPluginTevm } from './index.js'
import { amd } from './testing-utils.amd.js'

const project = () => {
	const root = mkdtempDisposableSync(join(tmpdir(), 'requirejs-consumer-'))
	const plugin = requirejsPluginTevm()
	const toUrl = (id: string) => join(root.path, id)
	const write = (id: string, body: string) => fs.writeFileSync(toUrl(id), body)
	const contract = (id: string, body: string) =>
		write(id, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${body}`)
	const load = async (id: string) => {
		const texts: string[] = [],
			errors: Error[] = []
		await plugin.load(id, { toUrl }, { fromText: (text) => texts.push(text), error: (error) => errors.push(error) }, {})
		if (errors.length) throw errors[0]
		if (texts.length !== 1 || texts[0] === undefined) throw new Error('Expected a single AMD module')
		return texts[0]
	}
	const consume = async (id: string) => {
		const definition = amd(await load(id))
		expect(definition.dependencies).toEqual(['@tevm/contract'])
		return definition.factory({ createContract: (options: unknown) => options })
	}
	return { write, contract, load, consume, toUrl, plugin, [Symbol.dispose]: () => root[Symbol.dispose]() }
}

it('compiles a multi-contract file and exposes both named ABI configurations to AMD', async () => {
	using p = project()
	p.contract('Pair.sol', 'contract Left { uint public left; } contract Right { bool public right; }')
	expect(await p.consume('Pair.sol')).toMatchObject({
		Left: { name: 'Left', humanReadableAbi: ['function left() view returns (uint256)'] },
		Right: { name: 'Right', humanReadableAbi: ['function right() view returns (bool)'] },
		artifacts: { Left: { abi: [{ name: 'left' }] }, Right: { abi: [{ name: 'right' }] } },
	})
})
it('the same source is deployable only through its script resource', async () => {
	using p = project()
	const body = 'contract Task { uint public value; }'
	p.contract('Task.sol', body)
	p.contract('Task.s.sol', body)
	const plain = await p.consume('Task.sol')
	expect(plain).toHaveProperty('Task.name', 'Task')
	expect(plain).not.toHaveProperty('Task.bytecode')
	expect(await p.consume('Task.s.sol')).toMatchObject({
		Task: {
			bytecode: expect.stringMatching(/^0x[0-9a-f]+$/),
			deployedBytecode: expect.stringMatching(/^0x[0-9a-f]+$/),
		},
	})
})
it('resolves a relative source import and exposes inherited public members', async () => {
	using p = project()
	p.contract('Base.sol', 'contract Base { uint public inherited; }')
	p.contract('Child.sol', 'import "./Base.sol"; contract Child is Base {}')
	expect(await p.consume('Child.sol')).toMatchObject({
		Child: { humanReadableAbi: ['function inherited() view returns (uint256)'] },
	})
})
it('a declaration alone does not suppress real compilation', async () => {
	using p = project()
	p.write('Product.sol.d.ts', 'declare const Generated: unknown')
	p.contract('Product.sol', 'contract Product {}')
	expect(await p.consume('Product.sol')).toHaveProperty('Product.name', 'Product')
})
it('recompiles an edited resource across repeated loads', async () => {
	using p = project()
	p.contract('Updated.sol', 'contract OldVersion {}')
	expect(await p.consume('Updated.sol')).toHaveProperty('OldVersion.name', 'OldVersion')
	p.contract('Updated.sol', 'contract CurrentVersion { uint public value; }')
	const updated = await p.consume('Updated.sol')
	expect(updated).toHaveProperty('CurrentVersion.name', 'CurrentVersion')
	expect(updated).not.toHaveProperty('OldVersion')
})
it('recovers from a compiler diagnostic after replacing invalid source', async () => {
	using p = project()
	p.contract('Fixed.sol', 'contract MissingBrace {')
	await expect(p.load('Fixed.sol')).rejects.toBeInstanceOf(Error)
	p.contract('Fixed.sol', 'contract Fixed {}')
	expect(await p.consume('Fixed.sol')).toHaveProperty('Fixed.name', 'Fixed')
})
it('losing successive runtime sidecars restores compilation on the same instance', async () => {
	using p = project()
	p.contract('C.sol', 'contract C {}')
	p.write('C.sol.cjs', 'define([],()=>1)')
	p.write('C.sol.mjs', 'define([],()=>2)')
	expect(amd(await p.load('C.sol')).factory({})).toBe(2)
	rmSync(p.toUrl('C.sol.mjs'))
	expect(amd(await p.load('C.sol')).factory({})).toBe(1)
	rmSync(p.toUrl('C.sol.cjs'))
	expect(await p.consume('C.sol')).toHaveProperty('C.name', 'C')
})
it('a mapped generated module works without a source and is reread after replacement', async () => {
	using p = project()
	const id = p.plugin.normalize('./Widget.sol', (name) => `UI ${name.slice(2)}`)
	p.write(`${id}.js`, 'define([],()=>({version:1}))')
	expect(amd(await p.load(id)).factory({})).toEqual({ version: 1 })
	p.write(`${id}.js`, 'define([],()=>({version:2}))')
	expect(amd(await p.load(id)).factory({})).toEqual({ version: 2 })
})
it('parallel loads can independently compile a resource and consume a generated neighbor', async () => {
	using p = project()
	p.contract('Fresh.sol', 'contract Fresh {}')
	p.write('Cached.sol.ts', 'define([],()=>({cached:true}))')
	const [fresh, cached] = await Promise.all([p.consume('Fresh.sol'), p.load('Cached.sol')])
	expect(fresh).toHaveProperty('Fresh.name', 'Fresh')
	expect(amd(cached).factory({})).toEqual({ cached: true })
})
it('anonymous event metadata reaches the runtime without losing its indexed member', async () => {
	using p = project()
	p.contract('Log.sol', 'contract Log { event Sent(address indexed from) anonymous; }')
	expect(await p.consume('Log.sol')).toMatchObject({
		Log: {
			abi: [
				{ type: 'event', anonymous: true, name: 'Sent', inputs: [{ type: 'address', indexed: true, name: 'from' }] },
			],
		},
	})
})
