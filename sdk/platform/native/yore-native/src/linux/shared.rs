//! Pictures drawn elsewhere, by another program's GPU work or into memory, as
//! images of this one's Skia: a GPU buffer is a texture of ours with nothing
//! copied, and one in memory is copied where it changed.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{c_int, c_void};
use std::os::fd::{AsRawFd, RawFd};
#[cfg(feature = "webgl")]
use std::os::fd::{IntoRawFd, OwnedFd};
use std::rc::Rc;

use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::{Format, Fourcc, Modifier};

use crate::skia::bridge::*;

use super::display::proc_address;
use super::gl::{BGRA8, Picture, TEXTURE_2D};
use super::host;

const DEVICE: c_int = 0x322C;
const DRM_RENDER_NODE_FILE: c_int = 0x3377;
const DRM_DEVICE_FILE: c_int = 0x3233;
pub const LINUX_DMA_BUF: u32 = 0x3270;
const WIDTH: c_int = 0x3057;
const HEIGHT: c_int = 0x3056;
const FOURCC: c_int = 0x3271;
const NONE: c_int = 0x3038;
#[cfg(feature = "webgl")]
const SYNC_NATIVE_FENCE: u32 = 0x3144;
#[cfg(feature = "webgl")]
const SYNC_NATIVE_FENCE_FD: c_int = 0x3145;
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

/// One part of a picture: where its bytes are, and how long its rows.
pub struct Plane {
    pub descriptor: RawFd,
    pub offset: u32,
    pub pitch: u32,
}

/// The parts of `buffer`, whose descriptors stay its own.
pub fn planes(buffer: &Dmabuf) -> Vec<Plane> {
    buffer
        .handles()
        .zip(buffer.offsets())
        .zip(buffer.strides())
        .map(|((handle, offset), pitch)| Plane {
            descriptor: handle.as_raw_fd(),
            offset,
            pitch,
        })
        .collect()
}

