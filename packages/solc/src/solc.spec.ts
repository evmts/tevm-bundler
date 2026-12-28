import { describe, expect, it, vi } from 'vitest'
import { createSolc, releases, solcCompile } from './solc.js'
import type { SolcInputDescription, SolcLanguage } from './solcTypes.js'

// Mock the solc module
vi.mock('solc', () => {
	return {
		default: {
			version: vi.fn(() => '0.8.39+commit.ce47f2c8.Emscripten.clang'),
			compile: vi.fn((_input: string) => {
				return JSON.stringify({
					contracts: {
						'test.sol': {
							TestContract: {
								abi: [],
								evm: {
									bytecode: {
										object: '0x123456',
									},
								},
							},
						},
					},
				})
			}),
			loadRemoteVersion: vi.fn((_version: string, callback: Function) => {
				callback(null, {
					version: () => '0.8.28',
					semver: () => '0.8.28',
					license: () => 'MIT',
					compile: vi.fn(),
				})
			}),
		},
	}
})

describe('solc', () => {
	it('should export releases', () => {
		// Verify releases object exists and has expected structure
		expect(releases).toBeDefined()
		expect(typeof releases).toBe('object')

		// Check that it contains common Solidity versions
		expect(releases['0.8.28']).toBeDefined()
		expect(releases['0.8.28']).toBe('v0.8.28+commit.7893614a')

		// Check a couple more versions to ensure it's properly populated
		expect(releases['0.8.0']).toBeDefined()
		expect(releases['0.7.6']).toBeDefined()
		expect(releases['0.6.12']).toBeDefined()
	})

	it('should compile solidity code with solcCompile', async () => {
		// Create a mock input
		const mockInput: SolcInputDescription = {
			language: 'Solidity' as SolcLanguage,
			sources: {
				'test.sol': {
					content: 'contract Test {}',
				},
			},
			settings: {
				outputSelection: {
					'*': {
						'*': ['abi', 'evm.bytecode'],
					},
				},
			},
		}

		// Mock solc instance
		const mockSolc = {
			compile: vi.fn((_input: string) => {
				return JSON.stringify({
					contracts: {
						'test.sol': {
							Test: {
								abi: [],
								evm: {
									bytecode: {
										object: '0x123456',
									},
								},
							},
						},
					},
				})
			}),
		}

		// Test solcCompile function
		const result = solcCompile(mockSolc, mockInput)

		// Verify that result has expected structure
		expect(result).toBeDefined()

		if (result.contracts?.['test.sol']?.['Test']) {
			expect(result.contracts['test.sol']['Test'].evm.bytecode.object).toBe('0x123456')
		} else {
			// This will fail if the structure is not as expected
			expect(result.contracts).toBeDefined()
			expect(result.contracts?.['test.sol']).toBeDefined()
			expect(result.contracts?.['test.sol']?.['Test']).toBeDefined()
		}

		// Verify that mockSolc.compile was called with stringified input
		expect(mockSolc.compile).toHaveBeenCalledWith(JSON.stringify(mockInput))
	})

	it('should create a solc instance with createSolc', async () => {
		// Test the createSolc function
		const solc = await createSolc('0.8.28')

		// Verify structure of returned solc instance
		expect(solc).toBeDefined()
		expect(solc.version()).toBe('0.8.28')
		expect(solc.semver()).toBe('0.8.28')
		expect(solc.license()).toBe('MIT')

		// Verify the compile method exists
		expect(solc.compile).toBeDefined()
		expect(typeof solc.compile).toBe('function')
	})
})

describe('solc release ids', () => {
	it('never ends a compiler id in .js, so solc does not request soljson-<id>.js.js', () => {
		for (const id of Object.values(releases)) {
			expect(id).not.toMatch(/\.js$/)
		}
		expect(releases['0.8.24']).toBe('v0.8.24+commit.e11b9ed9')
		expect(releases['0.8.27']).toBe('v0.8.27+commit.40a35a09')
		expect(releases['0.8.30']).toBe('v0.8.30+commit.73712a01')
	})

	it('lists the bundled 0.8.39 compiler', () => {
		expect(releases['0.8.39']).toBe('v0.8.39+commit.ce47f2c8')
	})

	it('loads the bundled compiler locally and downloads other releases by exact id', async () => {
		const solc = (await import('solc')).default as any
		solc.loadRemoteVersion.mockClear()
		await createSolc('0.8.39')
		expect(solc.loadRemoteVersion).not.toHaveBeenCalled()
		await createSolc('0.8.30')
		expect(solc.loadRemoteVersion).toHaveBeenCalledWith('v0.8.30+commit.73712a01', expect.any(Function))
	})

	it('downloads a release once for concurrent and later calls', async () => {
		const solc = (await import('solc')).default
		vi.mocked(solc.loadRemoteVersion).mockClear()
		const [first, second] = await Promise.all([createSolc('0.8.31'), createSolc('0.8.31')])
		await createSolc('0.8.31')
		expect(solc.loadRemoteVersion).toHaveBeenCalledTimes(1)
		expect(first).not.toBe(second)
	})

	it('propagates compiler download errors and downloads again on the next call', async () => {
		const solc = (await import('solc')).default
		const error = new Error('offline')
		vi.mocked(solc.loadRemoteVersion).mockClear()
		vi.mocked(solc.loadRemoteVersion).mockImplementationOnce((_id, callback) => callback(error))
		await expect(createSolc('0.8.29')).rejects.toBe(error)
		expect((await createSolc('0.8.29')).license()).toBe('MIT')
		expect(solc.loadRemoteVersion).toHaveBeenCalledTimes(2)
	})

	it('rejects unknown releases', async () => {
		await expect(createSolc('9.9.9' as any)).rejects.toThrow('Unknown solc release 9.9.9')
	})
})

it('should preserve an already parsed compiler result containing only diagnostics', () => {
	const input: SolcInputDescription = {
		language: 'Solidity',
		sources: {
			'test.sol': { content: 'contract Test {' },
		},
		settings: {
			outputSelection: { '*': { '*': ['abi'] } },
		},
	}
	const output = {
		errors: [{ severity: 'error', type: 'ParserError', message: 'Expected closing brace' }],
	}

	expect(solcCompile({ compile: () => output }, input)).toBe(output)
})

it('should throw a SyntaxError when the compiler returns malformed JSON', () => {
	const input: SolcInputDescription = {
		language: 'Solidity',
		sources: {
			'test.sol': { content: 'contract Test {}' },
		},
		settings: {
			outputSelection: { '*': { '*': ['abi'] } },
		},
	}
	const compile = vi.fn((_input: string) => '{"contracts":')

	expect(() => solcCompile({ compile }, input)).toThrow(SyntaxError)
	expect(compile).toHaveBeenCalledTimes(1)
})
