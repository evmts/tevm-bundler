import type { bunPluginTevm } from './index.js'

export type Plugin = ReturnType<typeof bunPluginTevm>
export type Result = { contents: string; loader?: 'js' | 'ts'; watchFiles: string[] }
export type Load = (input: { path: string }) => Promise<Result>
export type Resolve = (input: { path: string; importer?: string }) => { path: string } | undefined
interface Hook<T> {
	filter: RegExp
	handler: T
}
export interface Hooks {
	loads: Hook<Load>[]
	resolutions: Hook<Resolve>[]
	build: Parameters<Plugin['setup']>[0]
	load: (path: string) => Promise<Result>
	resolve: Resolve
}
export function capture(): Hooks {
	const loads: Hook<Load>[] = []
	const resolutions: Hook<Resolve>[] = []
	const build = {
		onLoad: ({ filter }: { filter: RegExp }, handler: Load) => {
			loads.push({ filter, handler })
		},
		onResolve: ({ filter }: { filter: RegExp }, handler: Resolve) => {
			resolutions.push({ filter, handler })
		},
	} as unknown as Hooks['build']
	return {
		build,
		loads,
		resolutions,
		load: (path) => loads[0]!.handler({ path }),
		resolve: (input) => resolutions[0]!.handler(input),
	}
}
export async function install(plugin: Plugin): Promise<Hooks> {
	const host = capture()
	await plugin.setup(host.build)
	return host
}
export type Graph = { code: string; modules: Record<string, { id: string }> }
export type Compile = (id: string, dir: string, includeAst: boolean, bytecode: boolean) => Promise<Graph>
export function compiled(code: string, ...ids: string[]): Graph {
	return { code, modules: Object.fromEntries(ids.map((id, i) => [`alias-${i}`, { id }])) }
}
