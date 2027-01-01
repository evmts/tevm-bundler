import { createEVM } from '@ethereumjs/evm'
import { bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util'
import { decodeFunctionResult, encodeDeployData, encodeFunctionData } from 'viem'

const user = createAddressFromString('0x00000000000000000000000000000000000000aa')

/** A minimal in-process chain: just enough to deploy, call and swap code. */
export const createChain = async () => {
	const evm = await createEVM()
	const accounts = new Set()
	evm.events.on('newContract', ({ address }, resolve) => {
		accounts.add(address.toString())
		resolve?.()
	})
	const run = async (message) => {
		const { execResult, createdAddress } = await evm.runCall({ caller: user, gasLimit: 30_000_000n, ...message })
		if (execResult.exceptionError)
			throw new Error(`${execResult.exceptionError.error} ${bytesToHex(execResult.returnValue)}`)
		return { data: bytesToHex(execResult.returnValue), address: createdAddress?.toString() }
	}
	return {
		deploy: async ({ abi, bytecode }, args = []) => {
			const { address } = await run({ data: hexToBytes(encodeDeployData({ abi, bytecode, args })) })
			accounts.add(address)
			return address
		},
		call: async ({ abi }, address, functionName, args = []) => {
			const data = hexToBytes(encodeFunctionData({ abi, functionName, args }))
			const result = await run({ to: createAddressFromString(address), data })
			return decodeFunctionResult({ abi, functionName, data: result.data })
		},
		// What connectLiveChain needs.
		accounts: () => accounts,
		getCode: async (address) => bytesToHex(await evm.stateManager.getCode(createAddressFromString(address))),
		setCode: (address, code) => evm.stateManager.putCode(createAddressFromString(address), hexToBytes(code)),
	}
}
