//! Raw x86_64 Linux system calls. The kernel ABI is the only interface the artifact needs,
//! which is why the same bytes work beside musl, beside glibc, and with no libc at all.

use alloc::vec::Vec;
use core::arch::asm;

pub type Errno = i32;

pub const ENOENT: Errno = 2;
pub const EINVAL: Errno = 22;
pub const ENOTDIR: Errno = 20;
pub const EISDIR: Errno = 21;
pub const ELOOP: Errno = 40;

const AT_FDCWD: usize = -100isize as usize;
const AT_SYMLINK_NOFOLLOW: usize = 0x100;
const O_DIRECTORY: usize = 0o200000;
const O_CLOEXEC: usize = 0o2000000;

#[inline]
unsafe fn syscall(n: usize, a: [usize; 6]) -> Result<usize, Errno> {
    let ret: isize;
    asm!(
        "syscall",
        inlateout("rax") n as isize => ret,
        in("rdi") a[0], in("rsi") a[1], in("rdx") a[2],
        in("r10") a[3], in("r8") a[4], in("r9") a[5],
        lateout("rcx") _, lateout("r11") _,
        options(nostack),
    );
    if (-4095..0).contains(&ret) {
        Err(-ret as Errno)
    } else {
        Ok(ret as usize)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Stat {
    pub dev: u64,
    pub ino: u64,
    nlink: u64,
    pub mode: u32,
    uid: u32,
    gid: u32,
    pad: u32,
    rdev: u64,
    pub size: i64,
    rest: [i64; 11],
}

impl Stat {
    fn kind(&self) -> u32 {
        self.mode & 0o170000
    }
    pub fn is_dir(&self) -> bool {
        self.kind() == 0o040000
    }
    pub fn is_file(&self) -> bool {
        self.kind() == 0o100000
    }
    pub fn is_symlink(&self) -> bool {
        self.kind() == 0o120000
    }
}

/// Copies `path` into a NUL-terminated buffer. A path with an inner NUL cannot name a file.
fn c_path(path: &[u8]) -> Result<Vec<u8>, Errno> {
    if path.contains(&0) {
        return Err(EINVAL);
    }
    let mut buf = Vec::with_capacity(path.len() + 1);
    buf.extend_from_slice(path);
    buf.push(0);
    Ok(buf)
}

fn stat_with(path: &[u8], flags: usize) -> Result<Stat, Errno> {
    let path = c_path(path)?;
    let mut st = Stat::default();
    // SAFETY: `path` is NUL-terminated and `st` is a writable 144-byte `struct stat`.
    unsafe {
        syscall(
            262,
            [
                AT_FDCWD,
                path.as_ptr() as usize,
                &raw mut st as usize,
                flags,
                0,
                0,
            ],
        )?;
    }
    Ok(st)
}

pub fn stat(path: &[u8]) -> Result<Stat, Errno> {
    stat_with(path, 0)
}

pub fn lstat(path: &[u8]) -> Result<Stat, Errno> {
    stat_with(path, AT_SYMLINK_NOFOLLOW)
}

pub struct Fd(usize);

impl Drop for Fd {
    fn drop(&mut self) {
        // SAFETY: this value owns the descriptor.
        let _ = unsafe { syscall(3, [self.0, 0, 0, 0, 0, 0]) };
    }
}

fn open(path: &[u8], flags: usize) -> Result<Fd, Errno> {
    let path = c_path(path)?;
    // SAFETY: `path` is NUL-terminated.
    unsafe {
        syscall(
            257,
            [AT_FDCWD, path.as_ptr() as usize, flags | O_CLOEXEC, 0, 0, 0],
        )
    }
    .map(Fd)
}

/// Reads into the spare capacity of `buf` and returns the byte count.
fn read_some(fd: usize, buf: &mut Vec<u8>) -> Result<usize, Errno> {
    let room = buf.capacity() - buf.len();
    // SAFETY: the kernel writes at most `room` bytes into the spare capacity, and the length
    // grows by exactly the number of bytes it wrote.
    unsafe {
        let n = syscall(
            0,
            [fd, buf.as_mut_ptr().add(buf.len()) as usize, room, 0, 0, 0],
        )?;
        buf.set_len(buf.len() + n);
        Ok(n)
    }
}

fn read_to_end(fd: usize, buf: &mut Vec<u8>, size: Option<usize>) -> Result<(), Errno> {
    buf.reserve(size.map_or(1 << 16, |size| size + 1));
    loop {
        if buf.len() == buf.capacity() {
            buf.reserve(1 << 16);
        }
        let n = read_some(fd, buf)?;
        // Skips the last, empty read of a regular file. A short read alone proves nothing: network
        // and FUSE filesystems may return one, and a truncated source would hide imports.
        if n == 0 || size.is_some_and(|size| buf.len() >= size && buf.len() < buf.capacity()) {
            return Ok(());
        }
    }
}

/// Opens a file for reading.
pub fn open_file(path: &[u8]) -> Result<Fd, Errno> {
    open(path, 0)
}

/// Opens a file and asks the kernel to start reading it, without waiting for the disk.
pub fn open_ahead(path: &[u8]) -> Result<Fd, Errno> {
    let fd = open(path, 0)?;
    // SAFETY: takes no pointers. This is a hint: failure only means no read-ahead.
    let _ = unsafe { syscall(221, [fd.0, 0, 0, 3, 0, 0]) };
    Ok(fd)
}

/// Replaces the contents of `buf` with the whole file.
pub fn read_file(fd: Fd, buf: &mut Vec<u8>) -> Result<Stat, Errno> {
    buf.clear();
    let mut st = Stat::default();
    // SAFETY: `st` is a writable `struct stat`.
    unsafe { syscall(5, [fd.0, &raw mut st as usize, 0, 0, 0, 0])? };
    if st.is_dir() {
        return Err(EISDIR);
    }
    let size = st.is_file().then_some(st.size.max(0) as usize);
    read_to_end(fd.0, buf, size.filter(|&size| size > 0))?;
    Ok(st)
}

pub fn read_stdin() -> Result<Vec<u8>, Errno> {
    let mut buf = Vec::new();
    read_to_end(0, &mut buf, None)?;
    Ok(buf)
}

pub fn read_link(path: &[u8]) -> Result<Vec<u8>, Errno> {
    let path = c_path(path)?;
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    // SAFETY: the kernel writes at most `capacity` bytes and returns how many.
    unsafe {
        let n = syscall(
            89,
            [
                path.as_ptr() as usize,
                buf.as_mut_ptr() as usize,
                buf.capacity(),
                0,
                0,
                0,
            ],
        )?;
        buf.set_len(n);
    }
    Ok(buf)
}

pub fn current_dir() -> Result<Vec<u8>, Errno> {
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    // SAFETY: as above. The kernel counts the terminating NUL.
    unsafe {
        let n = syscall(79, [buf.as_mut_ptr() as usize, buf.capacity(), 0, 0, 0, 0])?;
        buf.set_len(n.saturating_sub(1));
    }
    Ok(buf)
}

/// Calls `f(name, kind)` for each directory entry, where `kind` is the `d_type` byte.
pub fn read_dir(path: &[u8], mut f: impl FnMut(&[u8], u8)) -> Result<(), Errno> {
    let fd = open(path, O_DIRECTORY)?;
    let mut buf: Vec<u8> = Vec::with_capacity(1 << 15);
    loop {
        buf.clear();
        // SAFETY: the kernel writes at most `capacity` bytes and returns how many.
        unsafe {
            let n = syscall(
                217,
                [fd.0, buf.as_mut_ptr() as usize, buf.capacity(), 0, 0, 0],
            )?;
            buf.set_len(n);
        }
        if buf.is_empty() {
            return Ok(());
        }
        // struct linux_dirent64 { u64 ino; i64 off; u16 reclen; u8 type; char name[]; }
        let mut rest = &buf[..];
        while let Some(&[lo, hi, kind]) = rest.get(16..19) {
            let len = u16::from_le_bytes([lo, hi]) as usize;
            let Some(name) = rest.get(19..len) else {
                return Err(EINVAL);
            };
            let name = name.split(|&b| b == 0).next().unwrap_or(name);
            if name != b"." && name != b".." {
                f(name, kind);
            }
            rest = &rest[len..];
        }
    }
}

pub fn write_all(fd: usize, mut bytes: &[u8]) -> Result<(), Errno> {
    while !bytes.is_empty() {
        // SAFETY: `bytes` is a live slice.
        let n = unsafe { syscall(1, [fd, bytes.as_ptr() as usize, bytes.len(), 0, 0, 0])? };
        bytes = bytes.get(n..).unwrap_or(&[]);
    }
    Ok(())
}

pub fn exit(code: i32) -> ! {
    loop {
        // SAFETY: ends the process.
        let _ = unsafe { syscall(231, [code as usize, 0, 0, 0, 0, 0]) };
    }
}

pub mod memory {
    use super::syscall;

    const RW: usize = 3;
    const PRIVATE_ANON: usize = 0x22;

    pub fn map(len: usize) -> *mut u8 {
        // SAFETY: a fresh anonymous mapping aliases nothing.
        match unsafe { syscall(9, [0, len, RW, PRIVATE_ANON, usize::MAX, 0]) } {
            Ok(p) => p as *mut u8,
            Err(_) => core::ptr::null_mut(),
        }
    }

    /// # Safety
    /// `ptr..ptr + len` must be a whole mapping returned by `map` or `remap`, and unused.
    pub unsafe fn unmap(ptr: *mut u8, len: usize) {
        let _ = syscall(11, [ptr as usize, len, 0, 0, 0, 0]);
    }

    /// # Safety
    /// `ptr..ptr + old` must be a whole mapping returned by `map` or `remap`.
    pub unsafe fn remap(ptr: *mut u8, old: usize, new: usize) -> *mut u8 {
        match syscall(25, [ptr as usize, old, new, 1, 0, 0]) {
            Ok(p) => p as *mut u8,
            Err(_) => core::ptr::null_mut(),
        }
    }

    pub fn yield_now() {
        // SAFETY: takes no pointers.
        let _ = unsafe { syscall(24, [0; 6]) };
    }
}
