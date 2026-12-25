// Plain Node.js importing Solidity: no bundler, no compiler, no generated files on disk.

import { Owned } from '../test/fixtures/lib/Owned.sol'
import { artifacts, Market } from '../test/fixtures/Market.sol'

const names = (type) => artifacts.Market.abi.filter((item) => item.type === type).map((item) => item.name)
console.log('functions      ', names('function').join(', '))
console.log('errors reached ', names('error').join(', '))
console.log('Owned          ', Owned.humanReadableAbi.join(' | '))
console.log(
	'typed read call',
	JSON.stringify(Market.read.phases(0n), (_, v) => (typeof v === 'bigint' ? `${v}n` : v)).slice(0, 160),
)
