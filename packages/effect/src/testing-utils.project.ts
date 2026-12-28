import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const project = () => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-effect-'))
	const put = (id: string, contents: string) => {
		const path = join(root, id)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, contents)
		return path
	}
	const remove = () => rmSync(root, { recursive: true, force: true })
	return { root, put, remove }
}
