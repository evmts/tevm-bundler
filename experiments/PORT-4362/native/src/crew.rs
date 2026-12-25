//! Shares a loop between the thread that owns the walk and threads that the host lends.
//!
//! The addon starts no thread of its own. Helpers are ordinary Node-API async work, so they run
//! on the host's libuv pool, and the walk is correct with any number of them, including zero.

use crate::graph::Pool;
use crate::sys;
use core::cell::UnsafeCell;
use core::sync::atomic::{AtomicU32, AtomicUsize, Ordering::SeqCst};

/// `gate` after the walk has ended. Other odd values mean that a round is open.
const CLOSED: u32 = u32::MAX;

#[derive(Clone, Copy)]
struct Round {
    context: *const (),
    run: unsafe fn(*const (), usize),
    items: usize,
}

pub struct Crew {
    gate: AtomicU32,
    inside: AtomicU32,
    next: AtomicUsize,
    round: UnsafeCell<Round>,
}

// SAFETY: `round` is written only while the gate is shut and nobody is inside. See `each`.
unsafe impl Sync for Crew {}
unsafe impl Send for Crew {}

unsafe fn nothing(_: *const (), _: usize) {}

impl Crew {
    pub const fn new() -> Self {
        let round = Round { context: core::ptr::null(), run: nothing, items: 0 };
        Crew { gate: AtomicU32::new(0), inside: AtomicU32::new(0), next: AtomicUsize::new(0), round: UnsafeCell::new(round) }
    }

    fn work(&self, round: Round) {
        loop {
            let item = self.next.fetch_add(1, SeqCst);
            if item >= round.items {
                return;
            }
            // SAFETY: each index is handed out once, and the owner waits until everyone has left.
            unsafe { (round.run)(round.context, item) };
        }
    }

    /// Helps with every round until `close`.
    pub fn help(&self) {
        loop {
            let gate = self.gate.load(SeqCst);
            if gate == CLOSED {
                return;
            }
            if gate & 1 == 1 {
                self.inside.fetch_add(1, SeqCst);
                if self.gate.load(SeqCst) == gate {
                    // SAFETY: the gate was open after `inside` was raised, so the owner is still waiting.
                    let round = unsafe { *self.round.get() };
                    self.work(round);
                }
                if self.inside.fetch_sub(1, SeqCst) == 1 {
                    sys::wake_all(&self.inside);
                }
            }
            sys::wait(&self.gate, gate);
        }
    }

    pub fn close(&self) {
        self.gate.store(CLOSED, SeqCst);
        sys::wake_all(&self.gate);
    }
}

impl Pool for &Crew {
    fn each<T: Send, F: Fn(&mut T) + Sync>(&self, items: &mut [T], job: F) {
        if items.len() < 2 {
            return items.iter_mut().for_each(job);
        }
        struct Context<'a, T, F>(*mut T, &'a F);
        unsafe fn run<T, F: Fn(&mut T)>(context: *const (), item: usize) {
            // SAFETY: `context` outlives the round, and `item` is in bounds and unique.
            let Context(items, job) = &*(context as *const Context<T, F>);
            job(&mut *items.add(item));
        }
        let context = Context(items.as_mut_ptr(), &job);
        let round = Round { context: &context as *const _ as *const (), run: run::<T, F>, items: items.len() };
        // SAFETY: the gate is shut and `inside` was zero at the end of the last round. A helper that
        // enters now sees the shut gate and does not read `round`.
        unsafe { *self.round.get() = round };
        self.next.store(0, SeqCst);
        let open = self.gate.fetch_add(1, SeqCst) + 1;
        sys::wake_all(&self.gate);
        self.work(round);
        self.gate.store(open + 1, SeqCst);
        loop {
            match self.inside.load(SeqCst) {
                0 => return,
                busy => sys::wait(&self.inside, busy),
            }
        }
    }
}
