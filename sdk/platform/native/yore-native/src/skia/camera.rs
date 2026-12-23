//! Camera capture through SDL3: frames converted to straight RGBA and handed out
//! as `Bytes` copies. SDL reads AVFoundation on macOS and PipeWire on Linux.
//! What macOS does besides (its permission, telling a person from the
//! background) is `camera_macos.rs`; on Linux the camera portal is asked before
//! anything here is (`sdk/platform/native/linux/camera.ts`).

use std::ffi::{c_int, c_void};
use std::mem::size_of;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::sync::atomic::{AtomicI32, Ordering};

use super::bridge::{
    TAG_CAMERA, last_error_already_set, main_boundary, require, yore_skia_bytes_put,
    yore_skia_foreign_get, yore_skia_foreign_put,
};
#[cfg(target_os = "macos")]
use super::bridge::main_autorelease as opening;
#[cfg(not(target_os = "macos"))]
use super::bridge::main_boundary as opening;
#[cfg(target_os = "macos")]
use super::camera_macos::{self, Person};
#[cfg(not(target_os = "macos"))]
use super::sdl::SDL_GetCameraPermissionState;
use super::sdl::{
    SDL_AcquireCameraFrame, SDL_Camera, SDL_CameraSpec, SDL_CloseCamera, SDL_ConvertSurface,
    SDL_DestroySurface, SDL_GetCameraSupportedFormats, SDL_GetCameras, SDL_INIT_CAMERA,
    SDL_InitSubSystem, SDL_OpenCamera, SDL_PIXELFORMAT_RGBA32, SDL_QuitSubSystem,
    SDL_ReleaseCameraFrame, SDL_free, sdl_error,
};

static CAMERA_USERS: AtomicI32 = AtomicI32::new(0);

pub struct Camera {
    camera: *mut SDL_Camera,
    #[cfg(target_os = "macos")]
    pub person: Person,
}

impl Drop for Camera {
    fn drop(&mut self) {
        if !self.camera.is_null() {
            unsafe { SDL_CloseCamera(self.camera) };
            self.camera = ptr::null_mut();
        }
        if CAMERA_USERS.fetch_sub(1, Ordering::SeqCst) == 1 {
            unsafe { SDL_QuitSubSystem(SDL_INIT_CAMERA) };
        }
    }
}

unsafe extern "C" fn drop_camera(ptr: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            unsafe { drop(Box::from_raw(ptr.cast::<Camera>())) };
        }
    }));
}

pub fn bytes_of(data: &[u8]) -> Result<u32, String> {
    let h =
        unsafe { yore_skia_bytes_put(data.as_ptr(), data.len(), c"camera copy failed".as_ptr()) };
    if h == 0 {
        Err(last_error_already_set())
    } else {
        Ok(h)
    }
}

pub fn get_camera(h: u32) -> Result<&'static mut Camera, String> {
    let ptr = unsafe { yore_skia_foreign_get(h, TAG_CAMERA) };
    if ptr.is_null() {
        Err(last_error_already_set())
    } else {
        Ok(unsafe { &mut *ptr.cast::<Camera>() })
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_open(ideal_width: c_int, ideal_height: c_int) -> u32 {
    opening(0, || unsafe {
        #[cfg(target_os = "macos")]
        camera_macos::ask();
        require(SDL_InitSubSystem(SDL_INIT_CAMERA), sdl_error())?;
        let mut camera = Box::new(Camera {
            camera: ptr::null_mut(),
            #[cfg(target_os = "macos")]
            person: Person::new(),
        });
        CAMERA_USERS.fetch_add(1, Ordering::SeqCst); // balanced by Camera::drop

        let mut count: c_int = 0;
        let ids = SDL_GetCameras(&mut count);
        if ids.is_null() || count <= 0 {
            if !ids.is_null() {
                SDL_free(ids.cast());
            }
            return Err("NotFoundError: this computer has no camera".to_string());
        }
        #[cfg(target_os = "macos")]
        let id = *ids;
        // The one that was there first: a screen that is shared is a camera to
        // SDL here, and such a one comes later.
        #[cfg(not(target_os = "macos"))]
        let id = std::slice::from_raw_parts(ids, count as usize)
            .iter()
            .copied()
            .min()
            .unwrap_or(0);
        SDL_free(ids.cast());

        let mut chosen = SDL_CameraSpec::default();
        let mut have = false;
        let mut formats: c_int = 0;
        let specs = SDL_GetCameraSupportedFormats(id, &mut formats);
        let ideal = (ideal_width as f64) * (ideal_height as f64);
        if !specs.is_null() {
            for i in 0..(formats.max(0) as usize) {
                let spec = &*(*specs.add(i));
                let diff = ((spec.width as f64) * (spec.height as f64) - ideal).abs();
                let best = ((chosen.width as f64) * (chosen.height as f64) - ideal).abs();
                if !have || diff < best {
                    chosen = *spec;
                    have = true;
                }
            }
            SDL_free(specs.cast());
        }

        camera.camera = SDL_OpenCamera(id, if have { &chosen } else { ptr::null() });
        require(!camera.camera.is_null(), sdl_error())?;
        let raw = Box::into_raw(camera).cast::<c_void>();
        let handle = yore_skia_foreign_put(TAG_CAMERA, raw, Some(drop_camera), None);
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

/// 1 once it gives pictures, 0 while that is not decided, less than 0 when it
/// will not.
#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_state(h: u32) -> c_int {
    main_boundary(-2, || {
        let camera = get_camera(h)?;
        #[cfg(target_os = "macos")]
        {
            let _ = camera;
            Ok(camera_macos::answer())
        }
        #[cfg(not(target_os = "macos"))]
        Ok(unsafe { SDL_GetCameraPermissionState(camera.camera) })
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_camera_frame(h: u32, info: *mut f64, bytes: usize) -> u32 {
    main_boundary(0, || {
        require(
            !info.is_null() && bytes >= 2 * size_of::<f64>(),
            "invalid camera frame record",
        )?;
        let camera = get_camera(h)?;
        let mut timestamp: u64 = 0;
        let frame = unsafe { SDL_AcquireCameraFrame(camera.camera, &mut timestamp) };
        if frame.is_null() {
            return Ok(0);
        }
        let rgba = unsafe { SDL_ConvertSurface(frame, SDL_PIXELFORMAT_RGBA32) };
        unsafe { SDL_ReleaseCameraFrame(camera.camera, frame) };
        require(!rgba.is_null(), sdl_error())?;

        let (w, ht, pixels) = unsafe {
            let surf = &*rgba;
            let w = surf.w;
            let ht = surf.h;
            let pitch = surf.pitch as usize;
            let row_bytes = (w as usize) * 4;
            let mut pixels = vec![0u8; row_bytes * (ht as usize)];
            let src = surf.pixels.cast::<u8>();
            for y in 0..(ht as usize) {
                ptr::copy_nonoverlapping(
                    src.add(y * pitch),
                    pixels.as_mut_ptr().add(y * row_bytes),
                    row_bytes,
                );
            }
            SDL_DestroySurface(rgba);
            (w, ht, pixels)
        };

        unsafe {
            *info = w as f64;
            *info.add(1) = ht as f64;
        }
        let result = bytes_of(&pixels)?;
        #[cfg(target_os = "macos")]
        camera.person.see(pixels, w, ht);
        Ok(result)
    })
}
