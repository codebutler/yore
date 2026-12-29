//! ANGLE on the system's OpenGL ES, and how a committed frame gets to the app
//! on Linux.
//!
//! ANGLE's display and the app's are two, so nothing of the one is anything of
//! the other. A frame is a buffer of the card's memory (a DMA-BUF), allocated
//! on the device the app draws with, that both open as a texture; a fence says
//! when it is drawn, and the app's GPU waits for that. Where no buffer can be
//! shared (the processor draws, or the two are different cards), a frame is its
//! pixels, read back and uploaded. So it is too without `YORE_WEBGL_CARD=1`: the
//! shared buffer has not been seen on a real card yet.
//!
//! Nothing here runs before an app asks for WebGL (`yw_ready`), which is also
//! when ANGLE's libraries are loaded.

use std::fs::File;
use std::os::fd::{FromRawFd, OwnedFd};
use std::rc::Rc;
use std::sync::atomic::AtomicI32;

use smithay::backend::allocator::dmabuf::{AsDmabuf, Dmabuf};
use smithay::backend::allocator::gbm::{GbmAllocator, GbmBufferFlags, GbmDevice};
use smithay::backend::allocator::{Allocator, Buffer, Format, Fourcc, Modifier};

use super::*;
use crate::linux::gl;
use crate::linux::shared::{self, LINUX_DMA_BUF, Reading};
use crate::skia::bridge::main_boundary;

const EGL_PLATFORM_ANGLE_TYPE_OPENGLES_ANGLE: EglInt = 0x320E;
const EGL_PLATFORM_ANGLE_DEVICE_TYPE_ANGLE: EglInt = 0x3209;
const EGL_PLATFORM_ANGLE_DEVICE_TYPE_EGL_ANGLE: EglInt = 0x348E;
const EGL_PLATFORM_ANGLE_NATIVE_PLATFORM_TYPE_ANGLE: EglInt = 0x348F;
const EGL_PLATFORM_SURFACELESS_MESA: EglInt = 0x31DD;
const EGL_CONTEXT_VIRTUALIZATION_GROUP_ANGLE: EglInt = 0x3481;
const EGL_CONTEXT_OPENGL_BACKWARDS_COMPATIBLE_ANGLE: EglInt = 0x3483;
const EGL_FALSE: EglInt = 0;
const EGL_SYNC_NATIVE_FENCE_ANDROID: EglEnum = 0x3144;
const EGL_NO_NATIVE_FENCE_FD: EglInt = -1;

const GL_PACK_ROW_LENGTH: GlEnum = 0x0D02;
const GL_PACK_SKIP_ROWS: GlEnum = 0x0D03;
const GL_PACK_SKIP_PIXELS: GlEnum = 0x0D04;
const GL_PACK_ALIGNMENT: GlEnum = 0x0D05;
const GL_PIXEL_PACK_BUFFER: GlEnum = 0x88EB;
const GL_PIXEL_PACK_BUFFER_BINDING: GlEnum = 0x88ED;
const GL_RGBA: GlEnum = 0x1908;
const GL_UNSIGNED_BYTE: GlEnum = 0x1401;

/// The byte order of GL's own RGBA8, which a multisampled buffer resolves to.
const FORMAT: Fourcc = Fourcc::Abgr8888;

pub const LIBRARIES: [&str; 2] = ["libEGL.so", "libGLESv2.so"];
pub(super) const DISPLAY: &[EglInt] = &[
    EGL_PLATFORM_ANGLE_TYPE_ANGLE,
    EGL_PLATFORM_ANGLE_TYPE_OPENGLES_ANGLE,
    EGL_PLATFORM_ANGLE_DEVICE_TYPE_ANGLE,
    EGL_PLATFORM_ANGLE_DEVICE_TYPE_EGL_ANGLE,
    EGL_PLATFORM_ANGLE_NATIVE_PLATFORM_TYPE_ANGLE,
    EGL_PLATFORM_SURFACELESS_MESA,
    EGL_NONE,
];
pub const NO_DISPLAY: &str = "this computer's graphics driver does not do WebGL";
pub const NEEDED: &[&str] = &[
    "EGL_ANGLE_create_context_webgl_compatibility",
    "EGL_ANGLE_context_virtualization",
];

