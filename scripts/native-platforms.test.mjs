import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'

// Rust targets and npm selectors use different names. Keep this oracle independent
// of both generated loaders and the manifests they are supposed to select.
const targets = {
	'darwin-arm64': 'aarch64-apple-darwin',
	'darwin-x64': 'x86_64-apple-darwin',
	'freebsd-x64': 'x86_64-unknown-freebsd',
	'linux-arm-gnueabihf': 'armv7-unknown-linux-gnueabihf',
	'linux-arm64-gnu': 'aarch64-unknown-linux-gnu',
	'linux-arm64-musl': 'aarch64-unknown-linux-musl',
	'linux-x64-gnu': 'x86_64-unknown-linux-gnu',
	'linux-x64-musl': 'x86_64-unknown-linux-musl',
	'win32-arm64-msvc': 'aarch64-pc-windows-msvc',
	'win32-ia32-msvc': 'i686-pc-windows-msvc',
	'win32-x64-msvc': 'x86_64-pc-windows-msvc',
}

const bindings = {
	'runtime-rs': ['generateRuntimeJs'],
	'resolutions-rs': ['moduleFactoryJs', 'resolveImportsJs'],
}

for (const [family, exports] of Object.entries(bindings)) {
	const root = new URL(`../packages/${family}/`, import.meta.url)
	const read = (path) => readFileSync(new URL(path, root), 'utf8')
	const { name, napi } = JSON.parse(read('package.json'))
	const loader = new Script(read('index.js'), { filename: `${family}/index.js` })
	const binary = `tevm_${family.replace('-', '_')}`
	test(`${family} publishes one manifest per supported Rust target`, () => {
		assert.equal(name, `@tevm/${family}`)
		assert.equal(napi.packageName, name)
		assert.equal(napi.binaryName, binary)
		assert.deepEqual([...napi.targets].sort(), Object.values(targets).sort())
		const directories = readdirSync(new URL('npm/', root), { withFileTypes: true }).filter((d) => d.isDirectory())
		assert.deepEqual(directories.map((d) => d.name).sort(), Object.keys(targets).sort())
	})

	for (const target of Object.keys(targets)) {
		test(`${family} loads the local binding or the matching npm package on ${target}`, () => {
			const [platform, arch, abi] = target.split('-')
			const pkg = JSON.parse(read(`npm/${target}/package.json`))
			assert.equal(pkg.name, `${name}-${target}`)
			assert.deepEqual(pkg.os, [platform])
			assert.deepEqual(pkg.cpu, [arch])
			// Only arm64 and x64 ship both glibc and musl variants.
			if (abi === 'gnu' || abi === 'musl') assert.deepEqual(pkg.libc, [abi === 'gnu' ? 'glibc' : 'musl'])
			if (abi === 'gnueabihf' && pkg.libc !== undefined) assert.deepEqual(pkg.libc, ['glibc'])
			assert.equal(pkg.main, `${binary}.${target}.node`)
			assert.deepEqual(pkg.files, [pkg.main])
			assert.equal(pkg.repository.directory, `packages/${family}/npm/${target}`)
			assert.equal(pkg.publishConfig.access, 'public')

			const universal = platform === 'darwin' ? [`./${binary}.darwin-universal.node`, `${name}-darwin-universal`] : []
			const local = `./${pkg.main}`
			for (const available of [local, pkg.name, undefined]) {
				const attempts = []
				const binding = Object.fromEntries(exports.map((key) => [key, Symbol(key)]))
				const module = { exports: {} }
				const load = () =>
					loader.runInNewContext({
						module,
						process: { platform, arch },
						require(id) {
							if (id === 'node:fs') return { readFileSync: () => (abi === 'musl' ? 'musl libc' : 'GNU libc') }
							attempts.push(id)
							if (id === available) return binding
							throw new Error(`Missing ${id}`)
						},
					})
				if (available === undefined) {
					assert.throws(load, { message: 'Failed to load native binding' })
					assert.deepEqual(module.exports, {})
				} else {
					load()
					assert.deepEqual(module.exports, binding)
				}
				assert.deepEqual(attempts, [...universal, local, ...(available === local ? [] : [pkg.name])])
			}
		})
	}
}
