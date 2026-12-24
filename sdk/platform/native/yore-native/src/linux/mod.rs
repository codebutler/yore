//! The Linux half of the native Skia library: `host.rs` is the window ABI
//! (`ys_app_*`, `ys_window_*`, `ys_host_*`, `ys_frame_*`) over SDL3 and EGL,
//! the counterpart of `skia/metal.rs`; `gl.rs` the GL calls it makes itself;
//! `shared.rs` pictures drawn elsewhere; `server/` the desktop's Wayland
//! server; `display/` the screens and devices themselves, for a desktop that is
//! no other session's window; `accessibility.rs` what a screen reader is told of
//! a window; `keyboard.rs` what the keyboards of both type; `keys.rs` which keys
//! are down, and which program was told so; `dropped.rs` the files let go on a
//! window; `bus.rs` the open files a D-Bus passes.

#[cfg(feature = "skia")]
mod accessibility;
#[cfg(feature = "skia")]
pub mod bus;
#[cfg(feature = "skia")]
pub mod display;
#[cfg(feature = "skia")]
mod dropped;
#[cfg(feature = "skia")]
pub(crate) mod gl;
#[cfg(feature = "skia")]
pub mod host;
#[cfg(feature = "skia")]
pub mod keyboard;
#[cfg(feature = "skia")]
pub(crate) mod keys;
#[cfg(feature = "skia")]
mod late;
#[cfg(feature = "skia")]
pub mod server;
#[cfg(feature = "skia")]
pub(crate) mod shared;
#[cfg(any(feature = "skia", test))]
pub(crate) mod wake;
