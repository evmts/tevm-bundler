const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { test } = require('node:test')

test('the usage example resolves a local dependency and loads both modules', () => {
	const output = execFileSync(process.execPath, [join(__dirname, '../examples/usage.js')], { encoding: 'utf8' })
	assert.match(output, /Direct imports: .*\.\/Base\.sol/)
	assert.match(output, /^Modules: 2$/m)
})
