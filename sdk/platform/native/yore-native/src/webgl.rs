//! Native WebGL drawing buffers over ANGLE's Metal backend.
//!
//! Replaces `sdk/platform/native/webgl/angle.mm` with the exact same `yw_*`
//! C ABI (`sdk/platform/native/webgl/drawing-buffer.ts` and
//! `worker-surfaces.ts`) plus `yw_surface_take_frame` / `yw_frame_release` for
//! `skia::webgl_image` (`ys_worker_surface_import`).
//!
//! A *surface* is opened by the desktop thread for one worker-owned Canvas; a
//! worker binds one *context* to it and draws into a private drawing buffer
//! (the WebGL default framebuffer). `yw_commit` resolves that buffer into a
//! fresh Metal texture, signals a shared event on ANGLE's queue and publishes
//! the frame as the surface's latest; the desktop's Skia context waits on the
//! event on the GPU before sampling. Nothing here blocks either thread on GPU
//! completion, and nothing reads pixels back to the CPU.

use std::cell::{RefCell, UnsafeCell};
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_int, c_uint, c_void};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

// Context creation flags (sdk/platform/native/webgl/drawing-buffer.ts).
const FLAG_ALPHA: u32 = 1;
const FLAG_DEPTH: u32 = 2;
const FLAG_STENCIL: u32 = 4;
const FLAG_ANTIALIAS: u32 = 8;
const FLAG_PRESERVE: u32 = 16;
const FLAG_ES3: u32 = 32;

// EGL types and constants (pinned ANGLE headers: EGL/egl.h, eglext.h, eglext_angle.h).
type EglDisplay = *mut c_void;
type EglConfig = *mut c_void;
type EglContext = *mut c_void;
type EglSurface = *mut c_void;
type EglImageKhr = *mut c_void;
type EglSync = *mut c_void;
type EglDeviceExt = *mut c_void;
type EglInt = i32;
type EglEnum = u32;
type EglBoolean = u32;
type EglAttrib = isize;

const EGL_NO_DISPLAY: EglDisplay = std::ptr::null_mut();
const EGL_NO_CONTEXT: EglContext = std::ptr::null_mut();
const EGL_NO_SURFACE: EglSurface = std::ptr::null_mut();
const EGL_NO_IMAGE_KHR: EglImageKhr = std::ptr::null_mut();
const EGL_NO_SYNC: EglSync = std::ptr::null_mut();
const EGL_NONE: EglInt = 0x3038;
const EGL_NONE_ATTRIB: EglAttrib = 0x3038;
const EGL_TRUE: EglInt = 1;
const EGL_EXTENSIONS: EglInt = 0x3055;
const EGL_ALPHA_SIZE: EglInt = 0x3021;
const EGL_BLUE_SIZE: EglInt = 0x3022;
const EGL_GREEN_SIZE: EglInt = 0x3023;
const EGL_RED_SIZE: EglInt = 0x3024;
const EGL_RENDERABLE_TYPE: EglInt = 0x3040;
const EGL_CONTEXT_CLIENT_VERSION: EglInt = 0x3098;
const EGL_OPENGL_ES2_BIT: EglInt = 0x0004;
const EGL_OPENGL_ES3_BIT_KHR: EglInt = 0x0040;
const EGL_PLATFORM_ANGLE_ANGLE: EglEnum = 0x3202;
const EGL_PLATFORM_ANGLE_TYPE_ANGLE: EglInt = 0x3203;
const EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE: EglInt = 0x3489;
const EGL_DEVICE_EXT: EglInt = 0x322C;
const EGL_METAL_DEVICE_ANGLE: EglInt = 0x34A6;
const EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE: EglInt = 0x33AC;
const EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE: EglInt = 0x3453;
const EGL_CONTEXT_OPENGL_ROBUST_ACCESS_EXT: EglInt = 0x30BF;
const EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY_EXT: EglInt = 0x3138;
const EGL_LOSE_CONTEXT_ON_RESET_EXT: EglInt = 0x31BF;
const EGL_METAL_TEXTURE_ANGLE: EglEnum = 0x34A7;
const EGL_SYNC_METAL_SHARED_EVENT_ANGLE: EglEnum = 0x34D8;
const EGL_SYNC_METAL_SHARED_EVENT_OBJECT_ANGLE: EglAttrib = 0x34D9;
const EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_LO_ANGLE: EglAttrib = 0x34DA;
const EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_HI_ANGLE: EglAttrib = 0x34DB;

// GLES2 types and constants (pinned ANGLE headers: GLES2/gl2.h, gl2ext.h, gl2ext_angle.h).
type GlEnum = u32;
type GlBoolean = u8;
type GlBitfield = u32;
type GlInt = i32;
type GlSizei = i32;
type GlUint = u32;
type GlFloat = f32;

const GL_NO_ERROR: GlEnum = 0;
const GL_FALSE: GlBoolean = 0;
const GL_TRUE: GlBoolean = 1;
const GL_DEPTH_BUFFER_BIT: GlBitfield = 0x0100;
const GL_STENCIL_BUFFER_BIT: GlBitfield = 0x0400;
const GL_COLOR_BUFFER_BIT: GlBitfield = 0x4000;
const GL_FRONT: GlEnum = 0x0404;
const GL_BACK: GlEnum = 0x0405;
const GL_FRONT_AND_BACK: GlEnum = 0x0408;
const GL_TEXTURE_2D: GlEnum = 0x0DE1;
const GL_SCISSOR_TEST: GlEnum = 0x0C11;
const GL_DEPTH_WRITEMASK: GlEnum = 0x0B72;
const GL_DEPTH_CLEAR_VALUE: GlEnum = 0x0B73;
const GL_STENCIL_CLEAR_VALUE: GlEnum = 0x0B91;
const GL_STENCIL_WRITEMASK: GlEnum = 0x0B98;
const GL_STENCIL_BACK_WRITEMASK: GlEnum = 0x8CA5;
const GL_COLOR_CLEAR_VALUE: GlEnum = 0x0C22;
const GL_COLOR_WRITEMASK: GlEnum = 0x0C23;
const GL_TEXTURE_BINDING_2D: GlEnum = 0x8069;
const GL_EXTENSIONS: GlEnum = 0x1F03;
const GL_REQUESTABLE_EXTENSIONS_ANGLE: GlEnum = 0x93A8;
const GL_NEAREST: GlEnum = 0x2600;
const GL_FRAMEBUFFER: GlEnum = 0x8D40;
const GL_RENDERBUFFER: GlEnum = 0x8D41;
const GL_RENDERBUFFER_BINDING: GlEnum = 0x8CA7;
const GL_DEPTH_COMPONENT16: GlEnum = 0x81A5;
const GL_STENCIL_INDEX8: GlEnum = 0x8D48;
const GL_RGBA8_OES: GlEnum = 0x8058;
const GL_DEPTH24_STENCIL8_OES: GlEnum = 0x88F0;
const GL_COLOR_ATTACHMENT0: GlEnum = 0x8CE0;
const GL_DEPTH_ATTACHMENT: GlEnum = 0x8D00;
const GL_STENCIL_ATTACHMENT: GlEnum = 0x8D20;
const GL_FRAMEBUFFER_COMPLETE: GlEnum = 0x8CD5;
const GL_READ_FRAMEBUFFER_ANGLE: GlEnum = 0x8CA8;
const GL_DRAW_FRAMEBUFFER_ANGLE: GlEnum = 0x8CA9;
const GL_DRAW_FRAMEBUFFER_BINDING_ANGLE: GlEnum = 0x8CA6;
const GL_READ_FRAMEBUFFER_BINDING_ANGLE: GlEnum = 0x8CAA;
const GL_GUILTY_CONTEXT_RESET_EXT: GlEnum = 0x8253;
const GL_INNOCENT_CONTEXT_RESET_EXT: GlEnum = 0x8254;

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

thread_local! {
    static FAILURE: UnsafeCell<[u8; 1024]> = const { UnsafeCell::new([0u8; 1024]) };
}

