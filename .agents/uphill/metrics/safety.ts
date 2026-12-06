import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const out = process.env['UPHILL_METRICS']
if (!out) {
	console.error('UPHILL_METRICS is not set')
	process.exit(1)
}

const lines: string[] = []
const quote = (text: string) => JSON.stringify(text)
const python = (...args: string[]) =>
	spawnSync('python3', ['scripts/check-safety-audit.py', ...args], { encoding: 'utf8' })

// 1. SAFETY.md agrees with production source.
const audit = python()
const firstFailure = audit.stderr.split('\n').find((line) => line.startsWith('FAIL:'))
lines.push(
	audit.status === 0
		? 'safety-audit-drift SAFETY.md pass'
		: `safety-audit-drift SAFETY.md fail note ${quote(firstFailure ?? 'check-safety-audit.py failed')}`,
)

// 2-4. Per-file operation counts from the same scanner the audit uses.
const scan = python('--dump-json')
if (scan.status !== 0) {
	console.error(scan.stderr)
	process.exit(1)
}
const files: Record<string, string> = JSON.parse(scan.stdout).files
const count = (signature: string, category: string) =>
	Number(new RegExp(`(?:^|, )${category}:(\\d+)`).exec(signature)?.[1] ?? 0)

let panicSites = 0
let evalFiles = 0
for (const [file, signature] of Object.entries(files)) {
	if (count(signature, 'code-eval') > 0) {
		evalFiles++
		lines.push(`no-code-eval ${file} fail note ${quote('evaluates a string as code')}`)
	}
	if (file.endsWith('.rs')) {
		panicSites += count(signature, 'panic-site')
		if (count(signature, 'unsafe') > 0) lines.push(`rust-unsafe-blocks ${file} ${count(signature, 'unsafe')}`)
	}
}
if (evalFiles === 0) lines.push('no-code-eval packages pass')
lines.push(`rust-panic-sites ${panicSites}`)

appendFileSync(out, `${lines.join('\n')}\n`)
