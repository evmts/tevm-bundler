/** Linear memory layout shared by the compiler and the host. */
export const CTX = 0x100 // 32-byte little-endian words, one per context opcode
export const SCRATCH = 0x400 // operands at +0, +32, +64; result at +96
export const TOPICS = 0x500
export const DIVISION = 0x600
export const ZERO = 0x700 // never written
export const SHIFT = 0x800
export const JUMPS = 0x1000 // u16 per code byte: trace index + 1
export const CODE = 0x21000
export const MAX_CODE = 0x10000
export const STACK = 0x32000
export const CALLDATA = 0x40000
export const MAX_CALLDATA = 0x40000
export const MEMO = 0x90000
export const JOURNAL = 0x110000
export const CHECKPOINT = 0x130000
export const INSERTED = 0x150000
export const SLOTS = 0x170000
export const SLOT_COUNT = 0x8000
export const SLOT_SIZE = 160
export const MEMORY = 0x670000
export const PAGES = (MEMORY >> 16) + 4

/** Context opcode -> word index at CTX. */
export const CONTEXT = {
	48: 0, // ADDRESS
	50: 1, // ORIGIN
	51: 2, // CALLER
	52: 3, // CALLVALUE
	58: 4, // GASPRICE
	65: 5, // COINBASE
	66: 6, // TIMESTAMP
	67: 7, // NUMBER
	68: 8, // PREVRANDAO
	69: 9, // GASLIMIT
	70: 10, // CHAINID
	71: 11, // SELFBALANCE
	72: 12, // BASEFEE
	74: 13, // BLOBBASEFEE
}

/** `status` global values. Everything from HALT up aborts the call with a trap. */
export const STATUS = { OK: 0, HALT: 3, UNSUPPORTED: 4, CAPACITY: 5, UNTRANSLATED: 6 }
