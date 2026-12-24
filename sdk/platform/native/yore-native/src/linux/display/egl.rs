//! EGL on a GBM device: the desktop's GL context when it owns the display,
//! and the surface each screen's frames are drawn on.

use std::ffi::{c_char, c_int, c_void};
use std::ptr;

const PLATFORM_GBM: u32 = 0x31D7;
const OPENGL_ES_API: u32 = 0x30A0;
const NONE: c_int = 0x3038;
const SURFACE_TYPE: c_int = 0x3033;
const WINDOW_BIT: c_int = 0x0004;
const RENDERABLE_TYPE: c_int = 0x3040;
const OPENGL_ES3_BIT: c_int = 0x0040;
const RED_SIZE: c_int = 0x3024;
const GREEN_SIZE: c_int = 0x3023;
const BLUE_SIZE: c_int = 0x3022;
const NATIVE_VISUAL_ID: c_int = 0x302E;
const CONTEXT_MAJOR_VERSION: c_int = 0x3098;
const CONTEXT_MINOR_VERSION: c_int = 0x30FB;

/// The scanout formats a screen's surface may have (DRM fourcc).
pub const XRGB8888: u32 = u32::from_le_bytes(*b"XR24");
const ARGB8888: u32 = u32::from_le_bytes(*b"AR24");

#[link(name = "EGL")]
unsafe extern "C" {
    fn eglGetError() -> c_int;
    fn eglGetPlatformDisplay(
        platform: u32,
        native: *mut c_void,
        attributes: *const isize,
    ) -> *mut c_void;
    fn eglInitialize(display: *mut c_void, major: *mut c_int, minor: *mut c_int) -> u32;
    fn eglTerminate(display: *mut c_void) -> u32;
    fn eglBindAPI(api: u32) -> u32;
    fn eglChooseConfig(
        display: *mut c_void,
        attributes: *const c_int,
        configs: *mut *mut c_void,
        size: c_int,
        count: *mut c_int,
    ) -> u32;
    fn eglGetConfigAttrib(
        display: *mut c_void,
        config: *mut c_void,
        attribute: c_int,
        value: *mut c_int,
    ) -> u32;
    fn eglCreateContext(
        display: *mut c_void,
        config: *mut c_void,
        share: *mut c_void,
        attributes: *const c_int,
    ) -> *mut c_void;
    fn eglDestroyContext(display: *mut c_void, context: *mut c_void) -> u32;
    fn eglCreatePlatformWindowSurface(
        display: *mut c_void,
        config: *mut c_void,
        native: *mut c_void,
        attributes: *const isize,
    ) -> *mut c_void;
    fn eglDestroySurface(display: *mut c_void, surface: *mut c_void) -> u32;
    fn eglMakeCurrent(
        display: *mut c_void,
        draw: *mut c_void,
        read: *mut c_void,
        context: *mut c_void,
    ) -> u32;
    fn eglSwapBuffers(display: *mut c_void, surface: *mut c_void) -> u32;
    fn eglGetProcAddress(name: *const c_char) -> *mut c_void;
}

/// A GL or EGL entry point, from the one EGL library of the process.
pub fn proc_address(name: &std::ffi::CStr) -> *mut c_void {
    unsafe { eglGetProcAddress(name.as_ptr()) }
}

fn failed(what: &str) -> String {
    format!("{what}: EGL {:#x}", unsafe { eglGetError() })
}

pub struct Egl {
    display: *mut c_void,
    config: *mut c_void,
    context: *mut c_void,
    /// The scanout format its surfaces have.
    pub format: u32,
}

impl Egl {
    /// # Safety
    /// `device` must be a `gbm_device` that outlives this.
    pub unsafe fn new(device: *mut c_void) -> Result<Self, String> {
        let mut egl = unsafe { Self::start(PLATFORM_GBM, device) }?;
        (egl.config, egl.format) = egl.scanout_config()?;
        egl.create_context()?;
        Ok(egl)
    }

