[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / SolcInputSource

# Type Alias: SolcInputSource\<T\>

> **SolcInputSource**\<`T`\> = `object` & (\{ `ast`: `T` *extends* `"SolidityAST"` ? [`SolcAst`](SolcAst.md) : `never`; \} \| \{ `urls`: `string`[]; \} \| \{ `content`: `T` *extends* `"SolidityAST"` ? `never` : `string`; \})

Defined in: [solcTypes.ts:15](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L15)

## Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| <a id="type-parameter-t"></a> `T` *extends* [`SolcLanguage`](SolcLanguage.md) | [`SolcLanguage`](SolcLanguage.md) |

## Type Declaration

### keccak256?

> `optional` **keccak256?**: `HexNumber`