fn clear_failure() {
    FAILURE.with(|cell| unsafe {
        (*cell.get())[0] = 0;
    });
}

fn set_failure(msg: &str) {
    FAILURE.with(|cell| unsafe {
        let buf = &mut *cell.get();
        let bytes = msg.as_bytes();
        let len = bytes.len().min(buf.len() - 1);
        for (dst, &src) in buf[..len].iter_mut().zip(&bytes[..len]) {
            *dst = if src == 0 { b' ' } else { src };
        }
        buf[len] = 0;
    });
}

fn tracing() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("YORE_NATIVE_WEBGL_TRACE").is_some())
}

macro_rules! trace_log {
    ($($arg:tt)*) => {
        if tracing() {
            eprintln!("[native-webgl] {}", format_args!($($arg)*));
        }
    };
}

fn boundary<T: Copy>(failed: T, f: impl FnOnce() -> Result<T, String>) -> T {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        autoreleasepool(|_| {
            clear_failure();
            match f() {
                Ok(val) => val,
                Err(msg) => {
                    set_failure(&msg);
                    failed
                }
            }
        })
    }))
    .unwrap_or_else(|_| {
        set_failure("native WebGL failure");
        failed
    })
}

fn require(cond: bool, msg: impl Into<String>) -> Result<(), String> {
    if cond { Ok(()) } else { Err(msg.into()) }
}

unsafe fn dlerror_string(fallback: &str) -> String {
    let err = unsafe { libc::dlerror() };
    if err.is_null() {
        fallback.to_string()
    } else {
        unsafe { CStr::from_ptr(err) }
            .to_string_lossy()
            .into_owned()
    }
}

unsafe fn load_sym<T>(handle: *mut c_void, name: &CStr) -> Result<T, String> {
    let sym = unsafe { libc::dlsym(handle, name.as_ptr()) };
    if sym.is_null() {
        return Err(name.to_string_lossy().into_owned());
    }
    Ok(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&sym) })
}

/// The name an EGL entry point is linked under. A process that links ANGLE
/// statically has libGLESv2's own `EGL_*` entry points (libEGL's `egl*` names
/// are forwarders that live in libEGL.dylib alone).
fn egl_entry(linked: bool, name: &CStr) -> CString {
    let bytes = name.to_bytes();
    match bytes.strip_prefix(b"egl") {
        Some(rest) if linked => {
            let mut linked_name = b"EGL_".to_vec();
            linked_name.extend_from_slice(rest);
            CString::new(linked_name).expect("an EGL name has no NUL")
        }
        _ => name.to_owned(),
    }
}

type FnEglGetProcAddress = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type FnEglInitialize = unsafe extern "C" fn(EglDisplay, *mut EglInt, *mut EglInt) -> EglBoolean;
type FnEglTerminate = unsafe extern "C" fn(EglDisplay) -> EglBoolean;
type FnEglChooseConfig = unsafe extern "C" fn(
    EglDisplay,
    *const EglInt,
    *mut EglConfig,
    EglInt,
    *mut EglInt,
) -> EglBoolean;
type FnEglCreateContext =
    unsafe extern "C" fn(EglDisplay, EglConfig, EglContext, *const EglInt) -> EglContext;
type FnEglDestroyContext = unsafe extern "C" fn(EglDisplay, EglContext) -> EglBoolean;
type FnEglMakeCurrent =
    unsafe extern "C" fn(EglDisplay, EglSurface, EglSurface, EglContext) -> EglBoolean;
type FnEglQueryString = unsafe extern "C" fn(EglDisplay, EglInt) -> *const c_char;
type FnEglReleaseThread = unsafe extern "C" fn() -> EglBoolean;
type FnEglGetPlatformDisplayExt =
    unsafe extern "C" fn(EglEnum, *mut c_void, *const EglInt) -> EglDisplay;
type FnEglQueryDisplayAttribExt =
    unsafe extern "C" fn(EglDisplay, EglInt, *mut EglAttrib) -> EglBoolean;
type FnEglQueryDeviceAttribExt =
    unsafe extern "C" fn(EglDeviceExt, EglInt, *mut EglAttrib) -> EglBoolean;
type FnEglCreateImageKhr = unsafe extern "C" fn(
    EglDisplay,
    EglContext,
    EglEnum,
    *mut c_void,
    *const EglInt,
) -> EglImageKhr;
type FnEglDestroyImageKhr = unsafe extern "C" fn(EglDisplay, EglImageKhr) -> EglBoolean;
type FnEglCreateSync = unsafe extern "C" fn(EglDisplay, EglEnum, *const EglAttrib) -> EglSync;
type FnEglDestroySync = unsafe extern "C" fn(EglDisplay, EglSync) -> EglBoolean;

type FnGlGen = unsafe extern "C" fn(GlSizei, *mut GlUint);
type FnGlDelete = unsafe extern "C" fn(GlSizei, *const GlUint);
type FnGlBind = unsafe extern "C" fn(GlEnum, GlUint);
type FnGlFramebufferTexture2D = unsafe extern "C" fn(GlEnum, GlEnum, GlEnum, GlUint, GlInt);
type FnGlRenderbufferStorage = unsafe extern "C" fn(GlEnum, GlEnum, GlSizei, GlSizei);
type FnGlFramebufferRenderbuffer = unsafe extern "C" fn(GlEnum, GlEnum, GlEnum, GlUint);
type FnGlCheckFramebufferStatus = unsafe extern "C" fn(GlEnum) -> GlEnum;
type FnGlVoid = unsafe extern "C" fn();
type FnGlGetError = unsafe extern "C" fn() -> GlEnum;
type FnGlGetIntegerv = unsafe extern "C" fn(GlEnum, *mut GlInt);
type FnGlGetFloatv = unsafe extern "C" fn(GlEnum, *mut GlFloat);
type FnGlGetBooleanv = unsafe extern "C" fn(GlEnum, *mut GlBoolean);
type FnGlIsEnabled = unsafe extern "C" fn(GlEnum) -> GlBoolean;
type FnGlCap = unsafe extern "C" fn(GlEnum);
type FnGlClear = unsafe extern "C" fn(GlBitfield);
type FnGlClearColor = unsafe extern "C" fn(GlFloat, GlFloat, GlFloat, GlFloat);
type FnGlClearDepthf = unsafe extern "C" fn(GlFloat);
type FnGlClearStencil = unsafe extern "C" fn(GlInt);
type FnGlColorMask = unsafe extern "C" fn(GlBoolean, GlBoolean, GlBoolean, GlBoolean);
type FnGlDepthMask = unsafe extern "C" fn(GlBoolean);
type FnGlStencilMaskSeparate = unsafe extern "C" fn(GlEnum, GlUint);
type FnGlGetString = unsafe extern "C" fn(GlEnum) -> *const u8;
type FnGlEglImageTargetTexture2DOes = unsafe extern "C" fn(GlEnum, EglImageKhr);
type FnGlRequestExtensionAngle = unsafe extern "C" fn(*const c_char);
type FnGlBlitFramebufferAngle = unsafe extern "C" fn(
    GlInt,
    GlInt,
    GlInt,
    GlInt,
    GlInt,
    GlInt,
    GlInt,
    GlInt,
    GlBitfield,
    GlEnum,
);
type FnGlRenderbufferStorageMultisampleAngle =
    unsafe extern "C" fn(GlEnum, GlSizei, GlEnum, GlSizei, GlSizei);
type FnGlGetGraphicsResetStatusExt = unsafe extern "C" fn() -> GlEnum;
type FnGlLoseContextChromium = unsafe extern "C" fn(GlEnum, GlEnum);

struct Library {
    egl: *mut c_void,
    gles: *mut c_void,
    display: EglDisplay,
    device: Retained<AnyObject>,
    directory: String,

    egl_terminate: FnEglTerminate,
    egl_choose_config: FnEglChooseConfig,
    egl_create_context: FnEglCreateContext,
    egl_destroy_context: FnEglDestroyContext,
    egl_make_current: FnEglMakeCurrent,
    egl_release_thread: FnEglReleaseThread,
    egl_create_sync: Option<FnEglCreateSync>,
    egl_destroy_sync: Option<FnEglDestroySync>,

