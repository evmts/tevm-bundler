// Ordinary app code: nothing here knows about hot swapping.
import { createChain } from './chain.js'
import { Vault } from './contracts/Vault.s.sol'

export { Vault }

export const start = async () => {
	const chain = await createChain()
	const address = await chain.deploy(Vault, [1_000_000n])
	const vault = Vault.withAddress(address)
	return {
		chain,
		address,
		vault,
		deposit: (amount) => chain.call(vault, address, 'deposit', [amount]),
		read: (name, args) => chain.call(vault, address, name, args),
	}
}
