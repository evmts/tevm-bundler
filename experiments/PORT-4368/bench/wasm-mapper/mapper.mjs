// The same crate as WebAssembly, to show what a native build adds over a portable one.
import { readFileSync } from 'node:fs'
import { WASI } from 'node:wasi'

const wasi = new WASI({ version: 'preview1', args: ['solmap', ...process.argv.slice(2)], preopens: { '/': '/' } })
const module = await WebAssembly.compile(readFileSync(new URL('./solmap.wasm', import.meta.url)))
wasi.start(await WebAssembly.instantiate(module, wasi.getImportObject()))
