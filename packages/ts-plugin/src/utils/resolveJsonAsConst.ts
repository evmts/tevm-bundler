import { isAbsolute, relative } from 'node:path'
import { minimatch } from 'minimatch'

// The snapshot and its parser must agree. A generated export is TypeScript, even for a .json path.
export const matchesJsonAsConst = (patterns: readonly string[], file: string, cwd?: string) => {
	if (!file.endsWith('.json') || !patterns?.length) return false
	const path = file.replaceAll('\\', '/')
	const local = cwd && isAbsolute(file) ? relative(cwd, file).replaceAll('\\', '/') : path
	return patterns.some((pattern) => minimatch(local, pattern) || (local !== path && minimatch(path, pattern)))
}

/**
 * Resolves JSON files as const if they match the config
 * @param config The configuration object
 * @param jsonFilePath The path to the JSON file
 * @param fao File Access Object
 * @param languageServiceHost The language service host
 * @param ts TypeScript object
 * @returns A script snapshot or undefined
 */
export const resolveJsonAsConst = (config: any, jsonFilePath: string, fao: any, languageServiceHost: any, ts: any) => {
	if (matchesJsonAsConst(config.jsonAsConst, jsonFilePath, languageServiceHost.getCurrentDirectory?.())) {
		// Register the underlying JSON file with tsserver before substituting its text.
		const snapshot = languageServiceHost.getScriptSnapshot(jsonFilePath)
		const jsonString = snapshot?.getText?.(0, snapshot.getLength()) ?? fao.readFileSync(jsonFilePath, 'utf8')
		return ts.ScriptSnapshot.fromString(`export default ${jsonString} as const`)
	}
	return languageServiceHost.getScriptSnapshot(jsonFilePath)
}
