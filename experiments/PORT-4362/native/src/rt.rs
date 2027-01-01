//! What a libc would normally supply: a heap, the four memory functions that the compiler
//! calls, and a panic handler. Not used by the host unit tests.

use crate::sys;
use core::alloc::{GlobalAlloc, Layout};
use core::arch::asm;
use core::cell::UnsafeCell;
use core::ffi::c_void;
use core::ptr::{null_mut, read_unaligned, write_unaligned};
use core::sync::atomic::{AtomicBool, Ordering};

const CHUNK: usize = 1 << 18;
const LARGEST: usize = 1 << 15;
const CLASSES: usize = 40;

/// Size classes: every 16 bytes up to 128, then four per doubling up to 32 KiB.
fn class_of(size: usize) -> (usize, usize) {
    if size <= 128 {
        let index = size.div_ceil(16).max(1);
        return (index - 1, index * 16);
    }
    let shift = usize::BITS as usize - 1 - (size - 1).leading_zeros() as usize - 2;
    let quarter = (size - 1) >> shift; // 4..=7
    (8 + (shift - 5) * 4 + (quarter - 4), (quarter + 1) << shift)
}

struct State {
    free: [*mut u8; CLASSES],
    /// Unused rest of the newest chunk.
    next: *mut u8,
    left: usize,
    /// Newest chunk. The first word of each chunk points to the one before it.
    chunk: *mut u8,
    live: usize,
}

/// A small heap that returns its memory to the kernel whenever the last small block is freed.
///
/// The host process has its own allocator, and this one never touches it. Blocks over 32 KiB
/// are separate mappings.
pub struct Heap {
    busy: AtomicBool,
    state: UnsafeCell<State>,
}

// SAFETY: `state` is only reached through `lock`.
unsafe impl Sync for Heap {}

impl Heap {
    pub const fn new() -> Self {
        let state = State { free: [null_mut(); CLASSES], next: null_mut(), left: 0, chunk: null_mut(), live: 0 };
        Heap { busy: AtomicBool::new(false), state: UnsafeCell::new(state) }
    }

    fn lock<R>(&self, job: impl FnOnce(&mut State) -> R) -> R {
        let mut spins = 0;
        while self.busy.compare_exchange_weak(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
            spins += 1;
            if spins % 64 == 0 {
                sys::yield_now();
            }
            core::hint::spin_loop();
        }
        // SAFETY: `busy` admits one thread at a time.
        let result = job(unsafe { &mut *self.state.get() });
        self.busy.store(false, Ordering::Release);
        result
    }
}

// SAFETY: blocks are disjoint, at least `size` bytes, and aligned to 16 (small) or to a page (large).
unsafe impl GlobalAlloc for Heap {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if layout.align() > 16 {
            return null_mut();
        }
        if layout.size() > LARGEST {
            return sys::map(layout.size());
        }
        let (class, size) = class_of(layout.size());
        self.lock(|state| {
            let reused = state.free[class];
            if !reused.is_null() {
                state.free[class] = *(reused as *mut *mut u8);
            } else if state.left < size {
                let chunk = sys::map(CHUNK);
                if chunk.is_null() {
                    return null_mut();
                }
                *(chunk as *mut *mut u8) = state.chunk;
                state.chunk = chunk;
                state.next = chunk.add(16);
                state.left = CHUNK - 16;
            }
            state.live += 1;
            if !reused.is_null() {
                return reused;
            }
            let block = state.next;
            state.next = block.add(size);
            state.left -= size;
            block
        })
    }

    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        if layout.size() > LARGEST {
            return sys::unmap(block, layout.size());
        }
        let (class, _) = class_of(layout.size());
        self.lock(|state| {
            state.live -= 1;
            if state.live > 0 {
                *(block as *mut *mut u8) = state.free[class];
                state.free[class] = block;
                return;
            }
            while !state.chunk.is_null() {
                let older = *(state.chunk as *mut *mut u8);
                sys::unmap(state.chunk, CHUNK);
                state.chunk = older;
            }
            state.free = [null_mut(); CLASSES];
            state.next = null_mut();
            state.left = 0;
        })
    }
}

#[global_allocator]
static HEAP: Heap = Heap::new();

#[panic_handler]
fn panic(info: &core::panic::PanicInfo) -> ! {
    crate::napi::fatal(info.location().map_or("unknown", |l| l.file()), info.location().map_or(0, |l| l.line()))
}

