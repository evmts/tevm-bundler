import { $native } from '../fixtures/Token.sol'

const [a, b] = [`0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`]
const token = $native.Token.deploy({ from: a })
token.write.mint([a, 100n])
token.write.transfer([b, 30n])
console.log(`${token.read.balanceOf([a])} ${token.read.balanceOf([b])} ${token.read.totalSupply()}`)
