//! ANGLE on Metal: a committed frame is a Metal texture of its own, and a
//! shared event ANGLE's queue signals once it is drawn. The desktop's Skia
//! waits for the event on the GPU before it samples: neither thread waits for
//! the GPU, and no pixels are read back.
//!
//! `yw_surface_take_frame` and `yw_frame_release` hand a frame to
//! `skia::webgl_image`.

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::*;

type EglAttrib = isize;
type EglSync = *mut c_void;
type EglDeviceExt = *mut c_void;

const EGL_NO_SYNC: EglSync = std::ptr::null_mut();
const EGL_NONE_ATTRIB: EglAttrib = 0x3038;
const EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE: EglInt = 0x3489;
const EGL_DEVICE_EXT: EglInt = 0x322C;
const EGL_METAL_DEVICE_ANGLE: EglInt = 0x34A6;
const EGL_METAL_TEXTURE_ANGLE: EglEnum = 0x34A7;
const EGL_SYNC_METAL_SHARED_EVENT_ANGLE: EglEnum = 0x34D8;
const EGL_SYNC_METAL_SHARED_EVENT_OBJECT_ANGLE: EglAttrib = 0x34D9;
const EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_LO_ANGLE: EglAttrib = 0x34DA;
const EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_HI_ANGLE: EglAttrib = 0x34DB;

// Metal constants (Metal.framework headers).
const MTL_PIXEL_FORMAT_RGBA8_UNORM: usize = 70;
const MTL_TEXTURE_USAGE_SHADER_READ: usize = 0x0001;
const MTL_TEXTURE_USAGE_RENDER_TARGET: usize = 0x0004;
const MTL_STORAGE_MODE_PRIVATE: usize = 2;

#[link(name = "Metal", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Foundation", kind = "framework")]
unsafe extern "C" {
    fn pthread_main_np() -> c_int;
}

type FnEglQueryDisplayAttribExt =
    unsafe extern "C" fn(EglDisplay, EglInt, *mut EglAttrib) -> EglBoolean;
type FnEglQueryDeviceAttribExt =
    unsafe extern "C" fn(EglDeviceExt, EglInt, *mut EglAttrib) -> EglBoolean;
type FnEglCreateSync = unsafe extern "C" fn(EglDisplay, EglEnum, *const EglAttrib) -> EglSync;
type FnEglDestroySync = unsafe extern "C" fn(EglDisplay, EglSync) -> EglBoolean;

pub const LIBRARIES: [&str; 2] = ["libEGL.dylib", "libGLESv2.dylib"];
pub(super) const DISPLAY: &[EglInt] = &[
    EGL_PLATFORM_ANGLE_TYPE_ANGLE,
    EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE,
    EGL_NONE,
];
pub const NO_DISPLAY: &str = "ANGLE Metal initialization failed";
pub const NEEDED: &[&str] = &[
    "EGL_ANGLE_metal_texture_client_buffer",
    "EGL_ANGLE_metal_shared_event_sync",
    "EGL_EXT_create_context_robustness",
    "EGL_ANGLE_create_context_webgl_compatibility",
];

pub fn pooled<T>(f: impl FnOnce() -> T) -> T {
    autoreleasepool(|_| f())
}

pub fn on_main_thread() -> bool {
    let main = unsafe { pthread_main_np() };
    main != 0
}

/// It keeps nothing for a surface.
pub fn closed(_surface: u32) {}

pub(super) fn context_attributes() -> Vec<EglInt> {
    Vec::new()
}

/// The device ANGLE draws with, and the calls for a shared event.
pub(super) struct Device {
    metal: Retained<AnyObject>,
    create_sync: Option<FnEglCreateSync>,
    destroy_sync: Option<FnEglDestroySync>,
}

impl Device {
    pub fn open(angle: &Entries, _extensions: &str) -> Result<Self, String> {
        let query_display_ptr = unsafe { (angle.proc)(c"eglQueryDisplayAttribEXT".as_ptr()) };
        let query_device_ptr = unsafe { (angle.proc)(c"eglQueryDeviceAttribEXT".as_ptr()) };
        require(
            !query_display_ptr.is_null() && !query_device_ptr.is_null(),
            "ANGLE lacks device queries",
        )?;
        let query_display: FnEglQueryDisplayAttribExt =
            unsafe { std::mem::transmute_copy(&query_display_ptr) };
        let query_device: FnEglQueryDeviceAttribExt =
            unsafe { std::mem::transmute_copy(&query_device_ptr) };

        let mut egl_device: EglAttrib = 0;
        let mut metal_device: EglAttrib = 0;
        require(
            unsafe { query_display(angle.display, EGL_DEVICE_EXT, &mut egl_device) } != 0
                && unsafe {
                    query_device(
                        egl_device as EglDeviceExt,
                        EGL_METAL_DEVICE_ANGLE,
                        &mut metal_device,
                    )
                } != 0,
            "Cannot query ANGLE Metal device",
        )?;
        let metal = unsafe { Retained::retain(metal_device as *mut AnyObject) }
            .ok_or_else(|| "Cannot query ANGLE Metal device".to_string())?;
        Ok(Self {
            metal,
            create_sync: unsafe {
                load_sym(angle.egl, &egl_entry(angle.linked, c"eglCreateSync")).ok()
            },
            destroy_sync: unsafe {
                load_sym(angle.egl, &egl_entry(angle.linked, c"eglDestroySync")).ok()
            },
        })
    }
}

