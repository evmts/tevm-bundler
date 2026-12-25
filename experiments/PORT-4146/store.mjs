/**
 * Content-addressed store with an optional read-only upstream.
 *
 *   ac/<action key>   JSON record naming the output blobs
 *   cas/<sha256>      brotli-compressed blob, addressed by the hash of its uncompressed bytes
 *
 * Every file is immutable, so the directory can be served by any static host and used as an
 * upstream as is. Blob corruption is detected locally. The mapping from action to blob is a claim
 * by whoever filled the store, so point `upstream` only at a store you would trust to build for
 * you, or audit it (see `audit` in portableBundler.mjs).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, brotliDecompress, constants } from 'node:zlib'
import { sha256 } from './canonicalGraph.mjs'

const compress = promisify(brotliCompress)
const decompress = promisify(brotliDecompress)
const MAX_BLOB_BYTES = 512 * 1024 * 1024
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const isRef = (ref) =>
	isHash(ref?.hash) && Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= MAX_BLOB_BYTES

let temporaryId = 0
const writeAtomically = async (file, content) => {
	await mkdir(path.dirname(file), { recursive: true })
	const temporary = `${file}.${process.pid}.${temporaryId++}.tmp`
	await writeFile(temporary, content)
	await rename(temporary, file)
}

/**
 * @param {{ dir: string, upstream?: string, timeoutMs?: number }} options - `upstream` is an http(s) base URL
 */
export const createStore = ({ dir, upstream, timeoutMs = 5000 }) => {
	const stats = { localHits: 0, upstreamHits: 0, upstreamBytes: 0, rejected: 0 }

	const readLocal = (kind, name) => readFile(path.join(dir, kind, name)).catch(() => undefined)
	const readUpstream = async (kind, name) => {
		if (!upstream) return undefined
		try {
			const response = await fetch(`${upstream.replace(/\/$/, '')}/${kind}/${name}`, {
				signal: AbortSignal.timeout(timeoutMs),
			})
			if (!response.ok) return undefined
			const body = Buffer.from(await response.arrayBuffer())
			stats.upstreamBytes += body.length
			return body
		} catch {
			// An unreachable upstream costs a compile, never a build.
			return undefined
		}
	}

	/** Returns the first tier's bytes that `decode` accepts, and copies upstream bytes to the local tier. */
	const readThrough = async (kind, name, decode) => {
		for (const [tier, read] of [
			['local', readLocal],
			['upstream', readUpstream],
		]) {
			const bytes = await read(kind, name)
			if (bytes === undefined) continue
			const value = await decode(bytes).catch(() => undefined)
			if (value === undefined) {
				stats.rejected++
				continue
			}
			if (tier === 'upstream') await writeAtomically(path.join(dir, kind, name), bytes).catch(() => {})
			return { value, tier }
		}
		return undefined
	}

	return {
		stats,
		async getAction(key) {
			const found = await readThrough('ac', key, async (bytes) => {
				const record = JSON.parse(bytes.toString('utf8'))
				return record.key === key && isRef(record.contracts) && isRef(record.output) ? record : undefined
			})
			if (found) stats[`${found.tier}Hits`]++
			return found?.value
		},
		async getBlob(ref) {
			const found = await readThrough('cas', ref.hash, async (bytes) => {
				const content = await decompress(bytes, { maxOutputLength: ref.bytes })
				return content.length === ref.bytes && sha256(content) === ref.hash ? content.toString('utf8') : undefined
			})
			return found?.value
		},
		async putBlob(content) {
			const bytes = Buffer.from(content)
			const hash = sha256(bytes)
			const packed = await compress(bytes, {
				params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length },
			})
			await writeAtomically(path.join(dir, 'cas', hash), packed)
			return { hash, bytes: bytes.length }
		},
		/** Written after its blobs, so a reader never sees a record whose blobs are still in flight. */
		putAction: (key, record) => writeAtomically(path.join(dir, 'ac', key), JSON.stringify({ key, ...record })),
	}
}