    gl_gen_textures: FnGlGen,
    gl_delete_textures: FnGlDelete,
    gl_bind_texture: FnGlBind,
    gl_gen_framebuffers: FnGlGen,
    gl_delete_framebuffers: FnGlDelete,
    gl_bind_framebuffer: FnGlBind,
    gl_framebuffer_texture_2d: FnGlFramebufferTexture2D,
    gl_gen_renderbuffers: FnGlGen,
    gl_delete_renderbuffers: FnGlDelete,
    gl_bind_renderbuffer: FnGlBind,
    gl_renderbuffer_storage: FnGlRenderbufferStorage,
    gl_framebuffer_renderbuffer: FnGlFramebufferRenderbuffer,
    gl_check_framebuffer_status: FnGlCheckFramebufferStatus,
    gl_flush: FnGlVoid,
    gl_finish: FnGlVoid,
    gl_get_error: FnGlGetError,
    gl_get_integerv: FnGlGetIntegerv,
    gl_get_floatv: FnGlGetFloatv,
    gl_get_booleanv: FnGlGetBooleanv,
    gl_is_enabled: FnGlIsEnabled,
    gl_enable: FnGlCap,
    gl_disable: FnGlCap,
    gl_clear: FnGlClear,
    gl_clear_color: FnGlClearColor,
    gl_clear_depthf: FnGlClearDepthf,
    gl_clear_stencil: FnGlClearStencil,
    gl_color_mask: FnGlColorMask,
    gl_depth_mask: FnGlDepthMask,
    gl_stencil_mask_separate: FnGlStencilMaskSeparate,
    gl_get_string: FnGlGetString,

    create_image: FnEglCreateImageKhr,
    destroy_image: FnEglDestroyImageKhr,
    image_target: FnGlEglImageTargetTexture2DOes,
    request_extension: FnGlRequestExtensionAngle,
    blit: FnGlBlitFramebufferAngle,
    multisample: FnGlRenderbufferStorageMultisampleAngle,
    reset_status: FnGlGetGraphicsResetStatusExt,
    lose_context: FnGlLoseContextChromium,
}

// ANGLE's EGLDisplay, dlopen handles, and MTLDevice are thread-safe to share.
unsafe impl Send for Library {}
unsafe impl Sync for Library {}

struct PartialLibrary {
    egl: *mut c_void,
    gles: *mut c_void,
    display: EglDisplay,
    egl_terminate: Option<FnEglTerminate>,
}

impl Drop for PartialLibrary {
    fn drop(&mut self) {
        unsafe {
            if !self.display.is_null()
                && let Some(term) = self.egl_terminate
            {
                term(self.display);
            }
            if !self.gles.is_null() {
                libc::dlclose(self.gles);
            }
            if !self.egl.is_null() {
                libc::dlclose(self.egl);
            }
        }
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            if !self.display.is_null() {
                (self.egl_terminate)(self.display);
            }
            if !self.gles.is_null() {
                libc::dlclose(self.gles);
            }
            if !self.egl.is_null() {
                libc::dlclose(self.egl);
            }
        }
    }
}

impl Library {
    fn open(directory: &str) -> Result<Self, String> {
        let mut partial = PartialLibrary {
            egl: std::ptr::null_mut(),
            gles: std::ptr::null_mut(),
            display: EGL_NO_DISPLAY,
            egl_terminate: None,
        };
        let linked = directory.is_empty();
        if linked {
            // An empty directory means ANGLE is linked into this process (a
            // single-file executable): its EGL and GLES entry points are the
            // executable's own exports (libGLESv2's `EGL_*` and `gl*` names),
            // found through the main program handle. A process without them
            // fails below, naming the first one missing.
            partial.egl = unsafe { libc::dlopen(std::ptr::null(), libc::RTLD_NOW) };
            if partial.egl.is_null() {
                return Err(unsafe { dlerror_string("Cannot open the main program") });
            }
            partial.gles = unsafe { libc::dlopen(std::ptr::null(), libc::RTLD_NOW) };
            if partial.gles.is_null() {
                return Err(unsafe { dlerror_string("Cannot open the main program") });
            }
        } else {
            let flags = libc::RTLD_NOW | libc::RTLD_LOCAL | libc::RTLD_NODELETE;
            let egl_path = CString::new(format!("{directory}/libEGL.dylib"))
                .map_err(|_| "Invalid ANGLE path")?;
            let gles_path = CString::new(format!("{directory}/libGLESv2.dylib"))
                .map_err(|_| "Invalid ANGLE path")?;

            // RTLD_NODELETE: ANGLE registers per-thread state with destructors that
            // run when each worker thread exits, possibly after the last context is
            // gone; unloading the code under them would crash that thread.
            partial.egl = unsafe { libc::dlopen(egl_path.as_ptr(), flags) };
            if partial.egl.is_null() {
                return Err(unsafe { dlerror_string("Cannot load ANGLE EGL") });
            }
            partial.gles = unsafe { libc::dlopen(gles_path.as_ptr(), flags) };
            if partial.gles.is_null() {
                return Err(unsafe { dlerror_string("Cannot load ANGLE GLES") });
            }
        }

        let egl = partial.egl;
        let gles = partial.gles;

        let egl_get_proc_address: FnEglGetProcAddress =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglGetProcAddress"))? };
        let egl_initialize: FnEglInitialize =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglInitialize"))? };
        let egl_terminate: FnEglTerminate =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglTerminate"))? };
        partial.egl_terminate = Some(egl_terminate);
        let egl_choose_config: FnEglChooseConfig =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglChooseConfig"))? };
        let egl_create_context: FnEglCreateContext =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglCreateContext"))? };
        let egl_destroy_context: FnEglDestroyContext =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglDestroyContext"))? };
        let egl_make_current: FnEglMakeCurrent =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglMakeCurrent"))? };
        let egl_query_string: FnEglQueryString =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglQueryString"))? };
        let egl_release_thread: FnEglReleaseThread =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglReleaseThread"))? };
        let egl_create_sync: Option<FnEglCreateSync> =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglCreateSync")).ok() };
        let egl_destroy_sync: Option<FnEglDestroySync> =
            unsafe { load_sym(egl, &egl_entry(linked, c"eglDestroySync")).ok() };

        let gl_gen_textures: FnGlGen = unsafe { load_sym(gles, c"glGenTextures")? };
        let gl_delete_textures: FnGlDelete = unsafe { load_sym(gles, c"glDeleteTextures")? };
        let gl_bind_texture: FnGlBind = unsafe { load_sym(gles, c"glBindTexture")? };
        let gl_gen_framebuffers: FnGlGen = unsafe { load_sym(gles, c"glGenFramebuffers")? };
        let gl_delete_framebuffers: FnGlDelete =
            unsafe { load_sym(gles, c"glDeleteFramebuffers")? };
        let gl_bind_framebuffer: FnGlBind = unsafe { load_sym(gles, c"glBindFramebuffer")? };
        let gl_framebuffer_texture_2d: FnGlFramebufferTexture2D =
            unsafe { load_sym(gles, c"glFramebufferTexture2D")? };
        let gl_gen_renderbuffers: FnGlGen = unsafe { load_sym(gles, c"glGenRenderbuffers")? };
        let gl_delete_renderbuffers: FnGlDelete =
            unsafe { load_sym(gles, c"glDeleteRenderbuffers")? };
        let gl_bind_renderbuffer: FnGlBind = unsafe { load_sym(gles, c"glBindRenderbuffer")? };
        let gl_renderbuffer_storage: FnGlRenderbufferStorage =
            unsafe { load_sym(gles, c"glRenderbufferStorage")? };
        let gl_framebuffer_renderbuffer: FnGlFramebufferRenderbuffer =
            unsafe { load_sym(gles, c"glFramebufferRenderbuffer")? };
        let gl_check_framebuffer_status: FnGlCheckFramebufferStatus =
            unsafe { load_sym(gles, c"glCheckFramebufferStatus")? };
        let gl_flush: FnGlVoid = unsafe { load_sym(gles, c"glFlush")? };
        let gl_finish: FnGlVoid = unsafe { load_sym(gles, c"glFinish")? };
        let gl_get_error: FnGlGetError = unsafe { load_sym(gles, c"glGetError")? };
        let gl_get_integerv: FnGlGetIntegerv = unsafe { load_sym(gles, c"glGetIntegerv")? };
        let gl_get_floatv: FnGlGetFloatv = unsafe { load_sym(gles, c"glGetFloatv")? };
        let gl_get_booleanv: FnGlGetBooleanv = unsafe { load_sym(gles, c"glGetBooleanv")? };
        let gl_is_enabled: FnGlIsEnabled = unsafe { load_sym(gles, c"glIsEnabled")? };
        let gl_enable: FnGlCap = unsafe { load_sym(gles, c"glEnable")? };
        let gl_disable: FnGlCap = unsafe { load_sym(gles, c"glDisable")? };
        let gl_clear: FnGlClear = unsafe { load_sym(gles, c"glClear")? };
        let gl_clear_color: FnGlClearColor = unsafe { load_sym(gles, c"glClearColor")? };
        let gl_clear_depthf: FnGlClearDepthf = unsafe { load_sym(gles, c"glClearDepthf")? };
        let gl_clear_stencil: FnGlClearStencil = unsafe { load_sym(gles, c"glClearStencil")? };
        let gl_color_mask: FnGlColorMask = unsafe { load_sym(gles, c"glColorMask")? };
        let gl_depth_mask: FnGlDepthMask = unsafe { load_sym(gles, c"glDepthMask")? };
        let gl_stencil_mask_separate: FnGlStencilMaskSeparate =
            unsafe { load_sym(gles, c"glStencilMaskSeparate")? };
        let gl_get_string: FnGlGetString = unsafe { load_sym(gles, c"glGetString")? };

        let proc_fn = |name: &CStr| -> Result<*mut c_void, String> {
            let p = unsafe { egl_get_proc_address(name.as_ptr()) };
            if p.is_null() {
                Err(format!("Missing {}", name.to_string_lossy()))
            } else {
                Ok(p)
            }
        };

        let platform_ptr = unsafe { egl_get_proc_address(c"eglGetPlatformDisplayEXT".as_ptr()) };
        require(!platform_ptr.is_null(), "Missing EGL platform selection")?;
        let platform: FnEglGetPlatformDisplayExt =
            unsafe { std::mem::transmute_copy(&platform_ptr) };

        let attrs = [
            EGL_PLATFORM_ANGLE_TYPE_ANGLE,
            EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE,
            EGL_NONE,
        ];
        let display = unsafe {
            platform(
                EGL_PLATFORM_ANGLE_ANGLE,
                std::ptr::null_mut(),
                attrs.as_ptr(),
            )
        };
        partial.display = display;
        require(
            !display.is_null()
                && unsafe { egl_initialize(display, std::ptr::null_mut(), std::ptr::null_mut()) }
                    != 0,
            "ANGLE Metal initialization failed",
        )?;

        let ext_ptr = unsafe { egl_query_string(display, EGL_EXTENSIONS) };
        require(!ext_ptr.is_null(), "ANGLE lacks EGL extensions")?;
        let extensions = unsafe { CStr::from_ptr(ext_ptr) }.to_string_lossy();
        for needed in [
            "EGL_ANGLE_metal_texture_client_buffer",
            "EGL_ANGLE_metal_shared_event_sync",
            "EGL_EXT_create_context_robustness",
            "EGL_ANGLE_create_context_webgl_compatibility",
        ] {
            require(extensions.contains(needed), format!("ANGLE lacks {needed}"))?;
        }

        let query_display_ptr =
            unsafe { egl_get_proc_address(c"eglQueryDisplayAttribEXT".as_ptr()) };
        let query_device_ptr = unsafe { egl_get_proc_address(c"eglQueryDeviceAttribEXT".as_ptr()) };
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
            unsafe { query_display(display, EGL_DEVICE_EXT, &mut egl_device) } != 0
                && unsafe {
                    query_device(
                        egl_device as EglDeviceExt,
                        EGL_METAL_DEVICE_ANGLE,
                        &mut metal_device,
                    )
                } != 0,
            "Cannot query ANGLE Metal device",
        )?;
        let device = unsafe { Retained::retain(metal_device as *mut AnyObject) }
            .ok_or_else(|| "Cannot query ANGLE Metal device".to_string())?;

