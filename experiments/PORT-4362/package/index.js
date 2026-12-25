// Loads the one addon that serves every Linux libc. No libc detection and no optional packages.
'use strict'

const load = () => {
	if (process.platform !== 'linux' || (process.arch !== 'arm64' && process.arch !== 'x64')) return undefined
	try {
		return require(`./prebuilds/linux-${process.arch}.node`)
	} catch (error) {
		// `--no-addons`, a `noexec` mount, or a tree that was copied without its binaries.
		return Object.defineProperty({}, 'reason', { value: error })
	}
}

const native = load()
const isNative = typeof native?.moduleFactorySync === 'function'
const { moduleFactoryJs, resolveImportsJs, moduleFactorySync, resolveImportsSync } = isNative
	? native
	: require('./portable.js')

module.exports = {
	moduleFactoryJs,
	resolveImportsJs,
	moduleFactorySync,
	resolveImportsSync,
	/** Which engine answers, and why the addon does not when it is `portable`. */
	engine: { kind: isNative ? 'native' : 'portable', reason: isNative ? undefined : native?.reason },
}
