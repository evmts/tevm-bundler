// One command for real hardware: does this Node produce the recorded bytes, and how fast?
//
//   node bench/check-host.mjs <build-info.json>
//
// Make the input with bench/make-input.mjs, @openzeppelin/contracts 5.6.1 and solc 0.8.39. The digest was
// recorded from the original @tevm/runtime-rs addon on linux-x64, so a match also means that the native
// generator and this one agree. Run it with the 32-bit Windows build of Node 22 to measure what this
// experiment could only run under Wine.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const INPUT_SHA256 = '5a6a740be4bdc05961368fde3c32e2a822c285aa2ae1a9a87a016e328a7c7437'
const OUTPUT_DIGEST = '4010ccc30b21602a'

const input = process.argv[2]
const here = dirname(fileURLToPath(import.meta.url))
const hash = createHash('sha256')
const chunk = Buffer.alloc(1 << 20)
const fd = openSync(input, 'r')
for (let n; (n = readSync(fd, chunk)) > 0; ) hash.update(chunk.subarray(0, n))
closeSync(fd)
const isRecordedInput = hash.digest('hex') === INPUT_SHA256

const tests = spawnSync(process.execPath, [join(here, '../test/generator.test.mjs')], { encoding: 'utf8' })
const bench = spawnSync(process.execPath, [join(here, 'run.mjs'), input, 'candidate', '7'], { encoding: 'utf8' })
const line = bench.stdout.split('\n').find((l) => l.startsWith('{'))
const result = line ? JSON.parse(line) : { failed: bench.stderr.slice(0, 400) }
const isTarget = process.platform === 'win32' && process.arch === 'ia32'
const report = {
	host: `${process.platform}-${process.arch} Node ${process.version}, OS ${release()}`,
	isTarget,
	tests: tests.status === 0 ? 'pass' : `fail: ${(tests.stdout + tests.stderr).slice(-400)}`,
	digest: !isRecordedInput
		? 'not compared: different input file'
		: result.digest === OUTPUT_DIGEST
			? 'match'
			: 'MISMATCH',
	result,
}
console.log(JSON.stringify(report, null, 2))
if (!isTarget) console.log('Note: this is not 32-bit Windows, so it does not settle the open Windows claims.')
process.exitCode = tests.status === 0 && report.digest === 'match' ? 0 : 1