    /// # Safety
    /// `native` must be a display of `platform` that outlives this.
    unsafe fn start(platform: u32, native: *mut c_void) -> Result<Self, String> {
        let display = unsafe { eglGetPlatformDisplay(platform, native, ptr::null()) };
        if display.is_null() {
            return Err(failed("no EGL display on the GPU"));
        }
        let egl = Self {
            display,
            config: ptr::null_mut(),
            context: ptr::null_mut(),
            format: XRGB8888,
        };
        unsafe {
            if eglInitialize(display, ptr::null_mut(), ptr::null_mut()) == 0 {
                return Err(failed("EGL did not start"));
            }
            if eglBindAPI(OPENGL_ES_API) == 0 {
                return Err(failed("EGL has no OpenGL ES"));
            }
        }
        Ok(egl)
    }

    fn create_context(&mut self) -> Result<(), String> {
        let version = [CONTEXT_MAJOR_VERSION, 3, CONTEXT_MINOR_VERSION, 0, NONE];
        let none = ptr::null_mut();
        self.context =
            unsafe { eglCreateContext(self.display, self.config, none, version.as_ptr()) };
        if self.context.is_null() {
            return Err(failed("no OpenGL ES 3 context"));
        }
        self.make_current(None)
    }

    /// A context with no screen, which draws only to textures.
    #[cfg(test)]
    pub fn offscreen() -> Result<Self, String> {
        const PLATFORM_SURFACELESS: u32 = 0x31DD;
        let mut egl = unsafe { Self::start(PLATFORM_SURFACELESS, ptr::null_mut()) }?;
        egl.create_context()?;
        Ok(egl)
    }

    /// The first config whose pixels a screen can scan out.
    fn scanout_config(&self) -> Result<(*mut c_void, u32), String> {
        let wanted = [
            SURFACE_TYPE,
            WINDOW_BIT,
            RENDERABLE_TYPE,
            OPENGL_ES3_BIT,
            RED_SIZE,
            8,
            GREEN_SIZE,
            8,
            BLUE_SIZE,
            8,
            NONE,
        ];
        let mut configs = [ptr::null_mut(); 128];
        let mut count = 0;
        let found = unsafe {
            eglChooseConfig(
                self.display,
                wanted.as_ptr(),
                configs.as_mut_ptr(),
                configs.len() as c_int,
                &mut count,
            )
        };
        if found == 0 {
            return Err(failed("no EGL config"));
        }
        for format in [XRGB8888, ARGB8888] {
            for &config in &configs[..count.max(0) as usize] {
                let mut visual = 0;
                unsafe { eglGetConfigAttrib(self.display, config, NATIVE_VISUAL_ID, &mut visual) };
                if visual as u32 == format {
                    return Ok((config, format));
                }
            }
        }
        Err("EGL has no config a screen can show".to_string())
    }

    /// # Safety
    /// `native` must be a `gbm_surface` of this one's `format`, destroyed
    /// after the surface.
    pub unsafe fn create_surface(&self, native: *mut c_void) -> Result<*mut c_void, String> {
        let surface = unsafe {
            eglCreatePlatformWindowSurface(self.display, self.config, native, ptr::null())
        };
        if surface.is_null() {
            return Err(failed("no EGL surface for a screen"));
        }
        Ok(surface)
    }

    pub fn destroy_surface(&self, surface: *mut c_void) {
        unsafe { eglDestroySurface(self.display, surface) };
    }

    /// Draws go to `surface`; with none, only to textures.
    pub fn make_current(&self, surface: Option<*mut c_void>) -> Result<(), String> {
        let surface = surface.unwrap_or(ptr::null_mut());
        if unsafe { eglMakeCurrent(self.display, surface, surface, self.context) } == 0 {
            return Err(failed("the GL context could not be made current"));
        }
        Ok(())
    }

    pub fn swap(&self, surface: *mut c_void) -> Result<(), String> {
        if unsafe { eglSwapBuffers(self.display, surface) } == 0 {
            return Err(failed("a screen's frame was not taken"));
        }
        Ok(())
    }
}

impl Drop for Egl {
    fn drop(&mut self) {
        unsafe {
            let none = ptr::null_mut();
            eglMakeCurrent(self.display, none, none, none);
            if !self.context.is_null() {
                eglDestroyContext(self.display, self.context);
            }
            eglTerminate(self.display);
        }
    }
}
