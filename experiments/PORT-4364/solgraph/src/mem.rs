//! The C functions that compiled Rust may call.
//!
//! They are hidden symbols, so neither dynamic linker sees them: the addon can never replace
//! the host's `memcpy`, and never waits for the host to supply one. SSE2 is part of x86_64.

macro_rules! memory_functions {
    ($prefix:literal) => {
        core::arch::global_asm!(
            concat!(
                ".globl ",
                $prefix,
                "memcpy, ",
                $prefix,
                "memmove, ",
                $prefix,
                "memset, ",
                $prefix,
                "memcmp, ",
                $prefix,
                "bcmp, ",
                $prefix,
                "strlen"
            ),
            concat!(
                ".hidden ",
                $prefix,
                "memcpy, ",
                $prefix,
                "memmove, ",
                $prefix,
                "memset, ",
                $prefix,
                "memcmp, ",
                $prefix,
                "bcmp, ",
                $prefix,
                "strlen"
            ),
            concat!($prefix, "memcpy:"),
            concat!($prefix, "memmove:"),
            // Up to 64 bytes: load everything before storing anything, so overlap is harmless.
            "mov rax, rdi",
            "cmp rdx, 16",
            "jae 3f",
            "cmp rdx, 8",
            "jae 2f",
            "cmp rdx, 4",
            "jae 21f",
            "test rdx, rdx",
            "je 22f",
            "movzx ecx, byte ptr [rsi]",
            "movzx r8d, byte ptr [rsi + rdx - 1]",
            "shr rdx, 1",
            "movzx r9d, byte ptr [rsi + rdx]",
            "mov byte ptr [rdi + rdx], r9b",
            "adc rdx, rdx",
            "mov byte ptr [rdi + rdx - 1], r8b",
            "mov byte ptr [rdi], cl",
            "22: ret",
            "21: mov ecx, dword ptr [rsi]",
            "mov r8d, dword ptr [rsi + rdx - 4]",
            "mov dword ptr [rdi], ecx",
            "mov dword ptr [rdi + rdx - 4], r8d",
            "ret",
            "2: mov rcx, qword ptr [rsi]",
            "mov r8, qword ptr [rsi + rdx - 8]",
            "mov qword ptr [rdi], rcx",
            "mov qword ptr [rdi + rdx - 8], r8",
            "ret",
            "3: movups xmm0, xmmword ptr [rsi]",
            "movups xmm1, xmmword ptr [rsi + rdx - 16]",
            "cmp rdx, 32",
            "ja 4f",
            "movups xmmword ptr [rdi], xmm0",
            "movups xmmword ptr [rdi + rdx - 16], xmm1",
            "ret",
            "4: movups xmm2, xmmword ptr [rsi + 16]",
            "movups xmm3, xmmword ptr [rsi + rdx - 32]",
            "cmp rdx, 64",
            "ja 5f",
            "movups xmmword ptr [rdi], xmm0",
            "movups xmmword ptr [rdi + 16], xmm2",
            "movups xmmword ptr [rdi + rdx - 32], xmm3",
            "movups xmmword ptr [rdi + rdx - 16], xmm1",
            "ret",
            // Longer: copy forward unless the destination starts inside the source.
            "5: mov rcx, rdi",
            "sub rcx, rsi",
            "cmp rcx, rdx",
            "jb 7f",
            "mov r9, rdi",
            "mov rcx, rdx",
            "cmp rdx, 1024",
            "jae 8f",
            "6: movups xmm4, xmmword ptr [rsi]",
            "movups xmm5, xmmword ptr [rsi + 16]",
            "add rsi, 32",
            "movups xmmword ptr [r9], xmm4",
            "movups xmmword ptr [r9 + 16], xmm5",
            "add r9, 32",
            "sub rcx, 32",
            "cmp rcx, 32",
            "ja 6b",
            "movups xmmword ptr [rdi + rdx - 32], xmm3",
            "movups xmmword ptr [rdi + rdx - 16], xmm1",
            "ret",
            "8: rep movsb",
            "ret",
            // Backward, for a destination that starts inside the source.
            "7: movups xmm4, xmmword ptr [rsi + rdx - 16]",
            "movups xmm5, xmmword ptr [rsi + rdx - 32]",
            "movups xmmword ptr [rdi + rdx - 16], xmm4",
            "movups xmmword ptr [rdi + rdx - 32], xmm5",
            "sub rdx, 32",
            "cmp rdx, 32",
            "ja 7b",
            "movups xmmword ptr [rdi], xmm0",
            "movups xmmword ptr [rdi + 16], xmm2",
            "ret",
            concat!($prefix, "memset:"),
            "mov r8, rdi",
            "mov eax, esi",
            "mov rcx, rdx",
            "rep stosb",
            "mov rax, r8",
            "ret",
            concat!($prefix, "memcmp:"),
            concat!($prefix, "bcmp:"),
            "xor ecx, ecx",
            "31: lea r8, [rcx + 16]",
            "cmp r8, rdx",
            "ja 33f",
            "movups xmm0, xmmword ptr [rdi + rcx]",
            "movups xmm1, xmmword ptr [rsi + rcx]",
            "pcmpeqb xmm0, xmm1",
            "pmovmskb eax, xmm0",
            "xor eax, 0xffff",
            "jne 32f",
            "mov rcx, r8",
            "jmp 31b",
            "32: bsf eax, eax",
            "add rcx, rax",
            "jmp 34f",
            "33: cmp rcx, rdx",
            "jae 35f",
            "movzx eax, byte ptr [rdi + rcx]",
            "cmp al, byte ptr [rsi + rcx]",
            "jne 34f",
            "inc rcx",
            "jmp 33b",
            "34: movzx eax, byte ptr [rdi + rcx]",
            "movzx ecx, byte ptr [rsi + rcx]",
            "sub eax, ecx",
            "ret",
            "35: xor eax, eax",
            "ret",
            concat!($prefix, "strlen:"),
            "or rax, -1",
            "41: inc rax",
            "cmp byte ptr [rdi + rax], 0",
            "jne 41b",
            "ret",
        );
    };
}

