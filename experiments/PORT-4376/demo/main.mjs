/**
 * Imports Solidity from plain Node: no compiler, no native binary, same file on every architecture.
 *   node --import ./src/register.mjs demo/main.mjs
 * The generated module imports @tevm/contract, which has to be installed where this file can find it.
 */
const { artifacts, Counter } = await import('./contracts/Counter.sol')
console.log(
	`${process.platform}-${process.arch}, Node ${process.version}, ${performance.now().toFixed(0)} ms after start`,
)
console.log(Counter.humanReadableAbi.map((line) => `  ${line}`).join('\n'))
console.log(`  userdoc: ${JSON.stringify(artifacts.Counter.userdoc.methods)}`)
