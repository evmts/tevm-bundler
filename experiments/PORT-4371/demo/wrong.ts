import { VestingWallet } from './generated/@openzeppelin/contracts/finance/VestingWallet.sol'

// Must not compile: the second argument is a uint64, and `vested` does not exist.
VestingWallet.read.vestedAmount('0x1111111111111111111111111111111111111111', 'soon')
VestingWallet.read.vested()
