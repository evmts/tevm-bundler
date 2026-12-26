import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundler } from './bundler.js'

const realFao = {
	existsSync,
	readFileSync,
	readFile: (path: string, encoding: BufferEncoding) => readFile(path, { encoding }),
	writeFileSync,
	writeFile,
	statSync,
	stat,
	mkdirSync,
	mkdir,
	exists: async (path: string) => {
		try {
			await access(path)
			return true
		} catch {
			return false
		}
	},
}

const silentLogger = {
	error: () => {},
	warn: () => {},
	info: () => {},
	log: () => {},
}

describe('warm-cache write avoidance', () => {
	const tempDirs: Array<string> = []

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('persists artifacts on cold resolution and skips cache writes on warm async and sync hits', async () => {
		const workspace = mkdtempSync(join(tmpdir(), 'tevm-base-bundler-warm-'))
		tempDirs.push(workspace)
		const cacheDir = join(workspace, '.tevm')
		const solPath = join(workspace, 'Counter.sol')
		const syncSolPath = join(workspace, 'SyncCounter.sol')
		const source =
			'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Counter { uint256 public count; function inc() public { count += 1; } }\n'
		writeFileSync(solPath, source)
		writeFileSync(syncSolPath, source)

		const realCache = createCache(cacheDir, realFao, workspace)
		const pendingWrites: Array<Promise<unknown>> = []
		let asyncWrites = 0
		let syncWrites = 0
		const trackAsync = <T>(promise: Promise<T>): Promise<T> => {
			asyncWrites += 1
			pendingWrites.push(promise)
			return promise
		}
		const instrumentedCache = {
			...realCache,
			writeArtifacts: (...args: Parameters<typeof realCache.writeArtifacts>) =>
				trackAsync(realCache.writeArtifacts(...args)),
			writeMjs: (...args: Parameters<typeof realCache.writeMjs>) => trackAsync(realCache.writeMjs(...args)),
			writeDts: (...args: Parameters<typeof realCache.writeDts>) => trackAsync(realCache.writeDts(...args)),
			writeArtifactsSync: (...args: Parameters<typeof realCache.writeArtifactsSync>) => {
				syncWrites += 1
				return realCache.writeArtifactsSync(...args)
			},
			writeMjsSync: (...args: Parameters<typeof realCache.writeMjsSync>) => {
				syncWrites += 1
				return realCache.writeMjsSync(...args)
			},
			writeDtsSync: (...args: Parameters<typeof realCache.writeDtsSync>) => {
				syncWrites += 1
				return realCache.writeDtsSync(...args)
			},
		}

		const resolved = bundler(
			{ ...defaultConfig, cacheDir: '.tevm' },
			silentLogger,
			realFao,
			solc,
			instrumentedCache,
			'@tevm/contract',
		)

		// Cold async resolution compiles and schedules non-blocking cache writes.
		const coldAsync = await resolved.resolveEsmModule(solPath, workspace, false, true)
		await Promise.all(pendingWrites.splice(0))
		expect(coldAsync.code).toContain('Counter')
		expect(asyncWrites).toBeGreaterThan(0)

		// Warm async resolution (including concurrent calls) must not rewrite cache files.
		const writesAfterColdAsync = asyncWrites
		const [warmAsync1, warmAsync2] = await Promise.all([
			resolved.resolveEsmModule(solPath, workspace, false, true),
			resolved.resolveEsmModule(solPath, workspace, false, true),
		])
		await Promise.all(pendingWrites.splice(0))
		expect(warmAsync1.code).toBe(coldAsync.code)
		expect(warmAsync2.code).toBe(coldAsync.code)
		expect(asyncWrites).toBe(writesAfterColdAsync)

		// Cold sync resolution persists artifacts; subsequent warm sync hit skips writes.
		const coldSync = resolved.resolveEsmModuleSync(syncSolPath, workspace, false, true)
		expect(coldSync.code).toContain('Counter')
		expect(syncWrites).toBeGreaterThan(0)

		const writesAfterColdSync = syncWrites
		const warmSync = resolved.resolveEsmModuleSync(syncSolPath, workspace, false, true)
		expect(warmSync.code).toBe(coldSync.code)
		expect(syncWrites).toBe(writesAfterColdSync)
	})
})

describe.each(['dts', 'mjs'])('warm %s outputs', (format) => {
	it.each(['sync', 'async'])('fills missing and stale code without rewriting artifacts (%s)', async (mode) => {
		const workspace = mkdtempSync(join(tmpdir(), 'tevm-code-cache-'))
		try {
			const path = join(workspace, 'Counter.sol')
			writeFileSync(path, 'pragma solidity ^0.8.0; contract Counter { uint256 public count; }')
			const cache = createCache(join(workspace, '.tevm'), realFao, workspace)
			const resolve = bundler(
				{ ...defaultConfig, cacheDir: '.tevm' },
				silentLogger,
				realFao,
				solc,
				cache,
				'@tevm/contract',
			)
			const dts = format === 'dts'
			const args = [path, workspace, false, true] as const
			// Populate the artifacts and only the other format.
			if (dts) resolve.resolveEsmModuleSync(...args)
			else resolve.resolveDtsSync(...args)
			const read = () => (dts ? cache.readDtsSync(path) : cache.readMjsSync(path))
			const request = () => {
				if (mode === 'sync') return dts ? resolve.resolveDtsSync(...args) : resolve.resolveEsmModuleSync(...args)
				return dts ? resolve.resolveDts(...args) : resolve.resolveEsmModule(...args)
			}
			const artifacts = vi.spyOn(cache, 'writeArtifacts')
			const artifactsSync = vi.spyOn(cache, 'writeArtifactsSync')
			const writes = vi.spyOn(cache, dts ? 'writeDts' : 'writeMjs')
			const writesSync = vi.spyOn(cache, dts ? 'writeDtsSync' : 'writeMjsSync')
			expect(read()).toBeUndefined()
			const { code } = await request()
			expect(code).toContain('Counter')
			expect(read()).toBe(code)
			await request()
			expect(writes.mock.calls.length + writesSync.mock.calls.length).toBe(1)
			if (dts) cache.writeDtsSync(path, 'stale')
			else cache.writeMjsSync(path, 'stale')
			writesSync.mockClear()
			writes.mockClear()
			await request()
			expect(read()).toBe(code)
			expect(writes.mock.calls.length + writesSync.mock.calls.length).toBe(1)
			if (mode === 'sync') {
				vi.spyOn(cache, dts ? 'readDtsSync' : 'readMjsSync').mockImplementationOnce(() => {
					throw new Error('read failed')
				})
			} else {
				vi.spyOn(cache, dts ? 'readDts' : 'readMjs').mockRejectedValueOnce(new Error('read failed'))
			}
			expect((await request()).code).toBe(code)
			expect(artifacts).not.toHaveBeenCalled()
			expect(artifactsSync).not.toHaveBeenCalled()
		} finally {
			rmSync(workspace, { recursive: true, force: true })
		}
	})
})