pub fn pooled<T>(f: impl FnOnce() -> T) -> T {
    f()
}

pub fn on_main_thread() -> bool {
    unsafe { libc::getpid() == libc::gettid() }
}

/// Each context has a native one of its own: ANGLE's would otherwise be one for
/// all, which two workers cannot both have current.
pub(super) fn context_attributes() -> Vec<EglInt> {
    static NEXT: AtomicI32 = AtomicI32::new(1);
    vec![
        EGL_CONTEXT_VIRTUALIZATION_GROUP_ANGLE,
        NEXT.fetch_add(1, Ordering::Relaxed),
        // WebGL 1 is ES 2.0, not the highest version that runs its programs.
        EGL_CONTEXT_OPENGL_BACKWARDS_COMPATIBLE_ANGLE,
        EGL_FALSE,
    ]
}

/// The device the app draws with, and the kinds of buffer it opens as a
/// texture. None where frames are copied.
struct Offer {
    device: String,
    modifiers: Vec<Modifier>,
}

static OFFER: OnceLock<Option<Offer>> = OnceLock::new();

fn offer() -> Result<Option<Offer>, String> {
    if std::env::var_os("YORE_WEBGL_CARD").is_none_or(|value| value != "1") {
        return Ok(None);
    }
    shared::beside_skia(|| {
        if gl::is_software() {
            return Ok(None);
        }
        let Ok(calls) = shared::calls() else {
            return Ok(None);
        };
        let (Some(device), Some(formats)) = (calls.device_file(), calls.formats()) else {
            return Ok(None);
        };
        let modifiers: Vec<Modifier> = formats
            .into_iter()
            .filter(|format| format.code == FORMAT)
            .map(|format| format.modifier)
            .collect();
        Ok((!modifiers.is_empty()).then_some(Offer { device, modifiers }))
    })
}

/// Whether the processor draws in place of a GPU; -1 when that cannot be told.
#[unsafe(no_mangle)]
pub extern "C" fn yw_in_software() -> c_int {
    main_boundary(-1, || {
        shared::beside_skia(|| Ok(c_int::from(gl::is_software())))
    })
}

/// Loads ANGLE from `directory` and opens its display, unless that is done.
/// Called on the app's own thread before its first WebGL surface: what is
/// missing is said there, not in a worker that has started already.
///
/// # Safety
/// `directory` ends in a zero byte.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yw_ready(directory: *const c_char) -> c_int {
    boundary(0, || {
        require(!directory.is_null(), "Missing ANGLE directory")?;
        let directory = unsafe { CStr::from_ptr(directory) }
            .to_str()
            .map_err(|_| "Invalid ANGLE directory UTF-8")?
            .to_string();
        if REGISTRY
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .library
            .is_some()
        {
            return Ok(1);
        }
        if OFFER.get().is_none() {
            let _ = OFFER.set(offer()?);
        }
        // Opening it makes a native context current, and this thread has Skia's.
        let library = std::thread::spawn(move || {
            let library = Library::open(&directory)?;
            unsafe { (library.egl_release_thread)() };
            Ok::<_, String>(library)
        })
        .join()
        .map_err(|_| "ANGLE did not start")??;
        trace_log!(
            "ANGLE is open; frames are {}",
            match OFFER.get() {
                Some(Some(offer)) => format!("shared on {}", offer.device),
                _ => "copied".to_string(),
            }
        );
        let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        registry.library.get_or_insert_with(|| Arc::new(library));
        Ok(1)
    })
}

