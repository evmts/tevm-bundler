import { join } from 'node:path'
import { Logger, LogLevel } from 'effect'
import { fail, matchEffect, provide, runSync, succeed } from 'effect/Effect'
import { z } from 'zod'
import { loadConfig } from '../src/loadConfig.js'

const ANSI = {
	Reset: '\x1b[0m',
	Bold: '\x1b[1m',
}

export const logger = Logger.make(({ logLevel, message }) => {
	if (logLevel._tag === 'Debug') {
		globalThis.console.log(`[${logLevel.label}] ${message}`)
	} else {
		globalThis.console.log(`${ANSI.Bold}[${logLevel.label}] ${message}${ANSI.Reset}`)
	}
})

export const validFixtureNames = [
	'basic',
	'configFnThrows',
	'invalid',
	'invalidJson',
	'legacy',
	'legacy-js',
	'jsonc',
	'withFoundry',
	'withRemappingsTxt',
] as const

export const expectedErrors = ['configFnThrows', 'invalid', 'invalidJson']

export const validFixtureValidator = z.union([
	z.literal(validFixtureNames[0]),
	z.literal(validFixtureNames[1]),
	z.literal(validFixtureNames[2]),
	z.literal(validFixtureNames[3]),
	z.literal(validFixtureNames[4]),
	z.literal(validFixtureNames[5]),
	z.literal(validFixtureNames[6]),
	z.literal(validFixtureNames[7]),
	z.literal(validFixtureNames[8]),
])

const layer = Logger.replace(Logger.defaultLogger, logger)

export const runFixture = (name: string) => {
	const parsedName = validFixtureValidator.safeParse(name)
	if (!parsedName.success) {
		console.error('Invalid fixture name:', name, { validFixtureNames })
		process.exit(1)
	}
	const { data: validName } = parsedName
	const configDir = join(__dirname, '..', 'src', 'fixtures', validName)
	console.log('loading', configDir, '...')
	runSync(
		provide(
			loadConfig(configDir).pipe(
				matchEffect({
					onSuccess: () =>
						expectedErrors.includes(validName) ? fail(new Error(`Expected ${validName} to fail`)) : succeed(undefined),
					onFailure: (error) => (expectedErrors.includes(validName) ? succeed(undefined) : fail(error)),
				}),
				Logger.withMinimumLogLevel(LogLevel.Debug),
			),
			layer,
		),
	)
}