/// What an EGL image of the picture `planes` hold is made with.
pub fn image_attributes(
    width: c_int,
    height: c_int,
    Format { code, modifier }: Format,
    planes: &[Plane],
) -> Vec<c_int> {
    let mut attributes = vec![WIDTH, width, HEIGHT, height, FOURCC, code as u32 as c_int];
    for (plane, [fd, at, stride, low, high]) in planes.iter().zip(PLANES) {
        attributes.extend([
            fd,
            plane.descriptor,
            at,
            plane.offset as c_int,
            stride,
            plane.pitch as c_int,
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
    attributes
}

/// EGL's calls for pictures of other programs.
pub struct Calls {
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
    /// None where EGL shares no pictures. A context must be current.
    pub fn load() -> Option<Self> {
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

    /// The file of the device that draws, as programs open it.
    pub fn device_file(&self) -> Option<String> {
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
                Some(path.to_string())
            })
    }

    /// Each format and modifier an ordinary texture can be made of.
    pub fn formats(&self) -> Option<Vec<Format>> {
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

    /// The picture `planes` hold, as a texture.
    pub fn import(
        &self,
        width: c_int,
        height: c_int,
        format: Format,
        planes: &[Plane],
    ) -> Result<Picture, String> {
        let attributes = image_attributes(width, height, format, planes);
        let none = std::ptr::null_mut();
        let image =
            unsafe { (self.create)(self.display, none, LINUX_DMA_BUF, none, attributes.as_ptr()) };
        if image.is_null() {
            return Err(format!("the GPU takes no {} buffer like this", format.code));
        }
        // The texture keeps what it needs of the image.
        let picture = Picture::shared(width, height, |target| unsafe {
            (self.bind)(target, image)
        });
        unsafe { (self.destroy)(self.display, image) };
        picture
    }

    /// Has the GPU wait for `fence` before what is drawn next.
    #[cfg(feature = "webgl")]
    pub fn wait(&self, fence: OwnedFd) -> Result<(), String> {
        let calls = (
            entry!(
                c"eglCreateSyncKHR",
                fn(*mut c_void, u32, *const c_int) -> *mut c_void
            ),
            entry!(
                c"eglWaitSyncKHR",
                fn(*mut c_void, *mut c_void, c_int) -> c_int
            ),
            entry!(c"eglDestroySyncKHR", fn(*mut c_void, *mut c_void) -> u32),
        );
        let (Some(create), Some(wait), Some(destroy)) = calls else {
            return Err("EGL waits for no fence".into());
        };
        let attributes = [SYNC_NATIVE_FENCE_FD, fence.as_raw_fd(), NONE];
        unsafe {
            let sync = create(self.display, SYNC_NATIVE_FENCE, attributes.as_ptr());
            if sync.is_null() {
                return Err("EGL takes no fence".into());
            }
            // It is EGL's now.
            let _ = fence.into_raw_fd();
            wait(self.display, sync, 0);
            destroy(self.display, sync);
        }
        Ok(())
    }
}

unsafe extern "C" fn release<T>(kept: *mut c_void) {
    if !kept.is_null() {
        unsafe { drop(Rc::from_raw(kept.cast::<T>())) };
    }
}

/// How Skia reads a picture.
#[derive(Clone, Copy)]
pub struct Reading {
    /// Its alpha is not looked at.
    pub opaque: bool,
    /// Its first row is the lowest.
    pub bottom_up: bool,
}

/// One a page or a program drew: its first row is the highest.
fn top_down(opaque: c_int) -> Reading {
    Reading {
        opaque: opaque != 0,
        bottom_up: false,
    }
}

/// `picture` as an image of `host`'s Skia context, which keeps `kept`.
fn borrow<T>(host: u32, picture: &Picture, kept: Rc<T>, reading: Reading) -> Result<u32, String> {
    let image = unsafe {
        yore_skia_borrow_gl_texture(
            host,
            picture.texture,
            TEXTURE_2D,
            picture.format,
            picture.width,
            picture.height,
            c_int::from(reading.opaque),
            c_int::from(reading.bottom_up),
            Some(release::<T>),
            Rc::into_raw(kept) as *mut c_void,
        )
    };
    if image == 0 {
        Err(last_error_already_set())
    } else {
        Ok(image)
    }
}

/// `picture` as an image of `host`'s Skia context, which keeps it.
pub fn image_of(host: u32, picture: Rc<Picture>, opaque: c_int) -> Result<u32, String> {
    borrow(host, &picture.clone(), picture, top_down(opaque))
}

/// `picture` as an image of the app's own, which no window has to outlive, and
/// which keeps `kept`: what the picture is in.
pub fn app_image<T>(picture: &Picture, kept: Rc<T>, reading: Reading) -> Result<u32, String> {
    let context = host::skia_context()?;
    let owner = unsafe { yore_skia_host_put(std::ptr::null_mut(), None, context, 1, None) };
    if owner == 0 {
        return Err(last_error_already_set());
    }
    let image = borrow(owner, picture, kept, reading);
    // The image keeps it from here.
    unsafe { yore_skia_handle_erase(owner) };
    image
}

/// Runs `draw` with the app's GL context current, and tells Skia of it.
pub fn beside_skia<T>(draw: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let context = host::skia_context()?;
    let result = draw();
    unsafe { yore_skia_gl_reset_state(context) };
    result
}

thread_local! {
    static CALLS: RefCell<Option<Rc<Calls>>> = const { RefCell::new(None) };
    /// Pictures in memory, by the number their reader gave them.
    static COPIES: RefCell<HashMap<u32, Rc<Picture>>> = RefCell::new(HashMap::new());
}

pub fn calls() -> Result<Rc<Calls>, String> {
    CALLS.with_borrow_mut(|calls| {
        if calls.is_none() {
            *calls = Calls::load().map(Rc::new);
        }
        calls.clone().ok_or_else(|| "EGL shares no pictures".into())
    })
}

/// What another program may draw in for this app to show without a copy:
/// `formats` gets the fourcc and the modifier's halves of each, and `device`
/// the path of the device that draws, ending in a zero byte. How many there
/// are, at most `capacity`; 0 where pictures are to come in memory.
///
/// # Safety
/// `formats` has room for `capacity` times three numbers, `device` for `room`
/// bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_shared_formats(
    formats: *mut u32,
    capacity: c_int,
    device: *mut u8,
    room: c_int,
) -> c_int {
    main_boundary(-1, || {
        beside_skia(|| {
            let Ok(calls) = calls() else { return Ok(0) };
            let (Some(found), Some(path)) = (calls.formats(), calls.device_file()) else {
                return Ok(0);
            };
            if path.len() >= room.max(0) as usize {
                return Err("the device's path is too long".into());
            }
            let count = found.len().min(capacity.max(0) as usize);
            for (at, format) in found.iter().take(count).enumerate() {
                let modifier = u64::from(format.modifier);
                let values = [format.code as u32, modifier as u32, (modifier >> 32) as u32];
                unsafe {
                    std::ptr::copy_nonoverlapping(values.as_ptr(), formats.add(at * 3), 3);
                }
            }
            unsafe {
                std::ptr::copy_nonoverlapping(path.as_ptr(), device, path.len());
                device.add(path.len()).write(0);
            }
            Ok(count as c_int)
        })
    })
}

/// A picture on the GPU as an image. `planes` has a descriptor, an offset and
/// a row's bytes for each of `count` parts; the descriptors stay the caller's.
///
/// # Safety
/// `planes` has `count` times three numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_shared_image(
    width: c_int,
    height: c_int,
    fourcc: u32,
    modifier_low: u32,
    modifier_high: u32,
    planes: *const i32,
    count: c_int,
    opaque: c_int,
) -> u32 {
    main_boundary(0, || {
        require((1..=4).contains(&count), "a picture has one to four parts")?;
        let code = Fourcc::try_from(fourcc).map_err(|_| "no such picture format")?;
        let modifier = Modifier::from(u64::from(modifier_low) | u64::from(modifier_high) << 32);
        let planes: Vec<Plane> = unsafe { std::slice::from_raw_parts(planes, count as usize * 3) }
            .chunks_exact(3)
            .map(|part| Plane {
                descriptor: part[0],
                offset: part[1] as u32,
                pitch: part[2] as u32,
            })
            .collect();
        let format = Format { code, modifier };
        let picture = beside_skia(|| calls()?.import(width, height, format, &planes))?;
        let picture = Rc::new(picture);
        app_image(&picture.clone(), picture, top_down(opaque))
    })
}

/// A picture in memory (BGRA, `stride` bytes a row) as an image: `slot` is one
/// picture that changes, copied only where it did (`changed`: x, y, width and
/// height) unless its size did too.
///
/// # Safety
/// `pixels` covers `stride` bytes for each of `height` rows, and `changed` has
/// four numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_shared_pixels(
    slot: u32,
    width: c_int,
    height: c_int,
    stride: c_int,
    pixels: *const c_void,
    changed: *const i32,
    opaque: c_int,
) -> u32 {
    main_boundary(0, || {
        require(
            width > 0 && height > 0 && stride >= width * 4 && !pixels.is_null(),
            "no picture in memory",
        )?;
        let picture = beside_skia(|| {
            let kept = COPIES
                .with_borrow(|copies| copies.get(&slot).cloned())
                .filter(|kept| (kept.width, kept.height) == (width, height));
            let (picture, part) = match kept {
                Some(kept) => {
                    let [x, y, w, h] = unsafe { *changed.cast::<[i32; 4]>() };
                    let (left, top) = (x.clamp(0, width), y.clamp(0, height));
                    let right = x.saturating_add(w).clamp(left, width);
                    let bottom = y.saturating_add(h).clamp(top, height);
                    (kept, (left, top, right - left, bottom - top))
                }
                None => (
                    Rc::new(Picture::new(width, height, BGRA8)?),
                    (0, 0, width, height),
                ),
            };
            unsafe { picture.upload(pixels, stride, &[part])? };
            COPIES.with_borrow_mut(|copies| copies.insert(slot, picture.clone()));
            Ok(picture)
        })?;
        app_image(&picture.clone(), picture, top_down(opaque))
    })
}

/// Lets go of picture `slot`, once its images are gone too.
#[unsafe(no_mangle)]
pub extern "C" fn ys_shared_drop(slot: u32) -> c_int {
    main_boundary(-1, || {
        COPIES.with_borrow_mut(|copies| copies.remove(&slot));
        Ok(1)
    })
}
