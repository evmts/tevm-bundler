import { resolveImports } from '@tevm/resolutions'
import { gen, orElseSucceed } from 'effect/Effect'

/**
 * The cache checks the old files, but a nearer package or an earlier library may
 * now satisfy an import. Resolve the original specifiers from each importer,
 * including transitive ones. Rewritten code already names the old targets.
 * Unresolvable targets cause a miss so compilation can report the current error.
 * @param {import('@tevm/compiler').ResolvedArtifacts['modules']} modules
 * @param {import('@tevm/config').ResolvedCompilerConfig} config
 * @param {boolean} sync
 */
export const hasCurrentImports = (modules, config, sync) =>
	gen(function* () {
		for (const { id, rawCode, importedIds } of Object.values(modules)) {
			if (importedIds.length === 0) continue
			if (rawCode === null) return false
			const imports = yield* resolveImports(id, rawCode, config.remappings, config.libs, sync)
			if (imports.length !== importedIds.length || imports.some(({ absolute }, i) => absolute !== importedIds[i])) {
				return false
			}
		}
		return true
	}).pipe(orElseSucceed(() => false))
