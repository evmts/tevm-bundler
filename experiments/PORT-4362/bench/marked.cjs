// One call between two marker syscalls, for counting system calls from the outside.
//   strace -f node marked.cjs <engine> <entry> 2>&1 | node count.mjs
//   qemu-aarch64-static -strace node marked.cjs <engine> <entry> 2>&1 | node count.mjs
'use strict'
const { existsSync, readFileSync } = require('node:fs')
const { moduleFactoryJs } = require(process.argv[2])
const code = readFileSync(process.argv[3], 'utf8')
existsSync('/marker-begin')
moduleFactoryJs(process.argv[3], code, [], []).then(() => existsSync('/marker-end'))
