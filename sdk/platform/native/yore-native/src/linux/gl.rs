//! The few GLES 3 calls the Linux hosts make beside Skia's: a window's
//! persistent output texture, and its blit to the window's own framebuffer.

use std::ffi::{CStr, c_int, c_void};
use std::sync::OnceLock;

use crate::skia::sdl::{SDL_EGL_GetProcAddress, SDL_GL_GetProcAddress};

pub const TEXTURE_2D: u32 = 0x0DE1;
pub const RGBA8: u32 = 0x8058;
const FRAMEBUFFER: u32 = 0x8D40;
const READ_FRAMEBUFFER: u32 = 0x8CA8;
const DRAW_FRAMEBUFFER: u32 = 0x8CA9;
const COLOR_ATTACHMENT0: u32 = 0x8CE0;
const FRAMEBUFFER_COMPLETE: u32 = 0x8CD5;
const COLOR_BUFFER_BIT: u32 = 0x4000;
const NEAREST: u32 = 0x2600;
const SCISSOR_TEST: u32 = 0x0C11;
const TEXTURE_MIN_FILTER: u32 = 0x2801;
const TEXTURE_MAG_FILTER: u32 = 0x2800;
const TEXTURE_WRAP_S: u32 = 0x2802;
const TEXTURE_WRAP_T: u32 = 0x2803;
const CLAMP_TO_EDGE: u32 = 0x812F;
const RENDERER: u32 = 0x1F01;

macro_rules! table {
    ($($field:ident: $name:literal, fn($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        pub struct Gl { $(pub $field: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)* }
        impl Gl {
            fn load() -> Result<Self, String> {
                Ok(Self { $($field: unsafe {
                    let pointer = SDL_GL_GetProcAddress($name.as_ptr());
                    if pointer.is_null() {
                        return Err(format!("GL has no {}", $name.to_string_lossy()));
                    }
                    std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(pointer)
                },)* })
            }
        }
    };
}

table! {
    gen_textures: c"glGenTextures", fn(c_int, *mut u32);
    delete_textures: c"glDeleteTextures", fn(c_int, *const u32);
    bind_texture: c"glBindTexture", fn(u32, u32);
    tex_storage_2d: c"glTexStorage2D", fn(u32, c_int, u32, c_int, c_int);
    tex_parameteri: c"glTexParameteri", fn(u32, u32, c_int);
    gen_framebuffers: c"glGenFramebuffers", fn(c_int, *mut u32);
    delete_framebuffers: c"glDeleteFramebuffers", fn(c_int, *const u32);
    bind_framebuffer: c"glBindFramebuffer", fn(u32, u32);
    framebuffer_texture_2d: c"glFramebufferTexture2D", fn(u32, u32, u32, u32, c_int);
    check_framebuffer_status: c"glCheckFramebufferStatus", fn(u32) -> u32;
    blit_framebuffer: c"glBlitFramebuffer", fn(c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_int, u32, u32);
    disable: c"glDisable", fn(u32);
    get_string: c"glGetString", fn(u32) -> *const std::ffi::c_char;
    get_error: c"glGetError", fn() -> u32;
}

static GL: OnceLock<Result<Gl, String>> = OnceLock::new();

/// The GL calls, loaded once a context is current.
pub fn gl() -> Result<&'static Gl, String> {
    GL.get_or_init(Gl::load).as_ref().map_err(Clone::clone)
}

/// A window's persistent picture: Skia draws into `texture`, and `blit`
/// copies it to the framebuffer that is presented. Its content outlives the
/// swap, which is what makes a frame's buffer age 1.
pub struct Output {
    pub texture: u32,
    framebuffer: u32,
    width: c_int,
    height: c_int,
}

impl Output {
    pub fn new(width: c_int, height: c_int) -> Result<Self, String> {
        let gl = gl()?;
        let mut output = Self {
            texture: 0,
            framebuffer: 0,
            width,
            height,
        };
        unsafe {
            while (gl.get_error)() != 0 {}
            (gl.gen_textures)(1, &mut output.texture);
            (gl.bind_texture)(TEXTURE_2D, output.texture);
            (gl.tex_storage_2d)(TEXTURE_2D, 1, RGBA8, width, height);
            for (name, value) in [
                (TEXTURE_MIN_FILTER, NEAREST),
                (TEXTURE_MAG_FILTER, NEAREST),
                (TEXTURE_WRAP_S, CLAMP_TO_EDGE),
                (TEXTURE_WRAP_T, CLAMP_TO_EDGE),
            ] {
                (gl.tex_parameteri)(TEXTURE_2D, name, value as c_int);
            }
            (gl.bind_texture)(TEXTURE_2D, 0);
            (gl.gen_framebuffers)(1, &mut output.framebuffer);
            (gl.bind_framebuffer)(FRAMEBUFFER, output.framebuffer);
            (gl.framebuffer_texture_2d)(
                FRAMEBUFFER,
                COLOR_ATTACHMENT0,
                TEXTURE_2D,
                output.texture,
                0,
            );
            let status = (gl.check_framebuffer_status)(FRAMEBUFFER);
            (gl.bind_framebuffer)(FRAMEBUFFER, 0);
            if status != FRAMEBUFFER_COMPLETE {
                return Err(format!("output framebuffer incomplete ({status:#x})"));
            }
        }
        Ok(output)
    }

    /// Copies the picture to framebuffer `target` (0: the window's own),
    /// upside down when that one's rows run top-down.
    pub fn blit(&self, target: u32, flip: bool) -> Result<(), String> {
        let gl = gl()?;
        let (w, h) = (self.width, self.height);
        unsafe {
            (gl.disable)(SCISSOR_TEST);
            (gl.bind_framebuffer)(READ_FRAMEBUFFER, self.framebuffer);
            (gl.bind_framebuffer)(DRAW_FRAMEBUFFER, target);
            let (y0, y1) = if flip { (h, 0) } else { (0, h) };
            (gl.blit_framebuffer)(0, 0, w, h, 0, y0, w, y1, COLOR_BUFFER_BIT, NEAREST);
            (gl.bind_framebuffer)(FRAMEBUFFER, target);
        }
        Ok(())
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        if let Ok(gl) = gl() {
            unsafe {
                (gl.delete_framebuffers)(1, &self.framebuffer);
                (gl.delete_textures)(1, &self.texture);
            }
        }
    }
}

/// The GL renderer's name ("llvmpipe (…)" when there is no GPU).
pub fn renderer() -> String {
    let Ok(gl) = gl() else {
        return String::new();
    };
    let name = unsafe { (gl.get_string)(RENDERER) };
    if name.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(name) }
        .to_string_lossy()
        .into_owned()
}

type SwapWithDamage = unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_int, c_int) -> u32;

/// `eglSwapBuffersWithDamage`, where EGL has it.
pub fn swap_with_damage() -> Option<SwapWithDamage> {
    static SWAP: OnceLock<Option<SwapWithDamage>> = OnceLock::new();
    *SWAP.get_or_init(|| {
        for name in [
            c"eglSwapBuffersWithDamageKHR",
            c"eglSwapBuffersWithDamageEXT",
        ] {
            let pointer = unsafe { SDL_EGL_GetProcAddress(name.as_ptr()) };
            if !pointer.is_null() {
                return Some(unsafe {
                    std::mem::transmute::<*mut c_void, SwapWithDamage>(pointer)
                });
            }
        }
        None
    })
}