        let create_image: FnEglCreateImageKhr =
            unsafe { std::mem::transmute_copy(&proc_fn(c"eglCreateImageKHR")?) };
        let destroy_image: FnEglDestroyImageKhr =
            unsafe { std::mem::transmute_copy(&proc_fn(c"eglDestroyImageKHR")?) };
        let image_target: FnGlEglImageTargetTexture2DOes =
            unsafe { std::mem::transmute_copy(&proc_fn(c"glEGLImageTargetTexture2DOES")?) };
        let request_extension: FnGlRequestExtensionAngle =
            unsafe { std::mem::transmute_copy(&proc_fn(c"glRequestExtensionANGLE")?) };
        let blit: FnGlBlitFramebufferAngle =
            unsafe { std::mem::transmute_copy(&proc_fn(c"glBlitFramebufferANGLE")?) };
        let multisample: FnGlRenderbufferStorageMultisampleAngle = unsafe {
            std::mem::transmute_copy(&proc_fn(c"glRenderbufferStorageMultisampleANGLE")?)
        };
        let reset_status: FnGlGetGraphicsResetStatusExt =
            unsafe { std::mem::transmute_copy(&proc_fn(c"glGetGraphicsResetStatusEXT")?) };
        let lose_context: FnGlLoseContextChromium =
            unsafe { std::mem::transmute_copy(&proc_fn(c"glLoseContextCHROMIUM")?) };

        // Transfer ownership from partial guard into Library.
        partial.display = EGL_NO_DISPLAY;
        partial.gles = std::ptr::null_mut();
        partial.egl = std::ptr::null_mut();

        Ok(Self {
            egl,
            gles,
            display,
            device,
            directory: directory.to_string(),
            egl_terminate,
            egl_choose_config,
            egl_create_context,
            egl_destroy_context,
            egl_make_current,
            egl_release_thread,
            egl_create_sync,
            egl_destroy_sync,
            gl_gen_textures,
            gl_delete_textures,
            gl_bind_texture,
            gl_gen_framebuffers,
            gl_delete_framebuffers,
            gl_bind_framebuffer,
            gl_framebuffer_texture_2d,
            gl_gen_renderbuffers,
            gl_delete_renderbuffers,
            gl_bind_renderbuffer,
            gl_renderbuffer_storage,
            gl_framebuffer_renderbuffer,
            gl_check_framebuffer_status,
            gl_flush,
            gl_finish,
            gl_get_error,
            gl_get_integerv,
            gl_get_floatv,
            gl_get_booleanv,
            gl_is_enabled,
            gl_enable,
            gl_disable,
            gl_clear,
            gl_clear_color,
            gl_clear_depthf,
            gl_clear_stencil,
            gl_color_mask,
            gl_depth_mask,
            gl_stencil_mask_separate,
            gl_get_string,
            create_image,
            destroy_image,
            image_target,
            request_extension,
            blit,
            multisample,
            reset_status,
            lose_context,
        })
    }
}

static LIVE_FRAMES: AtomicU32 = AtomicU32::new(0);

struct Frame {
    texture: Retained<AnyObject>,
    event: Retained<AnyObject>,
    value: u64,
    opaque: bool,
}

// Metal textures and shared events are thread-safe to pass between ANGLE and Skia.
unsafe impl Send for Frame {}
unsafe impl Sync for Frame {}