type FnEglCreateSyncKhr = unsafe extern "C" fn(EglDisplay, EglEnum, *const EglInt) -> *mut c_void;
type FnEglDestroySyncKhr = unsafe extern "C" fn(EglDisplay, *mut c_void) -> EglBoolean;
type FnEglDupNativeFence = unsafe extern "C" fn(EglDisplay, *mut c_void) -> EglInt;
type FnEglQueryDmaBufModifiers = unsafe extern "C" fn(
    EglDisplay,
    EglInt,
    EglInt,
    *mut u64,
    *mut EglBoolean,
    *mut EglInt,
) -> EglBoolean;
type FnGlReadPixels =
    unsafe extern "C" fn(GlInt, GlInt, GlSizei, GlSizei, GlEnum, GlEnum, *mut c_void);
type FnGlPixelStorei = unsafe extern "C" fn(GlEnum, GlInt);

struct Fences {
    create: FnEglCreateSyncKhr,
    destroy: FnEglDestroySyncKhr,
    dup: FnEglDupNativeFence,
}

/// What ANGLE's driver does of what a frame takes.
pub struct Device {
    read_pixels: FnGlReadPixels,
    pixel_store: FnGlPixelStorei,
    bind_buffer: FnGlBind,
    fences: Option<Fences>,
    /// The kinds of buffer both open; empty where frames are copied.
    modifiers: Vec<Modifier>,
}

impl Device {
    pub(super) fn open(angle: &Entries, extensions: &str) -> Result<Self, String> {
        let has = |name: &str| extensions.split(' ').any(|each| each == name);
        let call = |name: &CStr| {
            let pointer = unsafe { (angle.proc)(name.as_ptr()) };
            (!pointer.is_null()).then_some(pointer)
        };
        let needed = |name: &CStr| {
            call(name).ok_or_else(|| format!("ANGLE lacks {}", name.to_string_lossy()))
        };
        let fences = if has("EGL_ANDROID_native_fence_sync") {
            match (
                call(c"eglCreateSyncKHR"),
                call(c"eglDestroySyncKHR"),
                call(c"eglDupNativeFenceFDANDROID"),
            ) {
                (Some(create), Some(destroy), Some(dup)) => unsafe {
                    Some(Fences {
                        create: std::mem::transmute::<*mut c_void, FnEglCreateSyncKhr>(create),
                        destroy: std::mem::transmute::<*mut c_void, FnEglDestroySyncKhr>(destroy),
                        dup: std::mem::transmute::<*mut c_void, FnEglDupNativeFence>(dup),
                    })
                },
                _ => None,
            }
        } else {
            None
        };
        let modifiers = match OFFER.get() {
            Some(Some(offer)) if has("EGL_EXT_image_dma_buf_import") => {
                let known = call(c"eglQueryDmaBufModifiersEXT")
                    .filter(|_| has("EGL_EXT_image_dma_buf_import_modifiers"))
                    .map(|query| unsafe {
                        std::mem::transmute::<*mut c_void, FnEglQueryDmaBufModifiers>(query)
                    })
                    .map(|query| unsafe { modifiers_of(angle.display, query) })
                    .unwrap_or_default();
                offer
                    .modifiers
                    .iter()
                    .copied()
                    .filter(|each| *each == Modifier::Invalid || known.contains(each))
                    .collect()
            }
            _ => Vec::new(),
        };
        unsafe {
            Ok(Self {
                read_pixels: std::mem::transmute::<*mut c_void, FnGlReadPixels>(needed(
                    c"glReadPixels",
                )?),
                pixel_store: std::mem::transmute::<*mut c_void, FnGlPixelStorei>(needed(
                    c"glPixelStorei",
                )?),
                bind_buffer: std::mem::transmute::<*mut c_void, FnGlBind>(needed(c"glBindBuffer")?),
                fences,
                modifiers,
            })
        }
    }
}

