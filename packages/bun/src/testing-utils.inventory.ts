import { compiled, type Graph } from './testing-utils.hooks.js'
export const contents = new Map<string, string>()
export const probes: string[] = []
export const reads: string[] = []
export const calls: Array<[string, boolean]> = []
export function reset(): void {
	contents.clear()
	probes.length = reads.length = calls.length = 0
}
export function file(path: string): { exists: () => Promise<boolean>; text: () => Promise<string> } {
	return {
		exists: async () => {
			probes.push(path)
			return contents.has(path)
		},
		text: async () => {
			reads.push(path)
			return contents.get(path)!
		},
	}
}
export async function compile(path: string, _dir: string, _ast: boolean, bytecode: boolean): Promise<Graph> {
	calls.push([path, bytecode])
	return compiled(bytecode ? 'script' : 'plain', path)
}
