//! The few GLES 3 calls the Linux hosts make beside Skia's: a window's
//! persistent output texture, and its blit to the window's own framebuffer.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::sync::OnceLock;

use super::display::{Turn, proc_address};

pub const TEXTURE_2D: u32 = 0x0DE1;
pub const RGBA8: u32 = 0x8058;
const FRAMEBUFFER: u32 = 0x8D40;
const READ_FRAMEBUFFER: u32 = 0x8CA8;
const DRAW_FRAMEBUFFER: u32 = 0x8CA9;
const COLOR_ATTACHMENT0: u32 = 0x8CE0;
const FRAMEBUFFER_COMPLETE: u32 = 0x8CD5;
const COLOR_BUFFER_BIT: u32 = 0x4000;
const TRIANGLE_STRIP: u32 = 0x0005;
const ONE: u32 = 1;
const ONE_MINUS_SRC_ALPHA: u32 = 0x0303;
const FUNC_ADD: u32 = 0x8006;
const CULL_FACE: u32 = 0x0B44;
const DEPTH_TEST: u32 = 0x0B71;
const STENCIL_TEST: u32 = 0x0B90;
const BLEND: u32 = 0x0BE2;
const TEXTURE0: u32 = 0x84C0;
const FRAGMENT_SHADER: u32 = 0x8B30;
const VERTEX_SHADER: u32 = 0x8B31;
const LINK_STATUS: u32 = 0x8B82;
const NEAREST: u32 = 0x2600;
const LINEAR: u32 = 0x2601;
const SCISSOR_TEST: u32 = 0x0C11;
const TEXTURE_MIN_FILTER: u32 = 0x2801;
const TEXTURE_MAG_FILTER: u32 = 0x2800;
const TEXTURE_WRAP_S: u32 = 0x2802;
const TEXTURE_WRAP_T: u32 = 0x2803;
const CLAMP_TO_EDGE: u32 = 0x812F;
const RENDERER: u32 = 0x1F01;
/// 8-bit BGRA, the byte order of `wl_shm`'s own formats
/// (`EXT_texture_format_BGRA8888`).
pub const BGRA8: u32 = 0x93A1;
const BGRA: u32 = 0x80E1;
const RGBA: u32 = 0x1908;
const UNSIGNED_BYTE: u32 = 0x1401;
const UNPACK_ROW_LENGTH: u32 = 0x0CF2;
const UNPACK_SKIP_PIXELS: u32 = 0x0CF4;
const UNPACK_SKIP_ROWS: u32 = 0x0CF3;
const UNPACK_ALIGNMENT: u32 = 0x0CF5;

