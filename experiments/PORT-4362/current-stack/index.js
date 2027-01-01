// The best packaging that today's stack allows without touching its Rust code: every Linux binary in
// one package, and no libc detection. A binary for the other libc fails to load, so the loader tries
// both. `test/install-matrix.mjs` copies the binaries next to this file.

const errors = []
const load = () => {
	for (const libc of ['musl', 'gnu']) {
		try {
			return require(`./tevm_resolutions_rs.linux-${process.arch}-${libc}.node`)
		} catch (error) {
			errors.push(error)
		}
	}
	throw new AggregateError(errors, 'Failed to load native binding')
}

module.exports = load()
