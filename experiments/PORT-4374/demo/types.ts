// Type-checks against the declarations that js/cli.mjs writes next to a copy of the fixtures.
import { Market } from './Market.sol'

const phase = Market.read.phases(0n)
const name: 'phases' = phase.functionName

export { name }

// @ts-expect-error the index is a bigint, not a string
Market.read.phases('first')
