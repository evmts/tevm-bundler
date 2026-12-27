const { copyFile, mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

// Stage only the bundled runtime. The workspace name and development-only
// dependencies are not valid VS Code extension metadata for vsce.
async function packDevelopmentExtension(root, createVSIX) {
	const { scripts, publishConfig, devDependencies, ...manifest } = require(join(root, 'package.json'))
	manifest.name = 'tevm-language-features-dev'
	manifest.displayName += ' (Development)'

	const cwd = await mkdtemp(join(tmpdir(), 'tevm-vscode-'))
	try {
		await mkdir(join(cwd, 'dist'))
		for (const file of ['README.md', 'CHANGELOG.md', 'dist/client.js', 'dist/server.js']) {
			await copyFile(join(root, file), join(cwd, file))
		}
		await copyFile(join(root, '../../LICENSE'), join(cwd, 'LICENSE'))
		await writeFile(join(cwd, 'package.json'), JSON.stringify(manifest, null, '\t'))
		await createVSIX({
			cwd,
			packagePath: join(root, 'dist', `${manifest.name}.vsix`),
			preRelease: true,
			dependencies: false,
		})
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
}

if (require.main === module) {
	packDevelopmentExtension(join(__dirname, '..'), require('vsce').createVSIX).catch((error) => {
		console.error(error)
		process.exitCode = 1
	})
}

module.exports = { packDevelopmentExtension }
