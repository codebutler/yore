//! The Linux half of the native Skia library: `host.rs` is the window ABI
//! (`ys_app_*`, `ys_window_*`, `ys_host_*`, `ys_frame_*`) over SDL3 and EGL,
//! the counterpart of `skia/metal.rs`; `gl.rs` the GL calls it makes itself;
//! `server/` the desktop's Wayland server.

#[cfg(feature = "skia")]
pub(crate) mod gl;
#[cfg(feature = "skia")]
pub mod host;
#[cfg(feature = "compositor")]
pub mod server;
#[cfg(any(feature = "skia", test))]
pub(crate) mod wake;
