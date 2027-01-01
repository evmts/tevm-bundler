//! Global allocator over `mmap`.
//!
//! A graph query allocates many small objects and then drops all of them, so small requests
//! take the next bytes of a chunk and chunks are recycled when nothing is live. Neither libc's
//! allocator is involved: musl's `malloc` serialises threads and glibc's differs from it, and
//! using one of them would tie the file to that libc.

use crate::sys::memory;
use core::alloc::{GlobalAlloc, Layout};
use core::cell::UnsafeCell;
use core::ptr::null_mut;
use core::sync::atomic::{AtomicBool, Ordering};

const CHUNK: usize = 1 << 20;
/// Requests of this size get their own mapping, which `mremap` grows without copying.
const LARGE: usize = 1 << 17;
const HEADER: usize = 16;

struct State {
    /// Newest chunk. Its first word links to the previous chunk.
    chunk: *mut u8,
    next: usize,
    end: usize,
    live: usize,
}

pub struct Arena {
    locked: AtomicBool,
    state: UnsafeCell<State>,
}

// SAFETY: `state` is only reached through `with`, which holds the lock.
unsafe impl Sync for Arena {}

const fn pages(len: usize) -> usize {
    (len + 4095) & !4095
}

impl Arena {
    pub const fn new() -> Self {
        let state = State {
            chunk: null_mut(),
            next: 0,
            end: 0,
            live: 0,
        };
        Arena {
            locked: AtomicBool::new(false),
            state: UnsafeCell::new(state),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        // Contended only when two Node workers run a query at the same moment.
        let mut spins = 0u32;
        while self.locked.swap(true, Ordering::Acquire) {
            spins += 1;
            if spins.is_multiple_of(64) {
                memory::yield_now();
            }
            core::hint::spin_loop();
        }
        // SAFETY: the lock gives exclusive access.
        let out = f(unsafe { &mut *self.state.get() });
        self.locked.store(false, Ordering::Release);
        out
    }
}

impl State {
    unsafe fn alloc(&mut self, layout: Layout) -> *mut u8 {
        let mut at = (self.next + layout.align() - 1) & !(layout.align() - 1);
        if at + layout.size() > self.end || self.chunk.is_null() {
            let chunk = memory::map(CHUNK);
            if chunk.is_null() {
                return chunk;
            }
            *chunk.cast::<*mut u8>() = self.chunk;
            self.chunk = chunk;
            self.end = chunk as usize + CHUNK;
            at = (chunk as usize + HEADER + layout.align() - 1) & !(layout.align() - 1);
        }
        self.next = at + layout.size();
        self.live += 1;
        at as *mut u8
    }

    unsafe fn free(&mut self, ptr: *mut u8, layout: Layout) {
        if ptr as usize + layout.size() == self.next {
            self.next = ptr as usize;
        }
        self.live -= 1;
        if self.live == 0 {
            // Nothing points into any chunk. Keep one for the next query.
            let mut old = *self.chunk.cast::<*mut u8>();
            while !old.is_null() {
                let previous = *old.cast::<*mut u8>();
                memory::unmap(old, CHUNK);
                old = previous;
            }
            *self.chunk.cast::<*mut u8>() = null_mut();
            self.next = self.chunk as usize + HEADER;
        }
    }
}

// SAFETY: blocks are disjoint, aligned (alignment never exceeds a page here), and stay mapped
// until they are freed.
unsafe impl GlobalAlloc for Arena {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if layout.size() >= LARGE {
            return memory::map(pages(layout.size()));
        }
        self.with(|state| state.alloc(layout))
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if layout.size() >= LARGE {
            return memory::unmap(ptr, pages(layout.size()));
        }
        self.with(|state| state.free(ptr, layout))
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if layout.size() >= LARGE && size >= LARGE {
            return memory::remap(ptr, pages(layout.size()), pages(size));
        }
        let grown = size < LARGE
            && layout.size() < LARGE
            && self.with(|state| {
                let last = ptr as usize + layout.size() == state.next;
                let fits = last && ptr as usize + size <= state.end;
                if fits {
                    state.next = ptr as usize + size;
                }
                fits
            });
        if grown {
            return ptr;
        }
        let new = self.alloc(Layout::from_size_align_unchecked(size, layout.align()));
        if !new.is_null() {
            core::ptr::copy_nonoverlapping(ptr, new, size.min(layout.size()));
            self.dealloc(ptr, layout);
        }
        new
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::vec::Vec;

    /// Random alloc/realloc/free traffic from several threads. Every block carries a pattern
    /// that would be damaged by an overlap.
    #[test]
    fn blocks_never_overlap_and_chunks_are_recycled() {
        let arena = &Arena::new();
        std::thread::scope(|scope| {
            for seed in 1..5u64 {
                scope.spawn(move || {
                    let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
                    let mut blocks: Vec<(*mut u8, Layout, u8)> = Vec::new();
                    let check = |(ptr, layout, tag): (*mut u8, Layout, u8)| unsafe {
                        let bytes = core::slice::from_raw_parts(ptr, layout.size());
                        assert!(bytes.iter().all(|&b| b == tag));
                    };
                    for step in 0..4000u32 {
                        x ^= x << 13;
                        x ^= x >> 7;
                        x ^= x << 17;
                        let size = if x % 97 == 0 {
                            LARGE + (x >> 20) as usize % 9000
                        } else {
                            1 + (x >> 20) as usize % 700
                        };
                        let align = 1 << ((x >> 40) % 6);
                        let tag = step as u8;
                        let slot = (x >> 8) as usize % blocks.len().max(1);
                        unsafe {
                            if blocks.len() < 40 || x % 3 == 0 {
                                let layout = Layout::from_size_align(size, align).unwrap();
                                let ptr = arena.alloc(layout);
                                assert_eq!(ptr as usize % align, 0);
                                ptr.write_bytes(tag, size);
                                blocks.push((ptr, layout, tag));
                            } else if x % 3 == 1 {
                                let (ptr, layout, old) = blocks[slot];
                                check(blocks[slot]);
                                let new = arena.realloc(ptr, layout, size);
                                let kept =
                                    core::slice::from_raw_parts(new, size.min(layout.size()));
                                assert!(kept.iter().all(|&b| b == old));
                                new.write_bytes(tag, size);
                                blocks[slot] = (
                                    new,
                                    Layout::from_size_align(size, layout.align()).unwrap(),
                                    tag,
                                );
                            } else {
                                let block = blocks.swap_remove(slot);
                                check(block);
                                arena.dealloc(block.0, block.1);
                            }
                        }
                    }
                    for block in blocks {
                        check(block);
                        unsafe { arena.dealloc(block.0, block.1) };
                    }
                });
            }
        });
        arena.with(|state| {
            assert_eq!(state.live, 0);
            assert_eq!(state.next, state.chunk as usize + HEADER);
            assert!(unsafe { *state.chunk.cast::<*mut u8>() }.is_null());
        });
    }
}
