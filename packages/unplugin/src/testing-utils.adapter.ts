import { tevmUnplugin } from './index.js'

// The factory returns function hooks. Narrow unplugin's wider (function | object)
// hook union to the concrete adapter surface that these host fixtures consume.
export type HostResult = { id: string; external?: boolean | string; meta?: unknown }
export type HostResolve = (
	id: string,
	importer: string | undefined,
	opts: Record<string, unknown>,
) => Promise<HostResult | null>
export type NativeOptions = {
	importer: string
	namespace: string
	resolveDir: string
	kind: string
	pluginData?: unknown
}
export type NativeResult = { path: string; namespace: string; external: boolean; errors: unknown[] }
export type NativeResolve = (path: string, opts: NativeOptions) => Promise<NativeResult>
type Callback = (args: NativeOptions & { path: string }) => Promise<{ path: string } | undefined>
export interface Adapter {
	enforce: string
	loadInclude: (id: string) => boolean
	resolveId: (
		this: { resolve?: HostResolve } | undefined,
		id: string,
		importer?: string,
		opts?: Record<string, unknown>,
	) => Promise<string | HostResult | null>
	buildStart: () => Promise<void>
	load: (this: { addWatchFile: (id: string) => void }, id: string) => Promise<string>
	esbuild: {
		setup: (build: { resolve: NativeResolve; onResolve: (opts: { filter: RegExp }, cb: Callback) => void }) => void
	}
}
export function adapter(
	framework: 'rollup' | 'vite' | 'webpack' | 'rspack' | 'esbuild',
	options: Parameters<typeof tevmUnplugin>[0] = {},
) {
	return tevmUnplugin(options, { framework } as Parameters<typeof tevmUnplugin>[1]) as unknown as Adapter
}
export function native(resolve: NativeResolve) {
	const hooks: Array<{ filter: RegExp; invoke: Callback }> = []
	adapter('esbuild').esbuild.setup({
		resolve,
		onResolve: ({ filter }, invoke) => {
			hooks.push({ filter, invoke })
		},
	})
	const pick = (id: string) => hooks.find((h) => h.filter.test(id))!
	return { hooks, sidecar: pick('Entry.sol'), contract: pick('@tevm/contract') }
}
