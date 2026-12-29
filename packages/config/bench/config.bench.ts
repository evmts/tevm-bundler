import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPromise } from 'effect/Effect'
import { afterAll, beforeAll, bench, describe } from 'vitest'
import { defineConfig, loadConfig } from '../src/index.js'
import type { ResolvedCompilerConfig } from '../src/types.js'

const benchOpts = { time: 200, warmupTime: 50, warmupIterations: 5, throws: true }

// Every value differs from the defaults, so a loader that drops the config fails the benchmark.
const projectConfig = {
	libs: ['lib'],
	remappings: { '@openzeppelin/': 'lib/openzeppelin/' },
	cacheDir: '.bench-cache',
}

const assertLoaded = (cfg: ResolvedCompilerConfig) => {
	if (
		cfg.cacheDir !== projectConfig.cacheDir ||
		cfg.libs.length !== 1 ||
		cfg.libs[0] !== projectConfig.libs[0] ||
		cfg.remappings['@openzeppelin/'] !== projectConfig.remappings['@openzeppelin/']
	) {
		throw new Error(`unexpected config: ${JSON.stringify(cfg)}`)
	}
}

let tempDir: string

beforeAll(() => {
	tempDir = mkdtempSync(join(tmpdir(), 'tevm-config-bench-'))
	writeFileSync(join(tempDir, 'tevm.config.json'), JSON.stringify(projectConfig))
})

afterAll(() => {
	rmSync(tempDir, { recursive: true, force: true })
})

describe('@tevm/config', () => {
	bench(
		'defineConfig().configFn()',
		async () => {
			assertLoaded(await runPromise(defineConfig(() => projectConfig).configFn(tempDir)))
		},
		benchOpts,
	)

	bench(
		'loadConfig (from tevm.config.json)',
		async () => {
			assertLoaded(await runPromise(loadConfig(tempDir)))
		},
		benchOpts,
	)
})
