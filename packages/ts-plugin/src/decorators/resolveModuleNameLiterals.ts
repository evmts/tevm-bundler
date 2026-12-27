import { createHostDecorator } from '../factories/index.js'
import { solidityModuleResolver } from '../utils/index.js'

const getMatchingRemapping = (
	remappings: Readonly<Record<string, string>>,
	moduleName: string,
): [string, string] | undefined => {
	return Object.entries(remappings)
		.filter(([from]) => moduleName.startsWith(from))
		.sort(([a], [b]) => b.length - a.length)[0]
}

/** Resolve Solidity declarations without disabling the host's TypeScript resolver. */
export const resolveModuleNameLiteralsDecorator = createHostDecorator((createInfo, ts, logger, config) => {
	const host = createInfo.languageServiceHost
	const resolve = (moduleName: string, containingFile: string) => {
		const remapping = getMatchingRemapping(config.remappings, moduleName)
		const remappedName = remapping ? remapping[1] + moduleName.slice(remapping[0].length) : moduleName
		try {
			const resolved = solidityModuleResolver(remappedName, ts, createInfo, containingFile, {
				isRemapped: remapping !== undefined,
				projectRoot: createInfo.project.getCurrentDirectory?.(),
			})
			if (resolved?.resolvedFileName?.endsWith('.sol')) {
				// A sidecar is a real TypeScript file with its own snapshot and version.
				for (const extension of [ts.Extension.Ts, ts.Extension.Dts]) {
					const resolvedFileName = resolved.resolvedFileName + extension
					if (host.fileExists?.(resolvedFileName)) return { ...resolved, extension, resolvedFileName }
				}
			}
			return resolved
		} catch (e) {
			logger.error(e as string)
			return undefined
		}
	}

	// Installing a literal resolver would hide this legacy hook from TypeScript.
	if (!host.resolveModuleNameLiterals && host.resolveModuleNames) {
		const legacy = host.resolveModuleNames.bind(host)
		return {
			resolveModuleNames: (names, from, ...rest) => {
				const modules = legacy(names, from, ...rest)
				return names.map((name, index) => resolve(name, from) ?? modules[index])
			},
		}
	}
	return {
		resolveModuleNameLiterals: (names, from, ...rest) => {
			const modules = host.resolveModuleNameLiterals?.(names, from, ...rest)
			const [redirect, options, source] = rest
			return names.map((literal, index) => {
				const resolvedModule = resolve(literal.text, from)
				if (resolvedModule) return { resolvedModule }
				if (modules) return modules[index]
				const mode = ts.getModeForUsageLocation(source, literal, redirect?.commandLine.options ?? options)
				return ts.resolveModuleName(literal.text, from, options, host, undefined, redirect, mode)
			})
		},
	}
})
