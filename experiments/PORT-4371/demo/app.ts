import { VestingWallet } from './generated/@openzeppelin/contracts/finance/VestingWallet.sol'

const owner = '0x1111111111111111111111111111111111111111'
const start: bigint = 1_800_000_000n
const release = VestingWallet.read.vestedAmount(owner, start)

console.log(release.functionName, release.args, `${(VestingWallet.bytecode.length - 2) / 2} bytes of bytecode`)
