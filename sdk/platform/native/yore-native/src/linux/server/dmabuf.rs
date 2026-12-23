//! Pictures clients draw with the GPU: a buffer of theirs is a texture of
//! ours, with nothing copied.

use std::collections::HashMap;
use std::ffi::{c_int, c_void};
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::rc::Rc;

use smithay::backend::allocator::dmabuf::{Dmabuf, WeakDmabuf};
use smithay::backend::allocator::{Buffer, Format, Fourcc, Modifier};
use smithay::reexports::wayland_server::DisplayHandle;
use smithay::wayland::dmabuf::{
    DmabufFeedbackBuilder, DmabufGlobal, DmabufHandler, DmabufState, ImportNotifier,
};

use crate::linux::display::proc_address;
use crate::linux::gl::Picture;

use super::State;

const DEVICE: c_int = 0x322C;
const DRM_RENDER_NODE_FILE: c_int = 0x3377;
const DRM_DEVICE_FILE: c_int = 0x3233;
const LINUX_DMA_BUF: u32 = 0x3270;
const WIDTH: c_int = 0x3057;
const HEIGHT: c_int = 0x3056;
const FOURCC: c_int = 0x3271;
const NONE: c_int = 0x3038;
/// Each plane's descriptor, offset, pitch, and modifier's halves.
const PLANES: [[c_int; 5]; 4] = [
    [0x3272, 0x3273, 0x3274, 0x3443, 0x3444],
    [0x3275, 0x3276, 0x3277, 0x3445, 0x3446],
    [0x3278, 0x3279, 0x327A, 0x3447, 0x3448],
    [0x3440, 0x3441, 0x3442, 0x3449, 0x344A],
];

/// What a client may draw in: the formats the desktop draws from.
const FORMATS: [Fourcc; 8] = [
    Fourcc::Argb8888,
    Fourcc::Xrgb8888,
    Fourcc::Abgr8888,
    Fourcc::Xbgr8888,
    Fourcc::Argb2101010,
    Fourcc::Xrgb2101010,
    Fourcc::Abgr2101010,
    Fourcc::Xbgr2101010,
];

macro_rules! entry {
    ($name:literal, fn($($arg:ty),*) $(-> $ret:ty)?) => {{
        let pointer = proc_address($name);
        (!pointer.is_null()).then(|| unsafe {
            std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(pointer)
        })
    }};
}

struct Calls {
    display: *mut c_void,
    create: unsafe extern "C" fn(
        *mut c_void,
        *mut c_void,
        u32,
        *mut c_void,
        *const c_int,
    ) -> *mut c_void,
    destroy: unsafe extern "C" fn(*mut c_void, *mut c_void) -> u32,
    bind: unsafe extern "C" fn(u32, *mut c_void),
}

impl Calls {
    fn load() -> Option<Self> {
        let current = entry!(c"eglGetCurrentDisplay", fn() -> *mut c_void)?;
        let display = unsafe { current() };
        if display.is_null() {
            return None;
        }
        Some(Self {
            display,
            create: entry!(
                c"eglCreateImageKHR",
                fn(*mut c_void, *mut c_void, u32, *mut c_void, *const c_int) -> *mut c_void
            )?,
            destroy: entry!(c"eglDestroyImageKHR", fn(*mut c_void, *mut c_void) -> u32)?,
            bind: entry!(c"glEGLImageTargetTexture2DOES", fn(u32, *mut c_void))?,
        })
    }

    /// The device that draws, as programs name it.
    fn device(&self) -> Option<libc::dev_t> {
        let attribute = entry!(
            c"eglQueryDisplayAttribEXT",
            fn(*mut c_void, c_int, *mut isize) -> u32
        )?;
        let string = entry!(
            c"eglQueryDeviceStringEXT",
            fn(*mut c_void, c_int) -> *const std::ffi::c_char
        )?;
        let mut device = 0isize;
        if unsafe { attribute(self.display, DEVICE, &mut device) } == 0 || device == 0 {
            return None;
        }
        [DRM_RENDER_NODE_FILE, DRM_DEVICE_FILE]
            .into_iter()
            .find_map(|name| {
                let path = unsafe { string(device as *mut c_void, name) };
                if path.is_null() {
                    return None;
                }
                let path = unsafe { std::ffi::CStr::from_ptr(path) }.to_str().ok()?;
                std::fs::metadata(path).ok().map(|node| node.rdev())
            })
    }

