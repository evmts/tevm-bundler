//! Linux system calls. They are the only way this program talks to the machine, so it needs no
//! libc and no libc version. Both supported architectures have a stable syscall ABI.

use crate::graph::{Errno, Fs};
use alloc::string::String;
use alloc::vec::Vec;
use core::arch::asm;

#[cfg(target_arch = "aarch64")]
mod nr {
    pub const GETCWD: usize = 17;
    pub const OPENAT: usize = 56;
    pub const CLOSE: usize = 57;
    pub const READ: usize = 63;
    pub const READLINKAT: usize = 78;
    pub const FSTAT: usize = 80;
    pub const FUTEX: usize = 98;
    pub const SCHED_YIELD: usize = 124;
    pub const MUNMAP: usize = 215;
    pub const MMAP: usize = 222;
    pub const O_NOFOLLOW: usize = 0o100000;
    pub const STAT_MODE: usize = 16;
}
#[cfg(target_arch = "x86_64")]
mod nr {
    pub const READ: usize = 0;
    pub const CLOSE: usize = 3;
    pub const FSTAT: usize = 5;
    pub const MMAP: usize = 9;
    pub const MUNMAP: usize = 11;
    pub const SCHED_YIELD: usize = 24;
    pub const GETCWD: usize = 79;
    pub const FUTEX: usize = 202;
    pub const OPENAT: usize = 257;
    pub const READLINKAT: usize = 267;
    pub const O_NOFOLLOW: usize = 0o400000;
    pub const STAT_MODE: usize = 24;
}

const AT_FDCWD: usize = -100_isize as usize;
const O_NONBLOCK: usize = 0o4000;
const O_CLOEXEC: usize = 0o2000000;
const STAT_SIZE: usize = 48;
const EINTR: i32 = 4;
const PATH_MAX: usize = 4096;

/// # Safety
/// The arguments must be valid for system call `n`.
#[cfg(target_arch = "aarch64")]
unsafe fn syscall(n: usize, a: [usize; 6]) -> isize {
    let result: isize;
    asm!("svc 0", in("x8") n, inlateout("x0") a[0] => result, in("x1") a[1], in("x2") a[2], in("x3") a[3],
        in("x4") a[4], in("x5") a[5], options(nostack));
    result
}

/// # Safety
/// The arguments must be valid for system call `n`.
#[cfg(target_arch = "x86_64")]
unsafe fn syscall(n: usize, a: [usize; 6]) -> isize {
    let result: isize;
    asm!("syscall", inlateout("rax") n => result, in("rdi") a[0], in("rsi") a[1], in("rdx") a[2], in("r10") a[3],
        in("r8") a[4], in("r9") a[5], lateout("rcx") _, lateout("r11") _, options(nostack));
    result
}

fn check(result: isize) -> Result<usize, Errno> {
    if (-4095..0).contains(&result) {
        Err(Errno(-result as i32))
    } else {
        Ok(result as usize)
    }
}

/// Maps zeroed private memory, or returns null.
pub fn map(size: usize) -> *mut u8 {
    // SAFETY: an anonymous private mapping at an address the kernel picks aliases nothing.
    let result = unsafe { syscall(nr::MMAP, [0, size, 3, 0x22, usize::MAX, 0]) };
    check(result).map_or(core::ptr::null_mut(), |address| address as *mut u8)
}

/// # Safety
/// `start` and `size` must describe memory from `map` that nothing uses any more.
pub unsafe fn unmap(start: *mut u8, size: usize) {
    syscall(nr::MUNMAP, [start as usize, size, 0, 0, 0, 0]);
}

pub fn yield_now() {
    // SAFETY: takes no arguments and touches no memory.
    unsafe { syscall(nr::SCHED_YIELD, [0; 6]) };
}

/// Sleeps while `word` holds `value`. May wake early.
pub fn wait(word: &core::sync::atomic::AtomicU32, value: u32) {
    // SAFETY: FUTEX_WAIT_PRIVATE only reads the borrowed word.
    unsafe { syscall(nr::FUTEX, [word.as_ptr() as usize, 128, value as usize, 0, 0, 0]) };
}

pub fn wake_all(word: &core::sync::atomic::AtomicU32) {
    // SAFETY: FUTEX_WAKE_PRIVATE uses the address only as a key.
    unsafe { syscall(nr::FUTEX, [word.as_ptr() as usize, 129, i32::MAX as usize, 0, 0, 0]) };
}