/// A context's shared event.
pub(super) struct Presenter {
    event: Retained<AnyObject>,
}

impl Presenter {
    pub fn new(api: &Library) -> Result<Self, String> {
        let raw_event: *mut AnyObject = unsafe { msg_send![&*api.device.metal, newSharedEvent] };
        let event = unsafe { Retained::from_raw(raw_event) }
            .ok_or_else(|| "Metal shared event allocation failed".to_string())?;
        Ok(Self { event })
    }

    /// It keeps no GL names.
    pub fn forget(&mut self, _api: &Library) {}
}

/// A frame's texture, and the value its event has once it is drawn.
pub struct Picture {
    texture: Retained<AnyObject>,
    event: Retained<AnyObject>,
    value: u64,
}

// Metal textures and shared events are thread-safe to pass between ANGLE and Skia.
unsafe impl Send for Picture {}
unsafe impl Sync for Picture {}

impl Context {
    fn signal(&self, event: &Retained<AnyObject>, value: u64) -> Result<(), String> {
        let (Some(create_sync), Some(destroy_sync)) =
            (self.api.device.create_sync, self.api.device.destroy_sync)
        else {
            return Err("ANGLE lacks EGL 1.5 sync".to_string());
        };
        let event_ptr = Retained::as_ptr(event) as EglAttrib;
        let sync_attrs = [
            EGL_SYNC_METAL_SHARED_EVENT_OBJECT_ANGLE,
            event_ptr,
            EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_LO_ANGLE,
            (value & 0xffff_ffff) as EglAttrib,
            EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_HI_ANGLE,
            (value >> 32) as EglAttrib,
            EGL_NONE_ATTRIB,
        ];
        let sync = unsafe {
            create_sync(
                self.api.display,
                EGL_SYNC_METAL_SHARED_EVENT_ANGLE,
                sync_attrs.as_ptr(),
            )
        };
        require(sync != EGL_NO_SYNC, "ANGLE shared-event sync failed")?;
        unsafe {
            (self.api.gl_flush)();
            destroy_sync(self.api.display, sync);
        }
        Ok(())
    }

    /// The drawing buffer as a picture; the caller puts the GL state back.
    pub(super) fn present(&self, inner: &mut ContextInner) -> Result<Picture, String> {
        let desc: *mut AnyObject = unsafe {
            msg_send![
                class!(MTLTextureDescriptor),
                texture2DDescriptorWithPixelFormat: MTL_PIXEL_FORMAT_RGBA8_UNORM,
                width: inner.width as usize,
                height: inner.height as usize,
                mipmapped: Bool::NO
            ]
        };
        require(
            !desc.is_null(),
            "Metal texture descriptor allocation failed",
        )?;
        unsafe {
            let _: () = msg_send![
                desc,
                setUsage: MTL_TEXTURE_USAGE_RENDER_TARGET | MTL_TEXTURE_USAGE_SHADER_READ
            ];
            let _: () = msg_send![desc, setStorageMode: MTL_STORAGE_MODE_PRIVATE];
        }
        let raw_tex: *mut AnyObject =
            unsafe { msg_send![&*self.api.device.metal, newTextureWithDescriptor: desc] };
        let texture = unsafe { Retained::from_raw(raw_tex) }
            .ok_or_else(|| "Metal texture allocation failed".to_string())?;

        let image_attrs = [EGL_NONE];
        let image = unsafe {
            (self.api.create_image)(
                self.api.display,
                EGL_NO_CONTEXT,
                EGL_METAL_TEXTURE_ANGLE,
                (Retained::as_ptr(&texture) as *mut AnyObject).cast::<c_void>(),
                image_attrs.as_ptr(),
            )
        };
        require(
            image != EGL_NO_IMAGE_KHR,
            "ANGLE Metal texture import failed",
        )?;

        let mut target: GlUint = 0;
        let mut resolve: GlUint = 0;
        let value = inner.count + 1;
        let drawn = (|| -> Result<(), String> {
            unsafe {
                (self.api.gl_gen_textures)(1, &mut target);
                (self.api.gl_bind_texture)(GL_TEXTURE_2D, target);
                (self.api.image_target)(GL_TEXTURE_2D, image);
                (self.api.gl_gen_framebuffers)(1, &mut resolve);
                (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, resolve);
                (self.api.gl_framebuffer_texture_2d)(
                    GL_FRAMEBUFFER,
                    GL_COLOR_ATTACHMENT0,
                    GL_TEXTURE_2D,
                    target,
                    0,
                );
            }
            require(
                unsafe { (self.api.gl_check_framebuffer_status)(GL_FRAMEBUFFER) }
                    == GL_FRAMEBUFFER_COMPLETE,
                "Incomplete presentation framebuffer",
            )?;
            self.resolve_into(inner, resolve);
            self.signal(&inner.presenter.event, value)
        })();
        unsafe {
            (self.api.gl_delete_framebuffers)(1, &resolve);
            (self.api.gl_delete_textures)(1, &target);
            (self.api.destroy_image)(self.api.display, image);
        }
        drawn?;
        Ok(Picture {
            texture,
            event: inner.presenter.event.clone(),
            value,
        })
    }
}

