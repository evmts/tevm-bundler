import type { RspackPluginInstance } from '@rspack/core'
import type { SolcVersions } from '@tevm/solc'

/** @inline */
export type RspackPluginFactory = (options?: { solc?: SolcVersions }) => RspackPluginInstance
