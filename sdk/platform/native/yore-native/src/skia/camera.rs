//! Native desktop camera capture and Vision person segmentation.
//!
//! Replaces `sdk/platform/native/skia/camera.mm`: SDL3 camera frames converted
//! to straight RGBA and handed out as `Bytes` copies, AVFoundation camera
//! permission queries/prompts, and Apple Vision person segmentation on a
//! serial background GCD queue.

use std::ffi::{c_char, c_int, c_void};
use std::mem::size_of;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Mutex};

use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::bridge::{
    TAG_CAMERA, last_error_already_set, main_boundary, require, yore_skia_bytes_put,
    yore_skia_foreign_get, yore_skia_foreign_put,
};
use super::sdl::{
    SDL_AcquireCameraFrame, SDL_Camera, SDL_CameraSpec, SDL_CloseCamera, SDL_ConvertSurface,
    SDL_DestroySurface, SDL_GetCameraSupportedFormats, SDL_GetCameras, SDL_INIT_CAMERA,
    SDL_InitSubSystem, SDL_OpenCamera, SDL_PIXELFORMAT_RGBA32, SDL_QuitSubSystem,
    SDL_ReleaseCameraFrame, SDL_free, sdl_error,
};

const AV_AUTHORIZATION_STATUS_NOT_DETERMINED: isize = 0;
const AV_AUTHORIZATION_STATUS_AUTHORIZED: isize = 3;

const VN_QUALITY_LEVEL_BALANCED: usize = 1;
const CV_PIXEL_FORMAT_ONE_COMPONENT8: u32 = 0x4c30_3038;
const CV_PIXEL_BUFFER_LOCK_READ_ONLY: u64 = 1;
const CV_RETURN_SUCCESS: i32 = 0;

const CG_BITMAP_BYTE_ORDER_DEFAULT: u32 = 0;
const CG_IMAGE_ALPHA_LAST: u32 = 3;
const CG_RENDERING_INTENT_DEFAULT: i32 = 0;

#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {
    static AVMediaTypeVideo: *mut AnyObject;
}

#[link(name = "Vision", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGColorSpaceSRGB: *const c_void;
    fn CGColorSpaceCreateWithName(name: *const c_void) -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGDataProviderCreateWithData(
        info: *mut c_void,
        data: *const c_void,
        size: usize,
        release_data: *const c_void,
    ) -> *mut c_void;
    fn CGDataProviderRelease(provider: *mut c_void);
    fn CGImageCreate(
        width: usize,
        height: usize,
        bits_per_component: usize,
        bits_per_pixel: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
        provider: *mut c_void,
        decode: *const f64,
        should_interpolate: bool,
        intent: i32,
    ) -> *mut c_void;
    fn CGImageRelease(image: *mut c_void);
}