impl Frame {
    fn new(
        texture: Retained<AnyObject>,
        event: Retained<AnyObject>,
        value: u64,
        opaque: bool,
    ) -> Self {
        LIVE_FRAMES.fetch_add(1, Ordering::Relaxed);
        Self {
            texture,
            event,
            value,
            opaque,
        }
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        LIVE_FRAMES.fetch_sub(1, Ordering::Relaxed);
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

struct Surface {
    width: i32,
    height: i32,
    closed: bool,
    bound: bool,
    latest: Option<Arc<Frame>>,
}

#[derive(Default)]
struct SavedState {
    draw_framebuffer: GlInt,
    read_framebuffer: GlInt,
    renderbuffer: GlInt,
    texture: GlInt,
    scissor: GlBoolean,
}

struct Context {
    api: Arc<Library>,
    surface: u32,
    flags: u32,
    thread: libc::pthread_t,
    event: Retained<AnyObject>,
    inner: Mutex<ContextInner>,
}

// Context is only ever used on its owning worker thread (verified by pthread_equal).
unsafe impl Send for Context {}
unsafe impl Sync for Context {}

struct ContextInner {
    context: EglContext,
    event_value: u64,
    draw: GlUint,
    color: GlUint,
    depth_stencil: GlUint,
    read: GlUint,
    read_color: GlUint,
    width: i32,
    height: i32,
    lost: bool,
    simulated_loss: bool,
}

impl Drop for Context {
    fn drop(&mut self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::destroy_context_inner(&self.api, self.surface, &mut inner);
    }
}

impl Context {
    fn new(
        api: Arc<Library>,
        surface: u32,
        flags: u32,
        width: i32,
        height: i32,
    ) -> Result<Self, String> {
        let raw_event: *mut AnyObject = unsafe { msg_send![&*api.device, newSharedEvent] };
        let event = unsafe { Retained::from_raw(raw_event) }
            .ok_or_else(|| "Metal shared event allocation failed".to_string())?;
        let ctx = Self {
            api,
            surface,
            flags,
            thread: unsafe { libc::pthread_self() },
            event,
            inner: Mutex::new(ContextInner {
                context: EGL_NO_CONTEXT,
                event_value: 0,
                draw: 0,
                color: 0,
                depth_stencil: 0,
                read: 0,
                read_color: 0,
                width: 0,
                height: 0,
                lost: false,
                simulated_loss: false,
            }),
        };
        {
            let mut inner = ctx.inner.lock().unwrap_or_else(|e| e.into_inner());
            ctx.open_inner(&mut inner, width, height)?;
        }
        Ok(ctx)
    }

    fn open_inner(&self, inner: &mut ContextInner, w: i32, h: i32) -> Result<(), String> {
        let mut config: EglConfig = std::ptr::null_mut();
        let mut count: EglInt = 0;
        let es3 = (self.flags & FLAG_ES3) != 0;
        let config_attrs = [
            EGL_RENDERABLE_TYPE,
            if es3 {
                EGL_OPENGL_ES3_BIT_KHR
            } else {
                EGL_OPENGL_ES2_BIT
            },
            EGL_RED_SIZE,
            8,
            EGL_GREEN_SIZE,
            8,
            EGL_BLUE_SIZE,
            8,
            EGL_ALPHA_SIZE,
            8,
            EGL_NONE,
        ];
        require(
            unsafe {
                (self.api.egl_choose_config)(
                    self.api.display,
                    config_attrs.as_ptr(),
                    &mut config,
                    1,
                    &mut count,
                )
            } != 0
                && count > 0,
            "No ANGLE configuration",
        )?;

        let attrs = [
            EGL_CONTEXT_CLIENT_VERSION,
            if es3 { 3 } else { 2 },
            EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE,
            EGL_TRUE,
            EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE,
            EGL_TRUE,
            EGL_CONTEXT_OPENGL_ROBUST_ACCESS_EXT,
            EGL_TRUE,
            EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY_EXT,
            EGL_LOSE_CONTEXT_ON_RESET_EXT,
            EGL_NONE,
        ];
        inner.context = unsafe {
            (self.api.egl_create_context)(self.api.display, config, EGL_NO_CONTEXT, attrs.as_ptr())
        };
        require(!inner.context.is_null(), "ANGLE context creation failed")?;

        let result = (|| -> Result<(), String> {
            self.make_current_inner(inner)?;
            self.enable(&[
                c"GL_OES_EGL_image",
                c"GL_ANGLE_framebuffer_blit",
                c"GL_ANGLE_framebuffer_multisample",
                c"GL_CHROMIUM_lose_context",
            ])?;
            if !es3 {
                self.enable(&[c"GL_OES_rgb8_rgba8", c"GL_OES_packed_depth_stencil"])?;
            }
            self.allocate_inner(inner, w, h)?;
            inner.lost = false;
            inner.simulated_loss = false;
            Ok(())
        })();
        if result.is_err() {
            Self::destroy_context_inner(&self.api, self.surface, inner);
        }
        result
    }

    fn enable(&self, names: &[&CStr]) -> Result<(), String> {
        let has = |which: GlEnum, name: &str| -> bool {
            let list = unsafe { (self.api.gl_get_string)(which) };
            if list.is_null() {
                return false;
            }
            let text = unsafe { CStr::from_ptr(list.cast::<c_char>()) }.to_string_lossy();
            text.split(' ').any(|entry| entry == name)
        };
        for name in names {
            let text = name.to_string_lossy();
            if has(GL_EXTENSIONS, &text) {
                continue;
            }
            require(
                has(GL_REQUESTABLE_EXTENSIONS_ANGLE, &text),
                format!("ANGLE cannot enable {text}"),
            )?;
            unsafe { (self.api.request_extension)(name.as_ptr()) };
            require(
                unsafe { (self.api.gl_get_error)() } == GL_NO_ERROR,
                format!("ANGLE refused {text}"),
            )?;
        }
        Ok(())
    }

    fn make_current_inner(&self, inner: &ContextInner) -> Result<(), String> {
        require(
            unsafe { libc::pthread_equal(self.thread, libc::pthread_self()) } != 0,
            "WebGL context belongs to another worker",
        )?;
        require(!inner.context.is_null(), "WebGL context is lost")?;
        require(
            unsafe {
                (self.api.egl_make_current)(
                    self.api.display,
                    EGL_NO_SURFACE,
                    EGL_NO_SURFACE,
                    inner.context,
                )
            } != 0,
            "ANGLE makeCurrent failed",
        )?;
        Ok(())
    }

    fn save(&self) -> SavedState {
        let mut s = SavedState::default();
        unsafe {
            (self.api.gl_get_integerv)(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &mut s.draw_framebuffer);
            (self.api.gl_get_integerv)(GL_READ_FRAMEBUFFER_BINDING_ANGLE, &mut s.read_framebuffer);
            (self.api.gl_get_integerv)(GL_RENDERBUFFER_BINDING, &mut s.renderbuffer);
            (self.api.gl_get_integerv)(GL_TEXTURE_BINDING_2D, &mut s.texture);
            s.scissor = (self.api.gl_is_enabled)(GL_SCISSOR_TEST);
        }
        s
    }

    fn restore(&self, s: &SavedState) {
        unsafe {
            (self.api.gl_bind_framebuffer)(GL_DRAW_FRAMEBUFFER_ANGLE, s.draw_framebuffer as GlUint);
            (self.api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, s.read_framebuffer as GlUint);
            (self.api.gl_bind_renderbuffer)(GL_RENDERBUFFER, s.renderbuffer as GlUint);
            (self.api.gl_bind_texture)(GL_TEXTURE_2D, s.texture as GlUint);
            if s.scissor != GL_FALSE {
                (self.api.gl_enable)(GL_SCISSOR_TEST);
            } else {
                (self.api.gl_disable)(GL_SCISSOR_TEST);
            }
        }
    }

    fn free_buffers(api: &Library, inner: &mut ContextInner) {
        unsafe {
            (api.gl_delete_framebuffers)(1, &inner.draw);
            (api.gl_delete_framebuffers)(1, &inner.read);
            (api.gl_delete_renderbuffers)(1, &inner.color);
            (api.gl_delete_renderbuffers)(1, &inner.depth_stencil);
            (api.gl_delete_renderbuffers)(1, &inner.read_color);
        }
        inner.draw = 0;
        inner.read = 0;
        inner.color = 0;
        inner.depth_stencil = 0;
        inner.read_color = 0;
    }

    fn storage(&self, buffer: GlUint, format: GlEnum, w: i32, h: i32) {
        unsafe {
            (self.api.gl_bind_renderbuffer)(GL_RENDERBUFFER, buffer);
            if (self.flags & FLAG_ANTIALIAS) != 0 {
                (self.api.multisample)(GL_RENDERBUFFER, 4, format, w, h);
            } else {
                (self.api.gl_renderbuffer_storage)(GL_RENDERBUFFER, format, w, h);
            }
        }
    }

    fn allocate_inner(&self, inner: &mut ContextInner, w: i32, h: i32) -> Result<(), String> {
        require(
            w > 0 && h > 0 && w <= 8192 && h <= 8192,
            "Invalid WebGL dimensions",
        )?;
        require(
            (w as u64) * (h as u64) <= 16_777_216,
            "WebGL pixel budget exceeded",
        )?;
        let fresh = inner.draw == 0;
        let saved = if fresh { None } else { Some(self.save()) };
        if fresh {
            unsafe {
                (self.api.gl_gen_framebuffers)(1, &mut inner.draw);
                (self.api.gl_gen_renderbuffers)(1, &mut inner.color);
            }
        }
        self.storage(inner.color, GL_RGBA8_OES, w, h);
        unsafe {
            (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, inner.draw);
            (self.api.gl_framebuffer_renderbuffer)(
                GL_FRAMEBUFFER,
                GL_COLOR_ATTACHMENT0,
                GL_RENDERBUFFER,
                inner.color,
            );
        }
        if (self.flags & (FLAG_DEPTH | FLAG_STENCIL)) != 0 {
            if inner.depth_stencil == 0 {
                unsafe { (self.api.gl_gen_renderbuffers)(1, &mut inner.depth_stencil) };
            }
            let both = (self.flags & FLAG_DEPTH) != 0 && (self.flags & FLAG_STENCIL) != 0;
            let format = if both {
                GL_DEPTH24_STENCIL8_OES
            } else if (self.flags & FLAG_DEPTH) != 0 {
                GL_DEPTH_COMPONENT16
            } else {
                GL_STENCIL_INDEX8
            };
            self.storage(inner.depth_stencil, format, w, h);
            if (self.flags & FLAG_DEPTH) != 0 {
                unsafe {
                    (self.api.gl_framebuffer_renderbuffer)(
                        GL_FRAMEBUFFER,
                        GL_DEPTH_ATTACHMENT,
                        GL_RENDERBUFFER,
                        inner.depth_stencil,
                    );
                }
            }
            if (self.flags & FLAG_STENCIL) != 0 {
                unsafe {
                    (self.api.gl_framebuffer_renderbuffer)(
                        GL_FRAMEBUFFER,
                        GL_STENCIL_ATTACHMENT,
                        GL_RENDERBUFFER,
                        inner.depth_stencil,
                    );
                }
            }
        }
        require(
            unsafe { (self.api.gl_check_framebuffer_status)(GL_FRAMEBUFFER) }
                == GL_FRAMEBUFFER_COMPLETE,
            "Incomplete WebGL drawing buffer",
        )?;
        if (self.flags & FLAG_ANTIALIAS) != 0 {
            if inner.read == 0 {
                unsafe {
                    (self.api.gl_gen_framebuffers)(1, &mut inner.read);
                    (self.api.gl_gen_renderbuffers)(1, &mut inner.read_color);
                }
            }
            unsafe {
                (self.api.gl_bind_renderbuffer)(GL_RENDERBUFFER, inner.read_color);
                (self.api.gl_renderbuffer_storage)(GL_RENDERBUFFER, GL_RGBA8_OES, w, h);
                (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, inner.read);
                (self.api.gl_framebuffer_renderbuffer)(
                    GL_FRAMEBUFFER,
                    GL_COLOR_ATTACHMENT0,
                    GL_RENDERBUFFER,
                    inner.read_color,
                );
            }
            require(
                unsafe { (self.api.gl_check_framebuffer_status)(GL_FRAMEBUFFER) }
                    == GL_FRAMEBUFFER_COMPLETE,
                "Incomplete WebGL read buffer",
            )?;
        }
        inner.width = w;
        inner.height = h;
        if let Some(s) = saved {
            self.restore(&s);
        } else {
            unsafe {
                (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, inner.draw);
                (self.api.gl_bind_renderbuffer)(GL_RENDERBUFFER, 0);
            }
        }
        if fresh {
            let error = unsafe { (self.api.gl_get_error)() };
            if error != GL_NO_ERROR {
                return Err(format!(
                    "WebGL drawing buffer allocation failed (GL error {error})"
                ));
            }
        }
        Ok(())
    }

    fn clear_drawing_buffer(&self, inner: &ContextInner) {
        let saved = self.save();
        let mut clear = [0.0f32; 4];
        let mut depth = 0.0f32;
        let mut stencil = 0i32;
        let mut stencil_front = 0i32;
        let mut stencil_back = 0i32;
        let mut color_mask = [0u8; 4];
        let mut depth_mask = 0u8;
        unsafe {
            (self.api.gl_get_floatv)(GL_COLOR_CLEAR_VALUE, clear.as_mut_ptr());
            (self.api.gl_get_floatv)(GL_DEPTH_CLEAR_VALUE, &mut depth);
            (self.api.gl_get_integerv)(GL_STENCIL_CLEAR_VALUE, &mut stencil);
            (self.api.gl_get_integerv)(GL_STENCIL_WRITEMASK, &mut stencil_front);
            (self.api.gl_get_integerv)(GL_STENCIL_BACK_WRITEMASK, &mut stencil_back);
            (self.api.gl_get_booleanv)(GL_COLOR_WRITEMASK, color_mask.as_mut_ptr());
            (self.api.gl_get_booleanv)(GL_DEPTH_WRITEMASK, &mut depth_mask);
            (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, inner.draw);
            (self.api.gl_disable)(GL_SCISSOR_TEST);
            (self.api.gl_clear_color)(0.0, 0.0, 0.0, 0.0);
            (self.api.gl_clear_depthf)(1.0);
            (self.api.gl_clear_stencil)(0);
            (self.api.gl_color_mask)(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
            (self.api.gl_depth_mask)(GL_TRUE);
            (self.api.gl_stencil_mask_separate)(GL_FRONT_AND_BACK, 0xffff_ffff);
            let mut mask = GL_COLOR_BUFFER_BIT;
            if (self.flags & FLAG_DEPTH) != 0 {
                mask |= GL_DEPTH_BUFFER_BIT;
            }
            if (self.flags & FLAG_STENCIL) != 0 {
                mask |= GL_STENCIL_BUFFER_BIT;
            }
            (self.api.gl_clear)(mask);
            (self.api.gl_clear_color)(clear[0], clear[1], clear[2], clear[3]);
            (self.api.gl_clear_depthf)(depth);
            (self.api.gl_clear_stencil)(stencil);
            (self.api.gl_color_mask)(color_mask[0], color_mask[1], color_mask[2], color_mask[3]);
            (self.api.gl_depth_mask)(depth_mask);
            (self.api.gl_stencil_mask_separate)(GL_FRONT, stencil_front as GlUint);
            (self.api.gl_stencil_mask_separate)(GL_BACK, stencil_back as GlUint);
        }
        self.restore(&saved);
    }

    fn signal(&self, value: u64) -> Result<(), String> {
        let (Some(create_sync), Some(destroy_sync)) =
            (self.api.egl_create_sync, self.api.egl_destroy_sync)
        else {
            return Err("ANGLE lacks EGL 1.5 sync".to_string());
        };
        let event_ptr = Retained::as_ptr(&self.event) as EglAttrib;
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

    fn commit_inner(&self, inner: &mut ContextInner) -> Result<Arc<Frame>, String> {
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
            unsafe { msg_send![&*self.api.device, newTextureWithDescriptor: desc] };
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

        let saved = self.save();
        let mut target: GlUint = 0;
        let mut resolve: GlUint = 0;

        let commit_result = (|| -> Result<u64, String> {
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
            unsafe {
                (self.api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, inner.draw);
                (self.api.gl_bind_framebuffer)(GL_DRAW_FRAMEBUFFER_ANGLE, resolve);
                (self.api.gl_disable)(GL_SCISSOR_TEST);
                (self.api.blit)(
                    0,
                    0,
                    inner.width,
                    inner.height,
                    0,
                    0,
                    inner.width,
                    inner.height,
                    GL_COLOR_BUFFER_BIT,
                    GL_NEAREST,
                );
            }
            inner.event_value += 1;
            let value = inner.event_value;
            self.signal(value)?;
            Ok(value)
        })();

        // Always restore GL state and release temporary presentation objects.
        self.restore(&saved);
        unsafe {
            (self.api.gl_delete_framebuffers)(1, &resolve);
            (self.api.gl_delete_textures)(1, &target);
            (self.api.destroy_image)(self.api.display, image);
        }

        let value = commit_result?;
        if (self.flags & FLAG_PRESERVE) == 0 {
            self.clear_drawing_buffer(inner);
        }
        Ok(Arc::new(Frame::new(
            texture,
            self.event.clone(),
            value,
            (self.flags & FLAG_ALPHA) == 0,
        )))
    }

    fn bind_read_buffer(&self, inner: &ContextInner) {
        if (self.flags & FLAG_ANTIALIAS) == 0 {
            return;
        }
        let mut previous: GlInt = 0;
        unsafe {
            (self.api.gl_get_integerv)(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &mut previous);
            let scissor = (self.api.gl_is_enabled)(GL_SCISSOR_TEST);
            (self.api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, inner.draw);
            (self.api.gl_bind_framebuffer)(GL_DRAW_FRAMEBUFFER_ANGLE, inner.read);
            (self.api.gl_disable)(GL_SCISSOR_TEST);
            (self.api.blit)(
                0,
                0,
                inner.width,
                inner.height,
                0,
                0,
                inner.width,
                inner.height,
                GL_COLOR_BUFFER_BIT,
                GL_NEAREST,
            );
            if scissor != GL_FALSE {
                (self.api.gl_enable)(GL_SCISSOR_TEST);
            }
            (self.api.gl_bind_framebuffer)(GL_DRAW_FRAMEBUFFER_ANGLE, previous as GlUint);
            (self.api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, inner.read);
        }
    }

    fn unbind_read_buffer(&self) {
        if (self.flags & FLAG_ANTIALIAS) == 0 {
            return;
        }
        let mut previous: GlInt = 0;
        unsafe {
            (self.api.gl_get_integerv)(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &mut previous);
            (self.api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, previous as GlUint);
        }
    }

    fn destroy_context_inner(api: &Library, surface: u32, inner: &mut ContextInner) {
        if inner.context.is_null() {
            return;
        }
        trace_log!("destroy GL context (surface {surface})");
        unsafe {
            (api.egl_make_current)(api.display, EGL_NO_SURFACE, EGL_NO_SURFACE, inner.context);
            Self::free_buffers(api, inner);
            (api.gl_finish)();
            (api.egl_make_current)(api.display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            (api.egl_destroy_context)(api.display, inner.context);
        }
        inner.context = EGL_NO_CONTEXT;
    }
}

struct Registry {
    library: Option<Arc<Library>>,
    contexts: HashMap<u32, Arc<Context>>,
    surfaces: HashMap<u32, Surface>,
    next_id: u32,
}

impl Registry {
    fn allocate_token(&mut self) -> Result<u32, String> {
        require(self.next_id != 0, "WebGL token space exhausted")?;
        let token = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        Ok(token)
    }
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(|| {
    Mutex::new(Registry {
        library: None,
        contexts: HashMap::new(),
        surfaces: HashMap::new(),
        next_id: 1,
    })
});

struct ThreadContexts {
    tokens: Vec<u32>,
}

impl Drop for ThreadContexts {
    fn drop(&mut self) {
        if !self.tokens.is_empty() {
            trace_log!(
                "worker thread exiting with {} open context(s)",
                self.tokens.len()
            );
        }
        for token in self.tokens.drain(..) {
            let context = {
                let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
                let Some(ctx) = reg.contexts.remove(&token) else {
                    continue;
                };
                if let Some(surface) = reg.surfaces.get_mut(&ctx.surface) {
                    surface.bound = false;
                    if surface.closed {
                        reg.surfaces.remove(&ctx.surface);
                    }
                }
                ctx
            };
            drop(context);
        }
        let api = {
            let reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            reg.library.clone()
        };
        if let Some(api) = api {
            unsafe { (api.egl_release_thread)() };
        }
    }
}

thread_local! {
    static THREAD_CONTEXTS: RefCell<ThreadContexts> = const { RefCell::new(ThreadContexts { tokens: Vec::new() }) };
}

fn get_context(token: u32) -> Result<Arc<Context>, String> {
    let ctx = {
        let reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        reg.contexts
            .get(&token)
            .cloned()
            .ok_or_else(|| "Stale WebGL context".to_string())?
    };
    require(
        unsafe { libc::pthread_equal(ctx.thread, libc::pthread_self()) } != 0,
        "WebGL context belongs to another worker",
    )?;
    Ok(ctx)
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_error() -> *const c_char {
    FAILURE.with(|cell| cell.get().cast::<c_char>())
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_surface_open(width: c_int, height: c_int) -> u32 {
    boundary(0, || {
        require(
            width > 0 && height > 0 && width <= 8192 && height <= 8192,
            "Invalid WebGL surface dimensions",
        )?;
        let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        require(reg.surfaces.len() < 16, "WebGL surface budget exceeded")?;
        let token = reg.allocate_token()?;
        reg.surfaces.insert(
            token,
            Surface {
                width,
                height,
                closed: false,
                bound: false,
                latest: None,
            },
        );
        Ok(token)
    })
}

/// Retire a surface (its canvas unmounted). A context still bound to it fails
/// its next commit; the worker owns closing it.
#[unsafe(no_mangle)]
pub extern "C" fn yw_surface_close(token: u32) -> c_int {
    boundary(0, || {
        let dropped = {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let surface = reg
                .surfaces
                .get_mut(&token)
                .ok_or_else(|| "Stale WebGL surface".to_string())?;
            let dropped = surface.latest.take();
            if surface.bound {
                surface.closed = true;
            } else {
                reg.surfaces.remove(&token);
            }
            dropped
        };
        drop(dropped);
        Ok(1)
    })
}

/// # Safety
/// If non-null, `directory` must point to a NUL-terminated UTF-8 path string.
/// An empty string means ANGLE is linked into this process.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yw_create(directory: *const c_char, surface: u32, flags: u32) -> u32 {
    boundary(0, || {
        require(
            unsafe { pthread_main_np() } == 0,
            "WebGL context must be created in a worker",
        )?;
        require(!directory.is_null(), "Missing ANGLE directory")?;
        let dir = unsafe { CStr::from_ptr(directory) }
            .to_str()
            .map_err(|_| "Invalid ANGLE directory UTF-8")?;

        let (width, height, api) = {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            require(reg.contexts.len() < 8, "WebGL context budget exceeded")?;
            let (width, height) = {
                let s = reg
                    .surfaces
                    .get(&surface)
                    .filter(|s| !s.closed)
                    .ok_or_else(|| "Stale WebGL surface".to_string())?;
                require(!s.bound, "WebGL surface already has a context")?;
                (s.width, s.height)
            };
            if reg.library.is_none() {
                reg.library = Some(Arc::new(Library::open(dir)?));
            }
            let api = reg.library.as_ref().unwrap().clone();
            require(api.directory == dir, "Cannot mix ANGLE installations")?;
            if let Some(s) = reg.surfaces.get_mut(&surface) {
                s.bound = true;
            }
            (width, height, api)
        };

        let context = match Context::new(api, surface, flags, width, height) {
            Ok(c) => Arc::new(c),
            Err(err) => {
                let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(s) = reg.surfaces.get_mut(&surface) {
                    s.bound = false;
                    if s.closed {
                        reg.surfaces.remove(&surface);
                    }
                }
                return Err(err);
            }
        };

        let token = {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            match reg.allocate_token() {
                Ok(token) => {
                    trace_log!(
                        "create context {token} on surface {surface} (flags {flags}, {width}x{height})"
                    );
                    reg.contexts.insert(token, context);
                    token
                }
                Err(err) => {
                    if let Some(s) = reg.surfaces.get_mut(&surface) {
                        s.bound = false;
                        if s.closed {
                            reg.surfaces.remove(&surface);
                        }
                    }
                    drop(reg);
                    drop(context);
                    return Err(err);
                }
            }
        };
        THREAD_CONTEXTS.with(|tc| tc.borrow_mut().tokens.push(token));
        Ok(token)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_resize(token: u32, width: c_int, height: c_int) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let mut inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        c.make_current_inner(&inner)?;
        if inner.width != width || inner.height != height {
            c.allocate_inner(&mut inner, width, height)?;
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_default_framebuffer(token: u32) -> u32 {
    boundary(0, || {
        let c = get_context(token)?;
        let inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        c.make_current_inner(&inner)?;
        Ok(inner.draw)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_make_current(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        c.make_current_inner(&inner)?;
        Ok(1)
    })
}

/// 1: published; 2: the context is lost (nothing published).
#[unsafe(no_mangle)]
pub extern "C" fn yw_commit(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let mut inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.lost {
            return Ok(2);
        }
        c.make_current_inner(&inner)?;
        if unsafe { (c.api.reset_status)() } != GL_NO_ERROR {
            inner.lost = true;
            trace_log!("context {token} lost (GPU reset)");
            return Ok(2);
        }
        {
            let reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let open = reg.surfaces.get(&c.surface).is_some_and(|s| !s.closed);
            require(open, "WebGL surface is closed")?;
        }
        require(
            LIVE_FRAMES.load(Ordering::Relaxed) < 16,
            "Retained WebGL frame budget exceeded",
        )?;
        let frame = c.commit_inner(&mut inner)?;
        let value = frame.value;
        let replaced = {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let surface = reg
                .surfaces
                .get_mut(&c.surface)
                .filter(|s| !s.closed)
                .ok_or_else(|| "WebGL surface is closed".to_string())?;
            // An unconsumed older frame is replaced, never queued: the desktop shows
            // the newest picture, and a lagging desktop costs no memory.
            surface.latest.replace(frame)
        };
        trace_log!(
            "commit context {token} frame {value}{}",
            if replaced.is_some() {
                " (replaced an unconsumed frame)"
            } else {
                ""
            }
        );
        drop(replaced);
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_read_begin(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        c.make_current_inner(&inner)?;
        c.bind_read_buffer(&inner);
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_read_end(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        c.make_current_inner(&inner)?;
        c.unbind_read_buffer();
        Ok(1)
    })
}

/// 0: usable; 1: lost (real reset, or a simulated loss).
#[unsafe(no_mangle)]
pub extern "C" fn yw_status(token: u32) -> c_int {
    boundary(-1, || {
        let c = get_context(token)?;
        let mut inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.lost {
            return Ok(1);
        }
        c.make_current_inner(&inner)?;
        if unsafe { (c.api.reset_status)() } != GL_NO_ERROR {
            inner.lost = true;
        }
        Ok(if inner.lost { 1 } else { 0 })
    })
}

/// WEBGL_lose_context.loseContext(): release every GL object.
#[unsafe(no_mangle)]
pub extern "C" fn yw_lose(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let mut inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.lost {
            return Ok(1);
        }
        c.make_current_inner(&inner)?;
        unsafe {
            (c.api.lose_context)(GL_GUILTY_CONTEXT_RESET_EXT, GL_INNOCENT_CONTEXT_RESET_EXT);
        }
        Context::destroy_context_inner(&c.api, c.surface, &mut inner);
        inner.lost = true;
        inner.simulated_loss = true;
        trace_log!("context {token} lost (simulated)");
        Ok(1)
    })
}

/// Restore a lost context with a fresh drawing buffer.
#[unsafe(no_mangle)]
pub extern "C" fn yw_restore(token: u32) -> c_int {
    boundary(0, || {
        let c = get_context(token)?;
        let mut inner = c.inner.lock().unwrap_or_else(|e| e.into_inner());
        require(inner.lost, "WebGL context is not lost")?;
        Context::destroy_context_inner(&c.api, c.surface, &mut inner);
        inner.draw = 0;
        inner.color = 0;
        inner.depth_stencil = 0;
        inner.read = 0;
        inner.read_color = 0;
        let (w, h) = (inner.width, inner.height);
        c.open_inner(&mut inner, w, h)?;
        trace_log!("context {token} restored");
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yw_close(token: u32) -> c_int {
    boundary(0, || {
        trace_log!("close {token}");
        let context = get_context(token)?;
        {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            reg.contexts.remove(&token);
            THREAD_CONTEXTS.with(|tc| tc.borrow_mut().tokens.retain(|&t| t != token));
            if let Some(surface) = reg.surfaces.get_mut(&context.surface) {
                surface.bound = false;
                if surface.closed {
                    reg.surfaces.remove(&context.surface);
                }
            }
        }
        drop(context);
        trace_log!("closed {token}");
        Ok(1)
    })
}

/// Contexts, open surfaces and frames still alive (zero after clean teardown).
#[unsafe(no_mangle)]
pub extern "C" fn yw_live() -> u32 {
    std::panic::catch_unwind(|| {
        let reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        (reg.contexts.len() + reg.surfaces.len()) as u32 + LIVE_FRAMES.load(Ordering::Relaxed)
    })
    .unwrap_or(0)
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
        let frame = {
            let mut reg = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let entry = reg
                .surfaces
                .get_mut(&surface)
                .ok_or_else(|| "Stale WebGL surface".to_string())?;
            require(!entry.closed, "WebGL surface is closed")?;
            entry.latest.take()
        };
        let Some(frame) = frame else {
            return Ok(0);
        };
        let texture = (Retained::as_ptr(&frame.texture) as *mut AnyObject).cast::<c_void>();
        let event = (Retained::as_ptr(&frame.event) as *mut AnyObject).cast::<c_void>();
        let value = frame.value;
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
                drop(Box::from_raw(handle.cast::<Arc<Frame>>()));
            });
        }
    });
}

// Keep unused-type silence clean for libc::c_uint alias if needed.
const _: c_uint = 0;

#[cfg(test)]
mod tests {
    use super::*;

    fn last_error() -> String {
        unsafe { CStr::from_ptr(yw_error()) }
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn surface_lifecycle_validation_and_budgets() {
        assert_eq!(yw_surface_open(0, 16), 0);
        assert!(last_error().contains("Invalid WebGL surface dimensions"));
        assert_eq!(yw_surface_open(8193, 16), 0);

        let s = yw_surface_open(64, 32);
        assert_ne!(s, 0);
        assert_eq!(yw_live(), 1);

        let mut frame = YoreWebGLFrame {
            handle: std::ptr::null_mut(),
            texture: std::ptr::null_mut(),
            event: std::ptr::null_mut(),
            value: 0,
            opaque: 0,
        };
        assert_eq!(unsafe { yw_surface_take_frame(s, &mut frame) }, 0);
        assert_eq!(yw_surface_close(s), 1);
        assert_eq!(yw_surface_close(s), 0);
        assert!(last_error().contains("Stale WebGL surface"));
        assert_eq!(yw_live(), 0);
    }

    #[test]
    fn linked_angle_names_the_missing_entry_point() {
        // The test binary does not link ANGLE, so the linked mode must fail
        // loudly with the symbol it could not find, never fall back to a path.
        let err = match Library::open("") {
            Ok(_) => panic!("linked ANGLE opened in a process without it"),
            Err(e) => e,
        };
        assert_eq!(err, "EGL_GetProcAddress");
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