#[cfg(not(test))]
memory_functions!("");
#[cfg(test)]
memory_functions!("solgraph_test_");

#[cfg(test)]
mod tests {
    use std::vec::Vec;

    extern "C" {
        fn solgraph_test_memmove(d: *mut u8, s: *const u8, n: usize) -> *mut u8;
        fn solgraph_test_memset(d: *mut u8, c: i32, n: usize) -> *mut u8;
        fn solgraph_test_memcmp(a: *const u8, b: *const u8, n: usize) -> i32;
        fn solgraph_test_strlen(s: *const u8) -> usize;
    }

    #[test]
    fn strlen_stops_at_the_first_nul() {
        assert_eq!(unsafe { solgraph_test_strlen(b"abc\0d\0".as_ptr()) }, 3);
        assert_eq!(unsafe { solgraph_test_strlen(b"\0".as_ptr()) }, 0);
    }

    fn sizes() -> impl Iterator<Item = usize> {
        (0..200).chain([255, 256, 257, 1023, 1024, 1025, 1500, 4096, 5000])
    }

    #[test]
    fn memmove_matches_core_for_every_overlap() {
        let base: Vec<u8> = (0..12_000u32)
            .map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8)
            .collect();
        for n in sizes() {
            for (from, to) in [
                (0, 6000),
                (6000, 0),
                (10, 10),
                (10, 11),
                (11, 10),
                (0, 15),
                (15, 0),
                (3, 40),
                (40, 3),
                (0, n),
                (n, 0),
                (100, 131),
                (131, 100),
                (0, 1000),
                (1000, 0),
            ] {
                let mut want = base.clone();
                want.copy_within(from..from + n, to);
                let mut got = base.clone();
                let p = got.as_mut_ptr();
                let ret = unsafe { solgraph_test_memmove(p.add(to), p.add(from), n) };
                assert_eq!(ret as usize, p as usize + to);
                assert!(got == want, "n={n} from={from} to={to}");
            }
        }
    }

    #[test]
    fn memset_and_memcmp_match_core() {
        for n in sizes() {
            let mut a = std::vec![7u8; n + 2];
            unsafe { solgraph_test_memset(a.as_mut_ptr().add(1), 0x1ab, n) };
            assert!(a[1..=n].iter().all(|&b| b == 0xab) && a[0] == 7 && a[n + 1] == 7);
            let mut b = a.clone();
            assert_eq!(
                unsafe { solgraph_test_memcmp(a.as_ptr(), b.as_ptr(), n + 2) },
                0
            );
            for i in 0..n {
                b[i] = b[i].wrapping_add(100);
                let got = unsafe { solgraph_test_memcmp(a.as_ptr(), b.as_ptr(), n + 2) };
                assert_eq!(got.signum(), a.cmp(&b) as i32, "n={n} i={i}");
                b[i] = a[i];
            }
        }
    }
}
