import { PilotBadge } from '../src/Badge.sol'
import { HarborCouncil } from '../src/Council.sol'
import { TideLedger } from '../src/Ledger.s.sol'
import { HarborCredit } from '../src/Token.s.sol'
import { BerthVault } from '../src/Vault.s.sol'

const holder = `0x${'11'.repeat(20)}`
const report = {
	names: [PilotBadge, HarborCouncil, TideLedger, HarborCredit, BerthVault].map((c) => c.name),
	mint: HarborCredit.write.mintWhole(holder, 7n),
	leave: BerthVault.withAddress(holder).write.leave(),
	period: HarborCouncil.read.votingPeriod().functionName,
	deployBytes: [HarborCredit, BerthVault, TideLedger].map((c) => (c.bytecode.length - 2) / 2),
	abiItems: [PilotBadge, HarborCouncil, TideLedger, HarborCredit, BerthVault].map((c) => c.abi.length),
}
console.log(JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? `${v}n` : v)))
