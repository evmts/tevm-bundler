import type { Cache } from '@tevm/bundler-cache'
import type { ResolvedArtifacts } from '@tevm/compiler'
import { type Mock, vi } from 'vitest'

// Persisted artifacts may omit fields outside the requested compiler selection.
// This boundary also lets read tests exercise older, string-valued bytecode.
export const snapshot = (...evms: unknown[]): ResolvedArtifacts => ({
	modules: {},
	artifacts: Object.fromEntries(
		evms.map((evm, index) => {
			const contractName = `Item${index}`
			return [contractName, { contractName, abi: [], userdoc: { kind: 'user', version: 1 }, evm }]
		}),
	) as ResolvedArtifacts['artifacts'],
})
export const compiled = (): ResolvedArtifacts =>
	snapshot({ bytecode: { object: '6012' }, deployedBytecode: { object: '6034' } })
type LogSpies = Record<'info' | 'log' | 'warn' | 'error', Mock<(...messages: string[]) => void>>
export const logger = (): LogSpies => ({
	info: vi.fn<(...messages: string[]) => void>(),
	log: vi.fn<(...messages: string[]) => void>(),
	warn: vi.fn<(...messages: string[]) => void>(),
	error: vi.fn<(...messages: string[]) => void>(),
})
type CacheSpies = { [K in keyof Cache]: Mock<Cache[K]> }
export const probe = (value?: ResolvedArtifacts): CacheSpies =>
	({
		readArtifacts: vi.fn<Cache['readArtifacts']>().mockResolvedValue(value),
		readArtifactsSync: vi.fn<Cache['readArtifactsSync']>().mockReturnValue(value),
		readDts: vi.fn<Cache['readDts']>().mockResolvedValue(undefined),
		readDtsSync: vi.fn<Cache['readDtsSync']>().mockReturnValue(undefined),
		readMjs: vi.fn<Cache['readMjs']>().mockResolvedValue(undefined),
		readMjsSync: vi.fn<Cache['readMjsSync']>().mockReturnValue(undefined),
		writeArtifacts: vi.fn<Cache['writeArtifacts']>().mockResolvedValue('artifacts'),
		writeArtifactsSync: vi.fn<Cache['writeArtifactsSync']>().mockReturnValue('artifacts'),
		writeDts: vi.fn<Cache['writeDts']>().mockResolvedValue('dts'),
		writeDtsSync: vi.fn<Cache['writeDtsSync']>().mockReturnValue('dts'),
		writeMjs: vi.fn<Cache['writeMjs']>().mockResolvedValue('mjs'),
		writeMjsSync: vi.fn<Cache['writeMjsSync']>().mockReturnValue('mjs'),
	}) satisfies Cache
