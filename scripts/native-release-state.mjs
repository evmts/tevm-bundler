import { appendFileSync, globSync, readFileSync } from 'node:fs'

const packages = ['resolutions-rs', 'runtime-rs']
const manifests = packages.flatMap((name) => [
	`packages/${name}/package.json`,
	...globSync(`packages/${name}/npm/*/package.json`),
])
let pending = false
for (const manifest of manifests) {
	const { name, version } = JSON.parse(readFileSync(manifest, 'utf8'))
	const url = `https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
	const response = await fetch(url)
	await response.body?.cancel()
	if (response.status === 404) {
		console.log(`Building native artifacts for unpublished ${name}@${version}`)
		pending = true
		break
	}
	if (!response.ok) throw new Error(`Registry returned HTTP ${response.status} for ${name}@${version}`)
}
appendFileSync(process.env.GITHUB_OUTPUT, `publish-native=${pending}\n`)