/// The modifiers of `FORMAT` that can be drawn in.
unsafe fn modifiers_of(display: EglDisplay, query: FnEglQueryDmaBufModifiers) -> Vec<Modifier> {
    let mut count = 0;
    let code = FORMAT as u32 as EglInt;
    let none = std::ptr::null_mut();
    unsafe { query(display, code, 0, none, std::ptr::null_mut(), &mut count) };
    let mut values = vec![0u64; count.max(0) as usize];
    let mut external = vec![0; values.len()];
    unsafe {
        query(
            display,
            code,
            count,
            values.as_mut_ptr(),
            external.as_mut_ptr(),
            &mut count,
        )
    };
    values
        .into_iter()
        .zip(external)
        .filter(|(_, external)| *external == 0)
        .map(|(value, _)| Modifier::from(value))
        .collect()
}

/// A buffer both sides open, and what it is in ANGLE.
struct Slot {
    buffer: Arc<Dmabuf>,
    texture: GlUint,
    framebuffer: GlUint,
}

/// A context's buffers. One is drawn in again once the app has let go of it.
pub struct Presenter {
    allocator: Option<GbmAllocator<File>>,
    slots: Vec<Slot>,
}

// It is its context's, which stays on one thread.
unsafe impl Send for Presenter {}

impl Presenter {
    pub(super) fn new(api: &Library) -> Result<Self, String> {
        let allocator = match OFFER.get() {
            Some(Some(offer)) if !api.device.modifiers.is_empty() => File::options()
                .read(true)
                .write(true)
                .open(&offer.device)
                .and_then(GbmDevice::new)
                .map(|device| GbmAllocator::new(device, GbmBufferFlags::RENDERING))
                .map_err(|error| trace_log!("no buffers from {}: {error}", offer.device))
                .ok(),
            _ => None,
        };
        Ok(Self {
            allocator,
            slots: Vec::new(),
        })
    }

    /// Lets go of its GL names. The context must be current.
    pub(super) fn forget(&mut self, api: &Library) {
        for slot in self.slots.drain(..) {
            unsafe {
                (api.gl_delete_framebuffers)(1, &slot.framebuffer);
                (api.gl_delete_textures)(1, &slot.texture);
            }
        }
    }
}

/// A frame for the app to show.
pub enum Picture {
    /// In the card's memory, drawn once the fence says so. The buffer is not
    /// drawn in again while this is kept.
    Shared {
        buffer: Arc<Dmabuf>,
        fence: Option<OwnedFd>,
    },
    /// RGBA, the lowest row first.
    Pixels {
        width: i32,
        height: i32,
        bytes: Vec<u8>,
    },
}

impl Context {
    /// The drawing buffer as a picture; the caller puts the GL state back.
    pub(super) fn present(&self, inner: &mut ContextInner) -> Result<Picture, String> {
        if inner.presenter.allocator.is_some() {
            match self.share(inner) {
                Ok(picture) => return Ok(picture),
                Err(error) => {
                    trace_log!("frames are copied from here: {error}");
                    inner.presenter.forget(&self.api);
                    inner.presenter.allocator = None;
                    // What failed is not the app's to find.
                    unsafe { while (self.api.gl_get_error)() != GL_NO_ERROR {} }
                }
            }
        }
        Ok(self.copy(inner))
    }

    fn share(&self, inner: &mut ContextInner) -> Result<Picture, String> {
        let size = (inner.width, inner.height);
        let fits = |slot: &Slot| {
            let has = slot.buffer.size();
            (has.w, has.h) == size
        };
        if inner
            .presenter
            .slots
            .first()
            .is_some_and(|slot| !fits(slot))
        {
            inner.presenter.forget(&self.api);
        }
        let free = |slot: &Slot| Arc::strong_count(&slot.buffer) == 1;
        let at = match inner.presenter.slots.iter().position(free) {
            Some(at) => at,
            None => {
                let slot = self.make_slot(&mut inner.presenter, size)?;
                inner.presenter.slots.push(slot);
                inner.presenter.slots.len() - 1
            }
        };
        self.resolve_into(inner, inner.presenter.slots[at].framebuffer);
        let fence = self.fence();
        Ok(Picture::Shared {
            buffer: inner.presenter.slots[at].buffer.clone(),
            fence,
        })
    }