/// The precompiled `alloc` refers to the two unwinder symbols. Panics abort, so nothing unwinds.
#[no_mangle]
extern "C" fn rust_eh_personality() {}
#[no_mangle]
extern "C" fn _Unwind_Resume() -> ! {
    panic!()
}

/// The precompiled atomics ask libc for the CPU features. "None" selects the ARMv8.0 instructions,
/// which every arm64 CPU has.
#[cfg(target_arch = "aarch64")]
#[no_mangle]
extern "C" fn getauxval(_: usize) -> usize {
    0
}

type Block = [u64; 2];

/// Stops the optimiser from turning a copy loop back into a call to `memcpy`.
#[inline(always)]
fn opaque() {
    // SAFETY: an empty instruction sequence.
    unsafe { asm!("", options(nostack, preserves_flags)) };
}

/// # Safety
/// As `memcpy(3)`.
#[no_mangle]
pub unsafe extern "C" fn memcpy(target: *mut c_void, source: *const c_void, n: usize) -> *mut c_void {
    let (to, from) = (target as *mut u8, source as *const u8);
    if n >= 16 {
        let mut i = 0;
        while i + 16 <= n {
            write_unaligned(to.add(i) as *mut Block, read_unaligned(from.add(i) as *const Block));
            i += 16;
            opaque();
        }
        write_unaligned(to.add(n - 16) as *mut Block, read_unaligned(from.add(n - 16) as *const Block));
    } else if n >= 8 {
        let last = read_unaligned(from.add(n - 8) as *const u64);
        write_unaligned(to as *mut u64, read_unaligned(from as *const u64));
        write_unaligned(to.add(n - 8) as *mut u64, last);
    } else {
        for i in 0..n {
            *to.add(i) = *from.add(i);
            opaque();
        }
    }
    target
}

/// # Safety
/// As `memmove(3)`.
#[no_mangle]
pub unsafe extern "C" fn memmove(target: *mut c_void, source: *const c_void, n: usize) -> *mut c_void {
    let (to, from) = (target as *mut u8, source as *const u8);
    let ahead = (to as usize).wrapping_sub(from as usize);
    if ahead >= n {
        // `to` is before `from`, or the ranges do not overlap: copy upwards.
        let mut i = 0;
        while i + 8 <= n {
            write_unaligned(to.add(i) as *mut u64, read_unaligned(from.add(i) as *const u64));
            i += 8;
            opaque();
        }
        while i < n {
            *to.add(i) = *from.add(i);
            i += 1;
            opaque();
        }
    } else {
        let mut i = n;
        while i >= 8 {
            i -= 8;
            write_unaligned(to.add(i) as *mut u64, read_unaligned(from.add(i) as *const u64));
            opaque();
        }
        while i > 0 {
            i -= 1;
            *to.add(i) = *from.add(i);
            opaque();
        }
    }
    target
}

/// # Safety
/// As `memset(3)`.
#[no_mangle]
pub unsafe extern "C" fn memset(target: *mut c_void, byte: i32, n: usize) -> *mut c_void {
    let to = target as *mut u8;
    let word = u64::from(byte as u8) * 0x0101_0101_0101_0101;
    let mut i = 0;
    while i + 8 <= n {
        write_unaligned(to.add(i) as *mut u64, word);
        i += 8;
        opaque();
    }
    while i < n {
        *to.add(i) = byte as u8;
        i += 1;
        opaque();
    }
    target
}

/// # Safety
/// As `memcmp(3)`.
#[no_mangle]
pub unsafe extern "C" fn memcmp(left: *const c_void, right: *const c_void, n: usize) -> i32 {
    let (a, b) = (left as *const u8, right as *const u8);
    let mut i = 0;
    while i + 8 <= n {
        let (x, y) = (read_unaligned(a.add(i) as *const u64), read_unaligned(b.add(i) as *const u64));
        if x != y {
            return if x.swap_bytes() < y.swap_bytes() { -1 } else { 1 };
        }
        i += 8;
        opaque();
    }
    while i < n {
        let (x, y) = (*a.add(i), *b.add(i));
        if x != y {
            return i32::from(x) - i32::from(y);
        }
        i += 1;
        opaque();
    }
    0
}

/// # Safety
/// As `bcmp(3)`.
#[no_mangle]
pub unsafe extern "C" fn bcmp(left: *const c_void, right: *const c_void, n: usize) -> i32 {
    memcmp(left, right, n)
}
