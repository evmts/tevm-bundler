'use strict'
// Read-only npm registry on 127.0.0.1 for packed packages in one directory, so that install
// scenarios use the real npm client without publishing anything.
// Usage: node registry.cjs <directory of .tgz files> <port file>
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { join } = require('node:path')

const [dir, portFile] = process.argv.slice(2)
const packages = new Map()
for (const file of readdirSync(dir).filter((name) => name.endsWith('.tgz'))) {
	const manifest = JSON.parse(
		execFileSync('tar', ['xzOf', join(dir, file), 'package/package.json'], { encoding: 'utf8' }),
	)
	const integrity = `sha512-${createHash('sha512')
		.update(readFileSync(join(dir, file)))
		.digest('base64')}`
	packages.set(manifest.name, { file, manifest, integrity })
}

const server = createServer((request, response) => {
	const url = decodeURIComponent(request.url.slice(1))
	const tarball = [...packages.values()].find(({ file }) => url === `-/${file}`)
	if (tarball) return response.end(readFileSync(join(dir, tarball.file)))
	const found = packages.get(url)
	if (!found) return response.writeHead(404).end('{}')
	const { file, manifest, integrity } = found
	const dist = { tarball: `http://127.0.0.1:${server.address().port}/-/${file}`, integrity }
	response.setHeader('content-type', 'application/json')
	response.end(
		JSON.stringify({
			name: manifest.name,
			'dist-tags': { latest: manifest.version },
			versions: { [manifest.version]: { ...manifest, dist } },
		}),
	)
})
server.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(server.address().port)))