macro_rules! table {
    ($($field:ident: $name:literal, fn($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        pub struct Gl { $(pub $field: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)* }
        impl Gl {
            fn load() -> Result<Self, String> {
                Ok(Self { $($field: unsafe {
                    let pointer = proc_address($name);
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
    tex_sub_image_2d: c"glTexSubImage2D", fn(u32, c_int, c_int, c_int, c_int, c_int, u32, u32, *const c_void);
    pixel_storei: c"glPixelStorei", fn(u32, c_int);
    tex_parameteri: c"glTexParameteri", fn(u32, u32, c_int);
    gen_framebuffers: c"glGenFramebuffers", fn(c_int, *mut u32);
    delete_framebuffers: c"glDeleteFramebuffers", fn(c_int, *const u32);
    bind_framebuffer: c"glBindFramebuffer", fn(u32, u32);
    framebuffer_texture_2d: c"glFramebufferTexture2D", fn(u32, u32, u32, u32, c_int);
    check_framebuffer_status: c"glCheckFramebufferStatus", fn(u32) -> u32;
    blit_framebuffer: c"glBlitFramebuffer", fn(c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_int, u32, u32);
    enable: c"glEnable", fn(u32);
    disable: c"glDisable", fn(u32);
    viewport: c"glViewport", fn(c_int, c_int, c_int, c_int);
    color_mask: c"glColorMask", fn(u8, u8, u8, u8);
    blend_func: c"glBlendFunc", fn(u32, u32);
    blend_equation: c"glBlendEquation", fn(u32);
    active_texture: c"glActiveTexture", fn(u32);
    bind_sampler: c"glBindSampler", fn(u32, u32);
    gen_vertex_arrays: c"glGenVertexArrays", fn(c_int, *mut u32);
    delete_vertex_arrays: c"glDeleteVertexArrays", fn(c_int, *const u32);
    bind_vertex_array: c"glBindVertexArray", fn(u32);
    create_shader: c"glCreateShader", fn(u32) -> u32;
    shader_source: c"glShaderSource", fn(u32, c_int, *const *const c_char, *const c_int);
    compile_shader: c"glCompileShader", fn(u32);
    delete_shader: c"glDeleteShader", fn(u32);
    create_program: c"glCreateProgram", fn() -> u32;
    attach_shader: c"glAttachShader", fn(u32, u32);
    link_program: c"glLinkProgram", fn(u32);
    get_programiv: c"glGetProgramiv", fn(u32, u32, *mut c_int);
    delete_program: c"glDeleteProgram", fn(u32);
    use_program: c"glUseProgram", fn(u32);
    get_uniform_location: c"glGetUniformLocation", fn(u32, *const c_char) -> c_int;
    uniform_4f: c"glUniform4f", fn(c_int, f32, f32, f32, f32);
    draw_arrays: c"glDrawArrays", fn(u32, c_int, c_int);
    scissor: c"glScissor", fn(c_int, c_int, c_int, c_int);
    clear_color: c"glClearColor", fn(f32, f32, f32, f32);
    clear: c"glClear", fn(u32);
    get_string: c"glGetString", fn(u32) -> *const c_char;
    get_error: c"glGetError", fn() -> u32;
    finish: c"glFinish", fn();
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

    /// Has what is drawn next go into the picture.
    #[cfg(test)]
    pub fn bind(&self) {
        unsafe { (gl().expect("GL").bind_framebuffer)(FRAMEBUFFER, self.framebuffer) };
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

/// A part of the picture, in its pixels from the top left, and the size of the
/// framebuffer it fills.
pub struct Region {
    pub x: c_int,
    pub y: c_int,
    pub width: c_int,
    pub height: c_int,
    pub to: (c_int, c_int),
}

impl Output {
    /// Fills the current surface's own framebuffer with a part of the picture.
    pub fn blit_region(&self, part: Region) -> Result<(), String> {
        let gl = gl()?;
        // Rows count from the bottom in both.
        let bottom = self.height - part.y - part.height;
        let filter = if (part.width, part.height) == part.to {
            NEAREST
        } else {
            LINEAR
        };
        unsafe {
            (gl.disable)(SCISSOR_TEST);
            (gl.bind_framebuffer)(READ_FRAMEBUFFER, self.framebuffer);
            (gl.bind_framebuffer)(DRAW_FRAMEBUFFER, 0);
            (gl.blit_framebuffer)(
                part.x,
                bottom,
                part.x + part.width,
                bottom + part.height,
                0,
                0,
                part.to.0,
                part.to.1,
                COLOR_BUFFER_BIT,
                filter,
            );
            (gl.bind_framebuffer)(FRAMEBUFFER, 0);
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

/// One client surface's picture: uploaded from its shared memory, or the
/// texture its own GPU buffer is.
pub struct Picture {
    pub texture: u32,
    pub format: u32,
    pub width: c_int,
    pub height: c_int,
}

impl Picture {
    /// An empty picture; `format` is `BGRA8` or `RGBA8`.
    pub fn new(width: c_int, height: c_int, format: u32) -> Result<Self, String> {
        let gl = gl()?;
        let mut texture = 0;
        unsafe {
            while (gl.get_error)() != 0 {}
            (gl.gen_textures)(1, &mut texture);
            (gl.bind_texture)(TEXTURE_2D, texture);
            (gl.tex_storage_2d)(TEXTURE_2D, 1, format, width, height);
            for (name, value) in [
                (TEXTURE_MIN_FILTER, NEAREST),
                (TEXTURE_MAG_FILTER, NEAREST),
                (TEXTURE_WRAP_S, CLAMP_TO_EDGE),
                (TEXTURE_WRAP_T, CLAMP_TO_EDGE),
            ] {
                (gl.tex_parameteri)(TEXTURE_2D, name, value as c_int);
            }
            (gl.bind_texture)(TEXTURE_2D, 0);
            let picture = Self {
                texture,
                format,
                width,
                height,
            };
            match (gl.get_error)() {
                0 => Ok(picture),
                code => Err(format!("a {width}x{height} client texture: GL {code:#x}")),
            }
        }
    }

    /// A picture whose pixels `bind` gives the texture target it is called with.
    pub fn shared(width: c_int, height: c_int, bind: impl FnOnce(u32)) -> Result<Self, String> {
        let gl = gl()?;
        let mut picture = Self {
            texture: 0,
            format: RGBA8,
            width,
            height,
        };
        unsafe {
            while (gl.get_error)() != 0 {}
            (gl.gen_textures)(1, &mut picture.texture);
            (gl.bind_texture)(TEXTURE_2D, picture.texture);
            for (name, value) in [
                (TEXTURE_MIN_FILTER, NEAREST),
                (TEXTURE_MAG_FILTER, NEAREST),
                (TEXTURE_WRAP_S, CLAMP_TO_EDGE),
                (TEXTURE_WRAP_T, CLAMP_TO_EDGE),
            ] {
                (gl.tex_parameteri)(TEXTURE_2D, name, value as c_int);
            }
            bind(TEXTURE_2D);
            (gl.bind_texture)(TEXTURE_2D, 0);
            match (gl.get_error)() {
                0 => Ok(picture),
                code => Err(format!("a {width}x{height} shared texture: GL {code:#x}")),
            }
        }
    }

    /// Replaces the rectangles `(x, y, width, height)` from `pixels`, whose
    /// rows are `stride` bytes apart.
    ///
    /// # Safety
    /// `pixels` must cover `stride` bytes for every one of the picture's rows.
    pub unsafe fn upload(
        &self,
        pixels: *const c_void,
        stride: c_int,
        rects: &[(c_int, c_int, c_int, c_int)],
    ) -> Result<(), String> {
        let gl = gl()?;
        let order = if self.format == BGRA8 { BGRA } else { RGBA };
        unsafe {
            (gl.bind_texture)(TEXTURE_2D, self.texture);
            (gl.pixel_storei)(UNPACK_ALIGNMENT, 4);
            (gl.pixel_storei)(UNPACK_ROW_LENGTH, stride / 4);
            for &(x, y, w, h) in rects {
                (gl.pixel_storei)(UNPACK_SKIP_PIXELS, x);
                (gl.pixel_storei)(UNPACK_SKIP_ROWS, y);
                (gl.tex_sub_image_2d)(TEXTURE_2D, 0, x, y, w, h, order, UNSIGNED_BYTE, pixels);
            }
            for name in [UNPACK_ROW_LENGTH, UNPACK_SKIP_PIXELS, UNPACK_SKIP_ROWS] {
                (gl.pixel_storei)(name, 0);
            }
            (gl.bind_texture)(TEXTURE_2D, 0);
        }
        Ok(())
    }

    /// Makes the rectangles opaque, whatever alpha was uploaded there.
    pub fn fill_alpha(&self, rects: &[(c_int, c_int, c_int, c_int)]) -> Result<(), String> {
        let gl = gl()?;
        let mut framebuffer = 0;
        unsafe {
            (gl.gen_framebuffers)(1, &mut framebuffer);
            (gl.bind_framebuffer)(FRAMEBUFFER, framebuffer);
            (gl.framebuffer_texture_2d)(
                FRAMEBUFFER,
                COLOR_ATTACHMENT0,
                TEXTURE_2D,
                self.texture,
                0,
            );
            let status = (gl.check_framebuffer_status)(FRAMEBUFFER);
            if status == FRAMEBUFFER_COMPLETE {
                (gl.enable)(SCISSOR_TEST);
                (gl.color_mask)(0, 0, 0, 1);
                (gl.clear_color)(0.0, 0.0, 0.0, 1.0);
                for &(x, y, w, h) in rects {
                    (gl.scissor)(x, y, w, h);
                    (gl.clear)(COLOR_BUFFER_BIT);
                }
                (gl.color_mask)(1, 1, 1, 1);
                (gl.disable)(SCISSOR_TEST);
            }
            (gl.bind_framebuffer)(FRAMEBUFFER, 0);
            (gl.delete_framebuffers)(1, &framebuffer);
            if status != FRAMEBUFFER_COMPLETE {
                return Err(format!("client framebuffer incomplete ({status:#x})"));
            }
        }
        Ok(())
    }
}

impl Drop for Picture {
    fn drop(&mut self) {
        if let Ok(gl) = gl() {
            unsafe { (gl.delete_textures)(1, &self.texture) };
        }
    }
}

const OVER_VERTEX: &CStr = c"#version 300 es
uniform vec4 place;
uniform vec4 part;
uniform vec4 turn;
out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  at = part.xy + corner * part.zw;
  vec2 to = place.xy + corner * place.zw;
  gl_Position = vec4(dot(turn.xy, to), dot(turn.zw, to), 0.0, 1.0);
}";
// A whole screen is drawn with it: 16 bits do not tell its columns apart.
const OVER_FRAGMENT: &CStr = c"#version 300 es
precision highp float;
uniform sampler2D picture;
in vec2 at;
out vec4 color;
void main() { color = texture(picture, at); }";

/// Draws a picture on the current framebuffer in the two ways a blit cannot:
/// over what is there, and turned.
pub struct Overlay {
    program: u32,
    vertices: u32,
    place: c_int,
    part: c_int,
    turn: c_int,
}

impl Overlay {
    pub fn new() -> Result<Self, String> {
        let gl = gl()?;
        unsafe {
            let program = (gl.create_program)();
            let shaders = [
                (VERTEX_SHADER, OVER_VERTEX),
                (FRAGMENT_SHADER, OVER_FRAGMENT),
            ];
            for (kind, source) in shaders {
                let shader = (gl.create_shader)(kind);
                (gl.shader_source)(shader, 1, &source.as_ptr(), std::ptr::null());
                (gl.compile_shader)(shader);
                (gl.attach_shader)(program, shader);
                (gl.delete_shader)(shader);
            }
            (gl.link_program)(program);
            let mut linked = 0;
            (gl.get_programiv)(program, LINK_STATUS, &mut linked);
            let mut overlay = Self {
                program,
                vertices: 0,
                place: (gl.get_uniform_location)(program, c"place".as_ptr()),
                part: (gl.get_uniform_location)(program, c"part".as_ptr()),
                turn: (gl.get_uniform_location)(program, c"turn".as_ptr()),
            };
            (gl.gen_vertex_arrays)(1, &mut overlay.vertices);
            if linked == 0 {
                return Err("the overlay's shaders did not link".to_string());
            }
            Ok(overlay)
        }
    }

    /// Draws `picture`, premultiplied, over the current framebuffer at `area`
    /// of the upright picture of the size `to` that it shows turned.
    pub fn draw(
        &self,
        picture: &Picture,
        area: (c_int, c_int, c_int, c_int),
        to: (c_int, c_int),
        turn: Turn,
    ) -> Result<(), String> {
        let gl = gl()?;
        unsafe {
            (gl.enable)(BLEND);
            (gl.blend_equation)(FUNC_ADD);
            (gl.blend_func)(ONE, ONE_MINUS_SRC_ALPHA);
            (gl.active_texture)(TEXTURE0);
            (gl.bind_texture)(TEXTURE_2D, picture.texture);
        }
        self.quad(gl, [0.0, 0.0, 1.0, 1.0], area, to, turn);
        unsafe { (gl.disable)(BLEND) };
        Ok(())
    }

    /// Fills the current framebuffer with a part of `picture`, turned: what
    /// `Output::blit_region` does upright. `part.to` is the size
    /// it has before the turn.
    pub fn fill(&self, picture: &Output, part: Region, turn: Turn) -> Result<(), String> {
        let gl = gl()?;
        let (wide, high) = (picture.width as f32, picture.height as f32);
        // Rows count from the bottom in the picture.
        let of = [
            part.x as f32 / wide,
            1.0 - part.y as f32 / high,
            part.width as f32 / wide,
            -part.height as f32 / high,
        ];
        let smooth = (part.width, part.height) != part.to;
        let filter = |kind: u32| unsafe {
            for name in [TEXTURE_MIN_FILTER, TEXTURE_MAG_FILTER] {
                (gl.tex_parameteri)(TEXTURE_2D, name, kind as c_int);
            }
        };
        unsafe {
            (gl.disable)(BLEND);
            (gl.active_texture)(TEXTURE0);
            (gl.bind_texture)(TEXTURE_2D, picture.texture);
        }
        if smooth {
            filter(LINEAR);
        }
        self.quad(gl, of, (0, 0, part.to.0, part.to.1), part.to, turn);
        if smooth {
            unsafe { (gl.bind_texture)(TEXTURE_2D, picture.texture) };
            filter(NEAREST);
            unsafe { (gl.bind_texture)(TEXTURE_2D, 0) };
        }
        Ok(())
    }

    /// Draws a part of the texture that is bound.
    fn quad(
        &self,
        gl: &Gl,
        of: [f32; 4],
        (x, y, width, height): (c_int, c_int, c_int, c_int),
        to: (c_int, c_int),
        turn: Turn,
    ) {
        let part = |pixels: c_int, of: c_int| 2.0 * pixels as f32 / of as f32;
        let panel = turn.size(to);
        unsafe {
            for off in [SCISSOR_TEST, CULL_FACE, DEPTH_TEST, STENCIL_TEST] {
                (gl.disable)(off);
            }
            (gl.viewport)(0, 0, panel.0, panel.1);
            (gl.color_mask)(1, 1, 1, 1);
            (gl.bind_sampler)(0, 0);
            (gl.use_program)(self.program);
            (gl.bind_vertex_array)(self.vertices);
            // GL's rows count from the bottom.
            (gl.uniform_4f)(
                self.place,
                part(x, to.0) - 1.0,
                1.0 - part(y, to.1),
                part(width, to.0),
                -part(height, to.1),
            );
            let [a, b, c, d] = of;
            (gl.uniform_4f)(self.part, a, b, c, d);
            let [a, b, c, d] = turn.matrix();
            (gl.uniform_4f)(self.turn, a, b, c, d);
            (gl.draw_arrays)(TRIANGLE_STRIP, 0, 4);
            (gl.bind_vertex_array)(0);
            (gl.use_program)(0);
            (gl.bind_texture)(TEXTURE_2D, 0);
        }
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        if let Ok(gl) = gl() {
            unsafe {
                (gl.delete_program)(self.program);
                (gl.delete_vertex_arrays)(1, &self.vertices);
            }
        }
    }
}

/// Has what is drawn next go to the current surface itself.
pub fn draw_on_surface() -> Result<(), String> {
    unsafe { (gl()?.bind_framebuffer)(FRAMEBUFFER, 0) };
    Ok(())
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

/// Whether the processor draws in place of a GPU.
pub fn is_software() -> bool {
    static SOFTWARE: OnceLock<bool> = OnceLock::new();
    *SOFTWARE.get_or_init(|| {
        let name = renderer();
        name.contains("llvmpipe") || name.contains("softpipe")
    })
}

/// Waits for everything drawn so far.
pub fn finish() -> Result<(), String> {
    unsafe { (gl()?.finish)() };
    Ok(())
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
            let pointer = proc_address(name);
            if !pointer.is_null() {
                return Some(unsafe {
                    std::mem::transmute::<*mut c_void, SwapWithDamage>(pointer)
                });
            }
        }
        None
    })
}

type QuerySurface = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int, *mut c_int) -> u32;

/// The size of the buffer EGL draws the surface into now.
///
/// # Safety
/// `display` and `surface` must be EGL's, and live.
pub unsafe fn buffer_size(display: *mut c_void, surface: *mut c_void) -> Option<(c_int, c_int)> {
    const HEIGHT: c_int = 0x3056;
    const WIDTH: c_int = 0x3057;
    static QUERY: OnceLock<Option<QuerySurface>> = OnceLock::new();
    let query = (*QUERY.get_or_init(|| {
        let pointer = proc_address(c"eglQuerySurface");
        (!pointer.is_null())
            .then(|| unsafe { std::mem::transmute::<*mut c_void, QuerySurface>(pointer) })
    }))?;
    let (mut width, mut height) = (0, 0);
    let known = unsafe {
        query(display, surface, WIDTH, &mut width) != 0
            && query(display, surface, HEIGHT, &mut height) != 0
    };
    known.then_some((width, height))
}