#[repr(C)]
pub struct YoreWebGLFrame {
    pub handle: *mut c_void,
    pub texture: *mut c_void,
    pub event: *mut c_void,
    pub value: u64,
    pub opaque: u8,
}

/// Take a surface's newest published frame for `skia::webgl_image`.
/// Returns 1 when a frame is written into `out`, 0 when nothing new arrived,
/// or -1 on error (see `yw_error()`). Caller must release `out->handle` via
/// `yw_frame_release` whenever this returns 1.
///
/// # Safety
/// If non-null, `out` must be valid for writes of `YoreWebGLFrame`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yw_surface_take_frame(surface: u32, out: *mut YoreWebGLFrame) -> i32 {
    boundary(-1, || {
        require(!out.is_null(), "Missing frame output buffer")?;
        let Some(frame) = take_frame(surface)? else {
            return Ok(0);
        };
        let texture = (Retained::as_ptr(&frame.picture.texture) as *mut AnyObject).cast::<c_void>();
        let event = (Retained::as_ptr(&frame.picture.event) as *mut AnyObject).cast::<c_void>();
        let value = frame.picture.value;
        let opaque = u8::from(frame.opaque);
        let handle = Box::into_raw(Box::new(frame)).cast::<c_void>();
        unsafe {
            *out = YoreWebGLFrame {
                handle,
                texture,
                event,
                value,
                opaque,
            };
        }
        Ok(1)
    })
}

/// Release a frame handle returned by `yw_surface_take_frame`.
///
/// # Safety
/// `handle` must be null or a pointer previously returned in `YoreWebGLFrame::handle`
/// and not yet released.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yw_frame_release(handle: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        if !handle.is_null() {
            autoreleasepool(|_| unsafe {
                drop(Box::from_raw(handle.cast::<Frame>()));
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn last_error() -> String {
        unsafe { CStr::from_ptr(yw_error()) }
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn angle_worker_context_commit_lose_restore_and_take_frame() {
        let Some(home) = std::env::var_os("HOME") else {
            return;
        };
        let angle_dir = std::path::PathBuf::from(home)
            .join("Library/Caches/Yore Native/angle/angle/out/YoreMetal");
        if !angle_dir.join("libEGL.dylib").exists() || !angle_dir.join("libGLESv2.dylib").exists() {
            return;
        }
        let dir_c = CString::new(angle_dir.to_str().unwrap()).unwrap();
        let surface = yw_surface_open(32, 32);
        assert_ne!(surface, 0);

        let handle = std::thread::spawn(move || {
            let ctx = unsafe { yw_create(dir_c.as_ptr(), surface, FLAG_ALPHA | FLAG_DEPTH) };
            assert_ne!(ctx, 0, "yw_create failed: {}", last_error());
            assert_ne!(yw_default_framebuffer(ctx), 0);
            assert_eq!(yw_make_current(ctx), 1);
            assert_eq!(yw_status(ctx), 0);
            assert_eq!(yw_commit(ctx), 1, "yw_commit failed: {}", last_error());
            assert_eq!(
                yw_resize(ctx, 64, 48),
                1,
                "yw_resize failed: {}",
                last_error()
            );
            assert_eq!(yw_commit(ctx), 1);
            assert_eq!(yw_lose(ctx), 1);
            assert_eq!(yw_status(ctx), 1);
            assert_eq!(yw_commit(ctx), 2);
            assert_eq!(yw_restore(ctx), 1, "yw_restore failed: {}", last_error());
            assert_eq!(yw_status(ctx), 0);
            assert_eq!(yw_commit(ctx), 1);
            assert_eq!(yw_close(ctx), 1);
        });
        handle.join().unwrap();

        let mut frame = YoreWebGLFrame {
            handle: std::ptr::null_mut(),
            texture: std::ptr::null_mut(),
            event: std::ptr::null_mut(),
            value: 0,
            opaque: 0,
        };
        assert_eq!(unsafe { yw_surface_take_frame(surface, &mut frame) }, 1);
        assert!(!frame.handle.is_null());
        assert!(!frame.texture.is_null());
        assert!(!frame.event.is_null());
        assert!(frame.value >= 1);
        assert_eq!(frame.opaque, 0);
        assert_eq!(yw_live(), 2); // 1 surface + 1 frame
        unsafe { yw_frame_release(frame.handle) };
        assert_eq!(yw_live(), 1); // 1 surface
        assert_eq!(yw_surface_close(surface), 1);
        assert_eq!(yw_live(), 0);
    }
}