    fn make_slot(&self, presenter: &mut Presenter, (w, h): (i32, i32)) -> Result<Slot, String> {
        let allocator = presenter.allocator.as_mut().ok_or("no device")?;
        let buffer = allocator
            .create_buffer(w as u32, h as u32, FORMAT, &self.api.device.modifiers)
            .map_err(|error| format!("no buffer: {error}"))?
            .export()
            .map_err(|error| format!("a buffer that cannot be shared: {error}"))?;
        let attributes = shared::image_attributes(
            w,
            h,
            Format {
                code: FORMAT,
                modifier: buffer.format().modifier,
            },
            &shared::planes(&buffer),
        );
        let image = unsafe {
            (self.api.create_image)(
                self.api.display,
                EGL_NO_CONTEXT,
                LINUX_DMA_BUF,
                std::ptr::null_mut(),
                attributes.as_ptr(),
            )
        };
        require(image != EGL_NO_IMAGE_KHR, "ANGLE does not open the buffer")?;
        let mut slot = Slot {
            buffer: Arc::new(buffer),
            texture: 0,
            framebuffer: 0,
        };
        let complete = unsafe {
            (self.api.gl_gen_textures)(1, &mut slot.texture);
            (self.api.gl_bind_texture)(GL_TEXTURE_2D, slot.texture);
            (self.api.image_target)(GL_TEXTURE_2D, image);
            (self.api.gl_gen_framebuffers)(1, &mut slot.framebuffer);
            (self.api.gl_bind_framebuffer)(GL_FRAMEBUFFER, slot.framebuffer);
            (self.api.gl_framebuffer_texture_2d)(
                GL_FRAMEBUFFER,
                GL_COLOR_ATTACHMENT0,
                GL_TEXTURE_2D,
                slot.texture,
                0,
            );
            // The texture keeps what it needs of the image.
            (self.api.destroy_image)(self.api.display, image);
            (self.api.gl_check_framebuffer_status)(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE
        };
        if !complete {
            unsafe {
                (self.api.gl_delete_framebuffers)(1, &slot.framebuffer);
                (self.api.gl_delete_textures)(1, &slot.texture);
            }
            return Err("ANGLE does not draw in the buffer".into());
        }
        Ok(slot)
    }

    /// Sends what is drawn to the card, and says when it is done. Without a
    /// fence, the kernel's own order of a buffer's users holds.
    fn fence(&self) -> Option<OwnedFd> {
        let Some(fences) = &self.api.device.fences else {
            unsafe { (self.api.gl_flush)() };
            return None;
        };
        let attributes = [EGL_NONE];
        unsafe {
            let sync = (fences.create)(
                self.api.display,
                EGL_SYNC_NATIVE_FENCE_ANDROID,
                attributes.as_ptr(),
            );
            // The fence has its number once what is before it is sent.
            (self.api.gl_flush)();
            if sync.is_null() {
                return None;
            }
            let number = (fences.dup)(self.api.display, sync);
            (fences.destroy)(self.api.display, sync);
            (number != EGL_NO_NATIVE_FENCE_FD).then(|| OwnedFd::from_raw_fd(number))
        }
    }

    fn copy(&self, inner: &ContextInner) -> Picture {
        let api = &self.api;
        let (width, height) = (inner.width, inner.height);
        let mut bytes = vec![0u8; width as usize * height as usize * 4];
        if (self.flags & FLAG_ANTIALIAS) != 0 {
            self.bind_read_buffer(inner);
        } else {
            unsafe { (api.gl_bind_framebuffer)(GL_READ_FRAMEBUFFER_ANGLE, inner.draw) };
        }
        // Where the app has its own reads go to.
        let es3 = (self.flags & FLAG_ES3) != 0;
        let mut pack_buffer = 0;
        let mut kept = [
            (GL_PACK_ALIGNMENT, 4, 0),
            (GL_PACK_ROW_LENGTH, 0, 0),
            (GL_PACK_SKIP_ROWS, 0, 0),
            (GL_PACK_SKIP_PIXELS, 0, 0),
        ];
        let names = if es3 { kept.len() } else { 1 };
        unsafe {
            for (name, plain, was) in &mut kept[..names] {
                (api.gl_get_integerv)(*name, was);
                (api.device.pixel_store)(*name, *plain);
            }
            if es3 {
                (api.gl_get_integerv)(GL_PIXEL_PACK_BUFFER_BINDING, &mut pack_buffer);
                (api.device.bind_buffer)(GL_PIXEL_PACK_BUFFER, 0);
            }
            (api.device.read_pixels)(
                0,
                0,
                width,
                height,
                GL_RGBA,
                GL_UNSIGNED_BYTE,
                bytes.as_mut_ptr().cast(),
            );
            for (name, _, was) in &kept[..names] {
                (api.device.pixel_store)(*name, *was);
            }
            if es3 {
                (api.device.bind_buffer)(GL_PIXEL_PACK_BUFFER, pack_buffer as GlUint);
            }
        }
        Picture::Pixels {
            width,
            height,
            bytes,
        }
    }
}

/// A shared frame while Skia has it.
struct Shown {
    picture: gl::Picture,
    _buffer: Arc<Dmabuf>,
}

thread_local! {
    /// The textures copied frames go to, by surface.
    static COPIES: RefCell<HashMap<u32, Rc<gl::Picture>>> = RefCell::new(HashMap::new());
}

pub fn closed(surface: u32) {
    COPIES.with_borrow_mut(|copies| copies.remove(&surface));
}

/// The surface's newest frame as an image of the app's Skia context
/// (`adoptImage`); 0, with no error, when nothing new was committed.
#[unsafe(no_mangle)]
pub extern "C" fn yw_surface_picture(surface: u32) -> u32 {
    main_boundary(0, || {
        let Some(mut frame) = take_frame(surface)? else {
            return Ok(0);
        };
        // GL's first row is the lowest.
        let reading = Reading {
            opaque: frame.opaque,
            bottom_up: true,
        };
        match &mut frame.picture {
            Picture::Shared { buffer, fence } => {
                let buffer = buffer.clone();
                let fence = fence.take();
                let picture = shared::beside_skia(|| {
                    let calls = shared::calls()?;
                    if let Some(fence) = fence {
                        calls.wait(fence)?;
                    }
                    let size = buffer.size();
                    calls.import(size.w, size.h, buffer.format(), &shared::planes(&buffer))
                })?;
                let shown = Rc::new(Shown {
                    picture,
                    _buffer: buffer,
                });
                shared::app_image(&shown.clone().picture, shown, reading)
            }
            Picture::Pixels {
                width,
                height,
                bytes,
            } => {
                let (width, height) = (*width, *height);
                let picture = shared::beside_skia(|| {
                    let kept = COPIES
                        .with_borrow(|copies| copies.get(&surface).cloned())
                        .filter(|kept| (kept.width, kept.height) == (width, height));
                    let picture = match kept {
                        Some(kept) => kept,
                        None => Rc::new(gl::Picture::new(width, height, gl::RGBA8)?),
                    };
                    let whole = [(0, 0, width, height)];
                    unsafe { picture.upload(bytes.as_ptr().cast(), width * 4, &whole)? };
                    COPIES.with_borrow_mut(|copies| copies.insert(surface, picture.clone()));
                    Ok(picture)
                })?;
                shared::app_image(&picture.clone(), picture, reading)
            }
        }
    })
}