struct Fd(usize);
impl Drop for Fd {
    fn drop(&mut self) {
        // SAFETY: this value owns the descriptor.
        unsafe { syscall(nr::CLOSE, [self.0, 0, 0, 0, 0, 0]) };
    }
}

fn terminated(path: &str) -> Result<Vec<u8>, Errno> {
    if path.as_bytes().contains(&0) {
        return Err(Errno::EINVAL);
    }
    let mut bytes = Vec::with_capacity(path.len() + 1);
    bytes.extend_from_slice(path.as_bytes());
    bytes.push(0);
    Ok(bytes)
}

fn open(path: &str, flags: usize) -> Result<Fd, Errno> {
    let path = terminated(path)?;
    loop {
        // SAFETY: `path` is NUL-terminated and outlives the call.
        match check(unsafe { syscall(nr::OPENAT, [AT_FDCWD, path.as_ptr() as usize, flags, 0, 0, 0]) }) {
            Ok(fd) => return Ok(Fd(fd)),
            Err(Errno(EINTR)) => {}
            Err(err) => return Err(err),
        }
    }
}

/// Appends up to the spare capacity of `out`. Returns 0 at the end of the file.
fn read_some(fd: &Fd, out: &mut Vec<u8>) -> Result<usize, Errno> {
    let room = out.spare_capacity_mut();
    loop {
        // SAFETY: the kernel writes at most `room.len()` bytes into memory that this vector owns.
        match check(unsafe { syscall(nr::READ, [fd.0, room.as_mut_ptr() as usize, room.len(), 0, 0, 0]) }) {
            Ok(count) => {
                // SAFETY: the kernel initialised `count` more bytes, within the capacity.
                unsafe { out.set_len(out.len() + count) };
                return Ok(count);
            }
            Err(Errno(EINTR)) => {}
            Err(err) => return Err(err),
        }
    }
}

pub struct Disk;

impl Fs for Disk {
    fn read(&self, path: &str, follow: bool) -> Result<Vec<u8>, Errno> {
        // O_NONBLOCK keeps a FIFO from hanging the open. It has no effect on a regular file.
        let fd = open(path, O_CLOEXEC | O_NONBLOCK | if follow { 0 } else { nr::O_NOFOLLOW })?;
        let mut stat = [0_u64; 32];
        // SAFETY: `struct stat` is at most 144 bytes on both architectures.
        check(unsafe { syscall(nr::FSTAT, [fd.0, stat.as_mut_ptr() as usize, 0, 0, 0, 0]) })?;
        let mode = stat[nr::STAT_MODE / 8] as u32;
        if mode & 0o170000 != 0o100000 {
            return Err(Errno::EISDIR);
        }
        // One byte more than the size, so the first read also proves the end of the file.
        let size = stat[STAT_SIZE / 8] as usize;
        let mut out = Vec::new();
        out.try_reserve_exact(size.saturating_add(1)).map_err(|_| Errno(12))?;
        loop {
            let count = read_some(&fd, &mut out)?;
            if count == 0 || out.len() == size {
                return Ok(out);
            }
            if out.len() == out.capacity() {
                out.try_reserve(out.len()).map_err(|_| Errno(12))?;
            }
        }
    }

    fn readlink(&self, path: &str) -> Result<String, Errno> {
        let path = terminated(path)?;
        let mut target = [0_u8; PATH_MAX];
        // SAFETY: `path` is NUL-terminated and the kernel writes at most `target.len()` bytes.
        let result = unsafe {
            syscall(nr::READLINKAT, [AT_FDCWD, path.as_ptr() as usize, target.as_mut_ptr() as usize, target.len(), 0, 0])
        };
        let target = &target[..check(result)?];
        core::str::from_utf8(target).map(String::from).map_err(|_| Errno::EILSEQ)
    }

    fn cwd(&self) -> Result<String, Errno> {
        let mut path = [0_u8; PATH_MAX];
        // SAFETY: the kernel writes at most `path.len()` bytes and counts the NUL.
        let length = check(unsafe { syscall(nr::GETCWD, [path.as_mut_ptr() as usize, path.len(), 0, 0, 0, 0]) })?;
        core::str::from_utf8(&path[..length.saturating_sub(1)]).map(String::from).map_err(|_| Errno::EILSEQ)
    }
}
