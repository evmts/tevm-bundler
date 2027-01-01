import { Badge } from './contracts/Badge.sol'
import { Council } from './contracts/Council.sol'
import { Jar } from './contracts/Jar.sol'
import { Points } from './contracts/Points.sol'
import { IWallet, Wallet } from './contracts/Wallet.sol'

for (const { name, humanReadableAbi, abi } of [Points, Badge, Jar, Council, Wallet, IWallet]) {
	const entries = humanReadableAbi ?? abi
	const errors = entries.filter((x) => (x.type ?? x).startsWith('error'))
	console.log(`${name}: ${entries.length} ABI entries, ${errors.length} errors`)
}
