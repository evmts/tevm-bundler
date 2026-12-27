import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Solc, SolcModelChecker } from './index.js'

// Since TypeScript types don't exist at runtime, we'll check the file directly for type definitions

describe('solcTypes', () => {
	it('should define SolcLanguage as a union of specific string literals', async () => {
		const filePath = path.resolve(__dirname, 'solcTypes.ts')
		const content = await fs.readFile(filePath, 'utf-8')

		// Check for the SolcLanguage type definition with all expected values
		expect(content).toContain("export type SolcLanguage = 'Solidity' | 'Yul' | 'SolidityAST'")
	})

	it('should include a comprehensive list of Solidity versions', async () => {
		const filePath = path.resolve(__dirname, 'solcTypes.ts')
		const content = await fs.readFile(filePath, 'utf-8')

		// Find the SolcVersions type definition
		const versionsTypeRegex = /export\s+type\s+SolcVersions\s*=([^;]+)/s
		const match = content.match(versionsTypeRegex)
		expect(match).not.toBeNull()

		if (match) {
			const typeDef = match[1]

			// Check for recent Solidity versions
			const recentVersions = ['0.8.28', '0.8.27', '0.8.26', '0.8.25', '0.8.24']
			recentVersions.forEach((version) => {
				expect(typeDef).toContain(`'${version}'`)
			})

			// Check for legacy versions as well
			const legacyVersions = ['0.7.6', '0.6.12', '0.5.17', '0.4.26']
			legacyVersions.forEach((version) => {
				expect(typeDef).toContain(`'${version}'`)
			})

			// Make sure there are many versions defined (union of string literals)
			const versionCount = (typeDef?.match(/'\d+\.\d+\.\d+'/g) || []).length
			expect(versionCount).toBeGreaterThan(30)
		}
	})

	it('exposes callable metadata and a numeric model checker timeout', () => {
		expectTypeOf<Solc['version']>().returns.toEqualTypeOf<string>()
		expectTypeOf<Solc['semver']>().returns.toEqualTypeOf<string>()
		expectTypeOf<Solc['license']>().returns.toEqualTypeOf<string | undefined>()
		expectTypeOf<SolcModelChecker['timeout']>().toEqualTypeOf<number | undefined>()
	})
})
