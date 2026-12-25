import { Ledger } from '../contracts/Ledger.sol'
import { Shop } from '../contracts/Shop.sol'

const shop = Shop.withAddress('0x00000000000000000000000000000000000000aa')
const alice = '0x00000000000000000000000000000000000000bb'

export const place = shop.write.placeOrder(100n, { bps: 25, collector: alice })
export const readBalance = Shop.read.balanceOf(alice)
export const ledgerBalance = Ledger.read.balanceOf(alice)
export const creditAlice = shop.write.credit(alice, 5n)
export const placed = Shop.events.OrderPlaced({})
