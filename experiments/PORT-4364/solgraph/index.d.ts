export interface ResolvedImport {
	original: string
	absolute: string
	updated: string
}

export interface Module {
	id: string
	code: string
	rawCode: string
	importedIds: Array<string>
}

/** Pairs keep their order: the first of two equal prefixes wins. */
export type Remappings = ReadonlyArray<readonly [string, string]> | Record<string, string>

export interface GraphOptions {
	/** Files that changed, absolute or relative to the working directory. */
	changed?: ReadonlyArray<string>
	remappings?: Remappings | null
	libs?: ReadonlyArray<string>
}

export interface Graph {
	/** Every reachable file, entries first, in a stable order. */
	files: Array<string>
	/** `imports[i]` lists the indexes into `files` that `files[i]` imports. */
	imports: Array<Array<number>>
	entries: Array<string>
	/** Entries that reach a changed file, or whose graph is incomplete. */
	affected: Array<string>
	errors: Array<{ file: string; code: 'SOLGRAPH_READ' | 'SOLGRAPH_SYNTAX' | 'SOLGRAPH_UNRESOLVED'; message: string }>
}

/** Scans every file or directory in `roots` and everything it imports, reading each file once. */
export declare function graph(roots: ReadonlyArray<string>, options?: GraphOptions): Graph

export declare function resolveImports(
	filePath: string,
	code: string,
	remappings?: Remappings | null,
	libs?: ReadonlyArray<string> | null,
): Array<ResolvedImport>

export declare function moduleFactory(
	filePath: string,
	code: string,
	remappings?: Remappings | null,
	libs?: ReadonlyArray<string> | null,
): Record<string, Module>

export declare function resolveImportsJs(
	filePath: string,
	code: string,
	remappings?: ReadonlyArray<readonly [string, string]> | null,
	libs?: ReadonlyArray<string> | null,
): Promise<Array<ResolvedImport>>

export declare function moduleFactoryJs(
	filePath: string,
	code: string,
	remappings?: ReadonlyArray<readonly [string, string]> | null,
	libs?: ReadonlyArray<string> | null,
): Promise<Record<string, Module>>
