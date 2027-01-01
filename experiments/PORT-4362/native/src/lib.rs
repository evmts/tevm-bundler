//! Solidity import graphs for every 64-bit Linux Node process, whatever its libc.
#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod graph;
pub mod scan;

#[cfg(feature = "addon")]
pub mod crew;
#[cfg(feature = "addon")]
pub mod sys;

#[cfg(all(feature = "addon", not(test)))]
mod napi;
#[cfg(all(feature = "addon", not(test)))]
mod rt;
