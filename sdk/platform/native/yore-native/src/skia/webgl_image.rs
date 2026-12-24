//! Zero-copy Metal texture import from a worker WebGL surface into Skia.
//!
//! Replaces `sdk/platform/native/webgl/skia-image.mm`: takes the newest
//! published `YoreWebGLFrame` directly from `crate::webgl`, validates Metal
//! device identity and dimensions via `objc2`, retains the shared event for
//! Ganesh, and hands the Metal handles to the thin C++ Skia Ganesh helper.

use std::ffi::{CStr, c_int, c_void};
use std::ptr;

use objc2::msg_send;
use objc2::runtime::AnyObject;

use crate::webgl::backend::{YoreWebGLFrame, yw_frame_release, yw_surface_take_frame};
use crate::webgl::yw_error;

use super::bridge::{
    last_error_already_set, main_autorelease, require, yore_skia_borrow_metal_texture,
    yore_skia_host_get,
};
use super::metal::MetalHost;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRetain(cf: *const c_void) -> *const c_void;
}

struct FrameGuard {
    handle: *mut c_void,
}

impl Drop for FrameGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { yw_frame_release(self.handle) };
            self.handle = ptr::null_mut();
        }
    }
}

/// Borrow a worker surface's newest frame for this host's Skia context.
/// Returns 0 with no error when nothing new was published.
#[unsafe(no_mangle)]
pub extern "C" fn ys_worker_surface_import(host_token: u32, surface_token: u32) -> u32 {
    main_autorelease(0, || {
        let host_ptr = unsafe { yore_skia_host_get(host_token) };
        if host_ptr.is_null() {
            return Err(last_error_already_set());
        }
        let host_registry_id = unsafe { (&*host_ptr.cast::<MetalHost>()).device_registry_id() };

        let mut frame = YoreWebGLFrame {
            handle: ptr::null_mut(),
            texture: ptr::null_mut(),
            event: ptr::null_mut(),
            value: 0,
            opaque: 0,
        };
        let taken = unsafe { yw_surface_take_frame(surface_token, &mut frame) };
        if taken < 0 {
            let err_ptr = yw_error();
            let msg = if err_ptr.is_null() {
                "WebGL frame take failed".to_string()
            } else {
                unsafe { CStr::from_ptr(err_ptr) }
                    .to_string_lossy()
                    .into_owned()
            };
            return Err(msg);
        }
        if taken == 0 {
            return Ok(0);
        }

        let mut guard = FrameGuard {
            handle: frame.handle,
        };
        let texture = frame.texture.cast::<AnyObject>();
        let (tex_registry_id, width, height) = unsafe {
            let device: *mut AnyObject = msg_send![texture, device];
            let registry_id: u64 = msg_send![device, registryID];
            let width: usize = msg_send![texture, width];
            let height: usize = msg_send![texture, height];
            (registry_id, width, height)
        };
        require(
            tex_registry_id == host_registry_id,
            "Worker texture belongs to a different Metal device",
        )?;

        // Ganesh's GrBackendSemaphores::MakeMtl takes ownership of one retained
        // reference via __bridge_transfer; retain once here (Frame keeps its own).
        let retained_event = unsafe { CFRetain(frame.event) };
        let owner = guard.handle;
        let mut ownership_transferred: c_int = 0;
        let image_handle = unsafe {
            yore_skia_borrow_metal_texture(
                host_token,
                frame.texture,
                width as c_int,
                height as c_int,
                retained_event,
                frame.value,
                c_int::from(frame.opaque),
                Some(yw_frame_release),
                owner,
                &mut ownership_transferred,
            )
        };
        if ownership_transferred != 0 {
            guard.handle = ptr::null_mut();
        }
        if image_handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(image_handle)
        }
    })
}
