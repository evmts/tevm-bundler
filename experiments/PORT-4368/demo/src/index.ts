import { Vault } from '../contracts/Vault.sol'

const owner = '0x1111111111111111111111111111111111111111'
const vault = Vault.withAddress('0x2222222222222222222222222222222222222222')

export const balance = vault.read.balanceOf(owner)
export const harvest = vault.write.harvest(owner, 100n, 0n)
export const strategies = vault.read.strategies(owner)
export const transfers = vault.events.Transfer({ fromBlock: 'latest' })
export const deployment = Vault.deploy(owner)
