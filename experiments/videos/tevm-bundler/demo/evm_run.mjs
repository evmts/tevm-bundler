// Deploys the Counter bytecode from a built bundle in an in-process EVM. No network.
// node evm_run.mjs /path/to/dist/main.js
import { pathToFileURL } from 'node:url'
import { createEVM } from '@ethereumjs/evm'
import { bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util'
import { decodeFunctionResult, encodeFunctionData } from 'viem'

const { Counter } = await import(pathToFileURL(process.argv[2]).href)
const evm = await createEVM()
const caller = createAddressFromString(`0x${'11'.repeat(20)}`)
const deployed = await evm.runCall({ caller, data: hexToBytes(Counter.bytecode), gasLimit: 5_000_000n })
const to = deployed.createdAddress

const send = async (action) => {
	const data = hexToBytes(encodeFunctionData(action))
	const { execResult } = await evm.runCall({ caller, to, data, gasLimit: 1_000_000n })
	if (execResult.exceptionError) throw new Error(execResult.exceptionError.error)
	return decodeFunctionResult({ ...action, data: bytesToHex(execResult.returnValue) })
}

console.log('deployed', !deployed.execResult.exceptionError)
console.log('count before', await send(Counter.read.count()))
console.log('increment(2n)', await send(Counter.write.increment(2n)))
console.log('count after', await send(Counter.read.count()))
console.log('owner is caller', (await send(Counter.read.owner())) === caller.toString())
