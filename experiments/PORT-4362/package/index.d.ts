export interface JsModule {
	id: string
	code: string
	rawCode: string
	importedIds: Array<string>
}

export interface JsResolvedImport {
	original: string
	absolute: string
	updated: string
}

type Arguments = [
	filePath: string,
	code: string,
	remappings?: Array<[string, string]> | undefined | null,
	libs?: Array<string> | undefined | null,
]

/** Drop-in for `@tevm/resolutions-rs`. Keys are in breadth-first source order. */
export declare function moduleFactoryJs(...args: Arguments): Promise<Record<string, JsModule>>
/** Drop-in for `@tevm/resolutions-rs`. */
export declare function resolveImportsJs(...args: Arguments): Promise<Array<JsResolvedImport>>
/** For callers that cannot wait, such as `tsserver` plugins and `require` hooks. */
export declare function moduleFactorySync(...args: Arguments): Record<string, JsModule>
export declare function resolveImportsSync(...args: Arguments): Array<JsResolvedImport>

export declare const engine: { kind: 'native' | 'portable'; reason: Error | undefined }