#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVPixelBufferLockBaseAddress(pixel_buffer: *mut c_void, lock_flags: u64) -> i32;
    fn CVPixelBufferUnlockBaseAddress(pixel_buffer: *mut c_void, unlock_flags: u64) -> i32;
    fn CVPixelBufferGetWidth(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetHeight(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetBytesPerRow(pixel_buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetBaseAddress(pixel_buffer: *mut c_void) -> *mut c_void;
}

unsafe extern "C" {
    fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> *mut c_void;
    fn dispatch_async_f(queue: *mut c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
    fn dispatch_release(object: *mut c_void);
}

static CAMERA_USERS: AtomicI32 = AtomicI32::new(0);
/// The answer to this process's one access request: -1 none yet, 0 no, 1 yes.
static ACCESS_ANSWER: AtomicI32 = AtomicI32::new(-1);

struct MaskData {
    rgba: Vec<u8>,
    width: i32,
    height: i32,
}

struct MaskState {
    data: Mutex<MaskData>,
    busy: AtomicBool,
    on: AtomicBool,
}

impl MaskState {
    fn new() -> Self {
        Self {
            data: Mutex::new(MaskData {
                rgba: Vec::new(),
                width: 0,
                height: 0,
            }),
            busy: AtomicBool::new(false),
            on: AtomicBool::new(false),
        }
    }
}

struct Camera {
    camera: *mut SDL_Camera,
    mask: Arc<MaskState>,
    queue: *mut c_void,
}

impl Drop for Camera {
    fn drop(&mut self) {
        self.mask.on.store(false, Ordering::SeqCst);
        if !self.camera.is_null() {
            unsafe { SDL_CloseCamera(self.camera) };
            self.camera = ptr::null_mut();
        }
        if !self.queue.is_null() {
            unsafe { dispatch_release(self.queue) };
            self.queue = ptr::null_mut();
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

fn segment(mask: &MaskState, rgba: &[u8], w: i32, h: i32) {
    autoreleasepool(|_| unsafe {
        let space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        let provider = CGDataProviderCreateWithData(
            ptr::null_mut(),
            rgba.as_ptr().cast(),
            rgba.len(),
            ptr::null(),
        );
        let image = CGImageCreate(
            w as usize,
            h as usize,
            8,
            32,
            (w as usize) * 4,
            space,
            CG_BITMAP_BYTE_ORDER_DEFAULT | CG_IMAGE_ALPHA_LAST,
            provider,
            ptr::null(),
            false,
            CG_RENDERING_INTENT_DEFAULT,
        );
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(space);
        if image.is_null() {
            return;
        }

        let req_alloc: *mut AnyObject =
            msg_send![class!(VNGeneratePersonSegmentationRequest), alloc];
        let req_raw: *mut AnyObject = msg_send![req_alloc, init];
        let Some(request) = Retained::from_raw(req_raw) else {
            CGImageRelease(image);
            return;
        };
        let _: () = msg_send![&*request, setQualityLevel: VN_QUALITY_LEVEL_BALANCED];
        let _: () = msg_send![&*request, setOutputPixelFormat: CV_PIXEL_FORMAT_ONE_COMPONENT8];

        let empty_dict: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
        let handler_alloc: *mut AnyObject = msg_send![class!(VNImageRequestHandler), alloc];
        let handler_raw: *mut AnyObject =
            msg_send![handler_alloc, initWithCGImage: image, options: empty_dict];
        let Some(handler) = Retained::from_raw(handler_raw) else {
            CGImageRelease(image);
            return;
        };

        let requests_arr: *mut AnyObject = msg_send![class!(NSArray), arrayWithObject: &*request];
        let mut failure: *mut AnyObject = ptr::null_mut();
        let ok: Bool = msg_send![&*handler, performRequests: requests_arr, error: &mut failure];
        if ok.as_bool() && mask.on.load(Ordering::SeqCst) {
            let results: *mut AnyObject = msg_send![&*request, results];
            let observation: *mut AnyObject = if results.is_null() {
                ptr::null_mut()
            } else {
                msg_send![results, firstObject]
            };
            let buffer: *mut c_void = if observation.is_null() {
                ptr::null_mut()
            } else {
                msg_send![observation, pixelBuffer]
            };
            if !buffer.is_null()
                && CVPixelBufferLockBaseAddress(buffer, CV_PIXEL_BUFFER_LOCK_READ_ONLY)
                    == CV_RETURN_SUCCESS
            {
                let mw = CVPixelBufferGetWidth(buffer) as i32;
                let mh = CVPixelBufferGetHeight(buffer) as i32;
                let stride = CVPixelBufferGetBytesPerRow(buffer);
                let base = CVPixelBufferGetBaseAddress(buffer).cast::<u8>();
                let mut out = vec![255u8; (mw as usize) * (mh as usize) * 4];
                for y in 0..(mh as usize) {
                    let row = base.add(y * stride);
                    for x in 0..(mw as usize) {
                        out[(y * (mw as usize) + x) * 4 + 3] = *row.add(x);
                    }
                }
                CVPixelBufferUnlockBaseAddress(buffer, CV_PIXEL_BUFFER_LOCK_READ_ONLY);
                let mut guard = mask.data.lock().unwrap_or_else(|e| e.into_inner());
                guard.rgba = out;
                guard.width = mw;
                guard.height = mh;
            }
        }
        CGImageRelease(image);
    });
}

fn bytes_of(data: &[u8]) -> Result<u32, String> {
    let h =
        unsafe { yore_skia_bytes_put(data.as_ptr(), data.len(), c"camera copy failed".as_ptr()) };
    if h == 0 {
        Err(last_error_already_set())
    } else {
        Ok(h)
    }
}

fn get_camera(h: u32) -> Result<&'static mut Camera, String> {
    let ptr = unsafe { yore_skia_foreign_get(h, TAG_CAMERA) };
    if ptr.is_null() {
        Err(last_error_already_set())
    } else {
        Ok(unsafe { &mut *ptr.cast::<Camera>() })
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_open(ideal_width: c_int, ideal_height: c_int) -> u32 {
    main_boundary(0, || {
        autoreleasepool(|_| unsafe {
            let status: isize = msg_send![
                class!(AVCaptureDevice),
                authorizationStatusForMediaType: AVMediaTypeVideo
            ];
            if status == AV_AUTHORIZATION_STATUS_NOT_DETERMINED {
                let block = RcBlock::new(|granted: Bool| {
                    ACCESS_ANSWER.store(if granted.as_bool() { 1 } else { 0 }, Ordering::SeqCst);
                });
                let _: () = msg_send![
                    class!(AVCaptureDevice),
                    requestAccessForMediaType: AVMediaTypeVideo,
                    completionHandler: &*block
                ];
            }
            require(SDL_InitSubSystem(SDL_INIT_CAMERA), sdl_error())?;
            let mut camera = Box::new(Camera {
                camera: ptr::null_mut(),
                mask: Arc::new(MaskState::new()),
                queue: ptr::null_mut(),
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
            let id = *ids;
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
            camera.queue =
                dispatch_queue_create(c"computer.yore.camera.segmentation".as_ptr(), ptr::null());
            let raw = Box::into_raw(camera).cast::<c_void>();
            let handle = yore_skia_foreign_put(TAG_CAMERA, raw, Some(drop_camera), None);
            if handle == 0 {
                Err(last_error_already_set())
            } else {
                Ok(handle)
            }
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_state(h: u32) -> c_int {
    main_boundary(-2, || {
        let _ = get_camera(h)?;
        let status: isize = unsafe {
            msg_send![
                class!(AVCaptureDevice),
                authorizationStatusForMediaType: AVMediaTypeVideo
            ]
        };
        Ok(match status {
            AV_AUTHORIZATION_STATUS_AUTHORIZED => 1,
            AV_AUTHORIZATION_STATUS_NOT_DETERMINED => {
                if ACCESS_ANSWER.load(Ordering::SeqCst) == 0 {
                    -3
                } else {
                    0
                }
            }
            _ => -1,
        })
    })
}

struct SegmentJob {
    mask: Arc<MaskState>,
    pixels: Vec<u8>,
    w: i32,
    h: i32,
}

extern "C" fn run_segment_job(ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let job = unsafe { Box::from_raw(ctx.cast::<SegmentJob>()) };
        segment(&job.mask, &job.pixels, job.w, job.h);
        job.mask.busy.store(false, Ordering::SeqCst);
    }));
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
        let mask = Arc::clone(&camera.mask);
        if mask.on.load(Ordering::SeqCst) && !mask.busy.swap(true, Ordering::SeqCst) {
            let job = Box::into_raw(Box::new(SegmentJob {
                mask,
                pixels,
                w,
                h: ht,
            }))
            .cast::<c_void>();
            unsafe { dispatch_async_f(camera.queue, job, run_segment_job) };
        }
        Ok(result)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_segment(h: u32, on: c_int) -> c_int {
    main_boundary(-1, || {
        let mask = Arc::clone(&get_camera(h)?.mask);
        mask.on.store(on != 0, Ordering::SeqCst);
        if on == 0 {
            let mut guard = mask.data.lock().unwrap_or_else(|e| e.into_inner());
            guard.rgba.clear();
            guard.width = 0;
            guard.height = 0;
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_camera_mask(h: u32, info: *mut f64, bytes: usize) -> u32 {
    main_boundary(0, || {
        require(
            !info.is_null() && bytes >= 2 * size_of::<f64>(),
            "invalid camera mask record",
        )?;
        let mask = Arc::clone(&get_camera(h)?.mask);
        let guard = mask.data.lock().unwrap_or_else(|e| e.into_inner());
        if guard.rgba.is_empty() {
            return Ok(0);
        }
        unsafe {
            *info = guard.width as f64;
            *info.add(1) = guard.height as f64;
        }
        bytes_of(&guard.rgba)
    })
}
