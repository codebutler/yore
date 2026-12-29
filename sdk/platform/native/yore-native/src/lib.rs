//! Yore's native C-ABI shims in Rust.
//!
//! Each native shim lives behind a Cargo feature so build scripts can produce
//! a single staticlib containing only the modules a given target links
//! (`libyore-rtc`, `libyore-skia`, standalone test libraries, or a single-file
//! native executable).

#[cfg(feature = "input")]
pub mod input;

#[cfg(all(feature = "macos", target_vendor = "apple"))]
pub mod apple;

#[cfg(all(feature = "skia", target_os = "ios"))]
pub mod ios;

#[cfg(target_os = "linux")]
pub mod linux;

#[cfg(all(feature = "macos", target_os = "macos"))]
pub mod macos;

#[cfg(all(
    any(feature = "probes", feature = "probe-text-ax"),
    target_os = "macos"
))]
pub mod probes;

#[cfg(feature = "rtc")]
pub mod rtc;

pub mod skia;

#[cfg(all(
    feature = "webgl",
    any(target_os = "macos", all(target_os = "linux", feature = "skia"))
))]
pub mod webgl;