    /// Each format and modifier an ordinary texture can be made of.
    fn formats(&self) -> Option<Vec<Format>> {
        let formats = entry!(
            c"eglQueryDmaBufFormatsEXT",
            fn(*mut c_void, c_int, *mut c_int, *mut c_int) -> u32
        )?;
        let modifiers = entry!(
            c"eglQueryDmaBufModifiersEXT",
            fn(*mut c_void, c_int, c_int, *mut u64, *mut u32, *mut c_int) -> u32
        )?;
        let mut count = 0;
        unsafe { formats(self.display, 0, std::ptr::null_mut(), &mut count) };
        let mut codes = vec![0; count.max(0) as usize];
        unsafe { formats(self.display, count, codes.as_mut_ptr(), &mut count) };
        let mut found = Vec::new();
        for code in FORMATS {
            let number = code as u32 as c_int;
            if !codes.contains(&number) {
                continue;
            }
            // How a program that names no modifier shares a buffer.
            found.push(Format {
                code,
                modifier: Modifier::Invalid,
            });
            let mut count = 0;
            let none = std::ptr::null_mut();
            unsafe {
                modifiers(
                    self.display,
                    number,
                    0,
                    none,
                    std::ptr::null_mut(),
                    &mut count,
                )
            };
            let mut values = vec![0u64; count.max(0) as usize];
            let mut external = vec![0u32; values.len()];
            unsafe {
                modifiers(
                    self.display,
                    number,
                    count,
                    values.as_mut_ptr(),
                    external.as_mut_ptr(),
                    &mut count,
                );
            }
            found.extend(
                values
                    .into_iter()
                    .zip(external)
                    .filter(|(_, external)| *external == 0)
                    .map(|(modifier, _)| Format {
                        code,
                        modifier: modifier.into(),
                    }),
            );
        }
        (!found.is_empty()).then_some(found)
    }

    fn import(&self, buffer: &Dmabuf) -> Result<Picture, String> {
        if buffer.y_inverted() {
            return Err("a buffer drawn upside down".into());
        }
        let Format { code, modifier } = buffer.format();
        let size = buffer.size();
        let mut attributes = vec![WIDTH, size.w, HEIGHT, size.h, FOURCC, code as u32 as c_int];
        let planes = buffer
            .handles()
            .zip(buffer.offsets())
            .zip(buffer.strides())
            .zip(PLANES);
        for (((handle, offset), pitch), [fd, at, stride, low, high]) in planes {
            attributes.extend([
                fd,
                handle.as_raw_fd(),
                at,
                offset as c_int,
                stride,
                pitch as c_int,
            ]);
            if modifier != Modifier::Invalid {
                let modifier = u64::from(modifier);
                attributes.extend([
                    low,
                    modifier as u32 as c_int,
                    high,
                    (modifier >> 32) as c_int,
                ]);
            }
        }
        attributes.push(NONE);
        let none = std::ptr::null_mut();
        let image =
            unsafe { (self.create)(self.display, none, LINUX_DMA_BUF, none, attributes.as_ptr()) };
        if image.is_null() {
            return Err(format!("the GPU takes no {code} buffer like this"));
        }
        // The texture keeps what it needs of the image.
        let picture = Picture::shared(size.w, size.h, |target| unsafe {
            (self.bind)(target, image)
        });
        unsafe { (self.destroy)(self.display, image) };
        picture
    }
}

/// Clients' GPU buffers, and the textures they are while they live.
pub struct GpuBuffers {
    pub state: DmabufState,
    #[allow(dead_code)]
    global: DmabufGlobal,
    calls: Calls,
    pictures: HashMap<WeakDmabuf, Rc<Picture>>,
}

impl GpuBuffers {
    /// An error where the desktop's own drawing takes none: clients then draw
    /// in shared memory.
    pub fn start(display: &DisplayHandle) -> Result<Self, &'static str> {
        let calls = Calls::load().ok_or("EGL shares no images")?;
        let formats = calls
            .formats()
            .ok_or("EGL takes no buffers of other programs")?;
        // A software renderer has no device of its own: the card's then.
        let device = calls
            .device()
            .or_else(crate::linux::display::device)
            .ok_or("no device to name")?;
        let feedback = DmabufFeedbackBuilder::new(device, formats)
            .build()
            .map_err(|_| "no memory for the table of formats")?;
        let mut state = DmabufState::new();
        let global = state.create_global_with_default_feedback::<State>(display, &feedback);
        Ok(Self {
            state,
            global,
            calls,
            pictures: HashMap::new(),
        })
    }

    pub fn picture(&mut self, buffer: &Dmabuf) -> Result<Rc<Picture>, String> {
        let key = buffer.weak();
        if let Some(picture) = self.pictures.get(&key) {
            return Ok(picture.clone());
        }
        let picture = Rc::new(self.calls.import(buffer)?);
        self.pictures.insert(key, picture.clone());
        Ok(picture)
    }
}

impl State {
    /// Lets go of the textures of buffers whose programs let go of them, or are
    /// gone: a game's are hundreds of megabytes.
    pub(super) fn look_after_gpu_buffers(&mut self) {
        let Some(buffers) = &mut self.gpu_buffers else {
            return;
        };
        let before = buffers.pictures.len();
        buffers.pictures.retain(|buffer, _| !buffer.is_gone());
        if buffers.pictures.len() != before {
            self.drew_beside_skia();
        }
    }
}

impl DmabufHandler for State {
    fn dmabuf_state(&mut self) -> &mut DmabufState {
        &mut self
            .gpu_buffers
            .as_mut()
            .expect("the protocol is offered only with this")
            .state
    }

    fn dmabuf_imported(&mut self, _: &DmabufGlobal, buffer: Dmabuf, notifier: ImportNotifier) {
        let taken =
            self.gpu_buffers
                .as_mut()
                .is_some_and(|buffers| match buffers.picture(&buffer) {
                    Ok(_) => true,
                    Err(error) => {
                        eprintln!("[wayland] a client's GPU buffer was not taken: {error}");
                        false
                    }
                });
        self.drew_beside_skia();
        if taken {
            let _ = notifier.successful::<State>();
        } else {
            notifier.failed();
        }
    }
}

smithay::delegate_dmabuf!(State);
