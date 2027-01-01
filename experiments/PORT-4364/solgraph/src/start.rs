//! Process entry for the file run as a command. The kernel starts an ELF file that names no
//! interpreter directly, so this does the dynamic linker's job: apply the relocations.

use alloc::vec::Vec;
use core::slice::from_raw_parts;

core::arch::global_asm!(
    ".globl solgraph_start",
    ".type solgraph_start, @function",
    ".hidden __ehdr_start",
    ".hidden _DYNAMIC",
    "solgraph_start:",
    "xor ebp, ebp",
    "mov rdi, rsp",
    "lea rsi, [rip + __ehdr_start]",
    "lea rdx, [rip + _DYNAMIC]",
    "and rsp, -16",
    "call {start}",
    "ud2",
    start = sym start,
);

/// # Safety
/// Called once by the kernel's initial thread with the initial stack pointer, the load address
/// and the dynamic section.
unsafe extern "C" fn start(stack: *const usize, base: usize, dynamic: *const [usize; 2]) -> ! {
    relocate(base, dynamic);
    run(stack)
}

/// Runs before any relocated pointer is valid, so it uses no static data, no bounds checks and
/// no calls. Node-API symbols stay null: the command never calls them.
#[inline(always)]
unsafe fn relocate(base: usize, dynamic: *const [usize; 2]) {
    const RELA: usize = 7;
    const RELASZ: usize = 8;
    const R_RELATIVE: usize = 8;
    let (mut table, mut size) = (0, 0);
    let mut entry = dynamic;
    while (*entry)[0] != 0 {
        match (*entry)[0] {
            RELA => table = (*entry)[1],
            RELASZ => size = (*entry)[1],
            _ => {}
        }
        entry = entry.add(1);
    }
    let mut rela = (base + table) as *const [usize; 3];
    let end = (base + table + size) as *const [usize; 3];
    while rela < end {
        let [offset, info, addend] = *rela;
        if info & 0xffff_ffff == R_RELATIVE {
            ((base + offset) as *mut usize).write_volatile(base + addend);
        }
        rela = rela.add(1);
    }
}

#[inline(never)]
unsafe fn run(stack: *const usize) -> ! {
    let argc = *stack;
    let argv = from_raw_parts(stack.add(1).cast::<*const u8>(), argc);
    let args: Vec<&[u8]> = argv
        .iter()
        .skip(1)
        .map(|&arg| {
            let mut len = 0;
            while *arg.add(len) != 0 {
                len += 1;
            }
            from_raw_parts(arg, len)
        })
        .collect();
    crate::sys::exit(crate::cli::run(&args))
}
