import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const manifests = [
	['resolutions-rs', '@tevm/resolutions-rs', '1.2.3'],
	['resolutions-rs/npm/linux-x64-gnu', '@tevm/resolutions-rs-linux-x64-gnu', '1.2.3-rc.1+build.8'],
	['runtime-rs', '@tevm/runtime-rs', '2.0.0'],
	['runtime-rs/npm/darwin-arm64', '@tevm/runtime-rs-darwin-arm64', '2.0.1'],
]
const urls = [
	'https://registry.npmjs.org/%40tevm%2Fresolutions-rs/1.2.3',
	'https://registry.npmjs.org/%40tevm%2Fresolutions-rs-linux-x64-gnu/1.2.3-rc.1%2Bbuild.8',
	'https://registry.npmjs.org/%40tevm%2Fruntime-rs/2.0.0',
	'https://registry.npmjs.org/%40tevm%2Fruntime-rs-darwin-arm64/2.0.1',
]
const priorOutput = 'other-step=keep\n'
const noBody = new Set([204, 205, 304])
let invocation = 0

function fixture(t, entries = manifests) {
	const cwd = process.cwd()
	const root = mkdtempSync(join(tmpdir(), 'native-release-'))
	t.after(() => {
		process.chdir(cwd)
		rmSync(root, { recursive: true, force: true })
	})
	process.chdir(root)
	for (const [dir, name, version] of entries) {
		mkdirSync(join('packages', dir), { recursive: true })
		writeFileSync(join('packages', dir, 'package.json'), JSON.stringify({ name, version }))
	}
	const output = join(root, 'output')
	t.mock.property(process, 'env', { GITHUB_OUTPUT: output })
	const registry = t.mock.method(globalThis, 'fetch', assert.fail)
	t.mock.method(console, 'log', () => {})

	return {
		output: () => readFileSync(output, 'utf8'),
		run(reply) {
			writeFileSync(output, priorOutput)
			registry.mock.mockImplementation(reply)
			// Each import runs the unmodified top-level script with a fresh module cache key.
			return import(`./native-release-state.mjs?case=${invocation++}`)
		},
	}
}

// The index oracle and the number of requests it predicts are checked in
// native-release-state.smt2 for arbitrary finite sequences of HTTP responses.
async function checkTrace({ run, output }, replies) {
	const context = replies.join(', ')
	const events = []
	let index = 0
	const result = run(async (url) => {
		const status = replies[index++]
		events.push(`request ${url}`)
		if (noBody.has(status)) return new Response(null, { status })
		const body = new ReadableStream({
			async cancel() {
				// Defer completion for one microtask to expose an unawaited cancel().
				await Promise.resolve()
				assert.equal(output(), priorOutput, context)
				events.push(`cancelled ${url}`)
			},
		})
		return new Response(body, { status })
	})

	const first = (predicate) => {
		const position = replies.findIndex(predicate)
		return position === -1 ? replies.length : position
	}
	const missing = first((status) => status === 404)
	const error = first((status) => status >= 300 && status !== 404)
	if (error < missing) {
		const [, name, version] = manifests[error]
		const message = `Registry returned HTTP ${replies[error]} for ${name}@${version}`
		await assert.rejects(result, { message }, context)
		assert.equal(output(), priorOutput, context)
	} else {
		await result
		assert.equal(output(), `${priorOutput}publish-native=${missing < error}\n`, context)
	}
	const prefix = urls.slice(0, Math.min(missing, error) + 1)
	const expected = prefix.flatMap((url, i) =>
		noBody.has(replies[i]) ? [`request ${url}`] : [`request ${url}`, `cancelled ${url}`],
	)
	assert.deepEqual(events, expected, context)
}

test('the first missing version or registry error decides the release and stops the scan', async (t) => {
	const setup = fixture(t)
	// One platform per package fixes the request order without relying on glob sorting.
	const statuses = [200, 204, 404, 429, 503]
	const vectors = manifests.reduce(
		(prefixes) => prefixes.flatMap((prefix) => statuses.map((status) => [...prefix, status])),
		[[]],
	)
	for (const replies of vectors) await checkTrace(setup, replies)
})

test('every HTTP status accepted by Response is classified on the final platform', async (t) => {
	const setup = fixture(t)
	for (let status = 200; status <= 599; status++) await checkTrace(setup, [201, 205, 299, status])
})

test('only direct platform manifests are included, even with zero or multiple platforms', async (t) => {
	const { run, output } = fixture(t, [
		manifests[0],
		manifests[2],
		manifests[3],
		['runtime-rs/npm/win32-x64-msvc', '@tevm/runtime-rs-win32-x64-msvc', '2.0.2'],
		['runtime-rs/npm/win32-x64-msvc/debug', 'nested', '1.0.0'],
	])
	const requests = []
	await run(async (url) => {
		requests.push(url)
		return new Response(null)
	})
	const extra = 'https://registry.npmjs.org/%40tevm%2Fruntime-rs-win32-x64-msvc/2.0.2'
	assert.deepEqual(requests.toSorted(), [urls[0], urls[2], urls[3], extra].toSorted())
	assert.equal(output(), `${priorOutput}publish-native=false\n`)
})

test('a failed lookup aborts without writing a release decision', async (t) => {
	const { run, output } = fixture(t)
	const offline = new Error('offline')
	const requests = []
	await assert.rejects(
		run(async (url) => {
			requests.push(url)
			if (url === urls[1]) throw offline
			return new Response(null)
		}),
		(error) => error === offline,
	)
	assert.deepEqual(requests, urls.slice(0, 2))
	assert.equal(output(), priorOutput)
})
