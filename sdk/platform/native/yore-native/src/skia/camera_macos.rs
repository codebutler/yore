//! What macOS adds to a camera (`camera.rs`): the system's question whether the
//! user lets this app see through it, and Vision, which tells a person from the
//! background on a serial GCD queue.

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

use super::bridge::{main_boundary, require};
use super::camera::{bytes_of, get_camera};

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

/// Finds the person in a camera's frames while that is asked for.
pub struct Person {
    mask: Arc<MaskState>,
    queue: *mut c_void,
}

impl Person {
    pub fn new() -> Self {
        Self {
            mask: Arc::new(MaskState::new()),
            queue: unsafe {
                dispatch_queue_create(c"computer.yore.camera.segmentation".as_ptr(), ptr::null())
            },
        }
    }

    /// Looks for one in a frame, unless the last is still being looked at.
    pub fn see(&self, pixels: Vec<u8>, w: i32, h: i32) {
        let mask = Arc::clone(&self.mask);
        if !mask.on.load(Ordering::SeqCst) || mask.busy.swap(true, Ordering::SeqCst) {
            return;
        }
        let job = Box::into_raw(Box::new(SegmentJob { mask, pixels, w, h })).cast::<c_void>();
        unsafe { dispatch_async_f(self.queue, job, run_segment_job) };
    }
}

impl Drop for Person {
    fn drop(&mut self) {
        self.mask.on.store(false, Ordering::SeqCst);
        if !self.queue.is_null() {
            unsafe { dispatch_release(self.queue) };
        }
    }
}

unsafe fn authorization() -> isize {
    unsafe {
        msg_send![
            class!(AVCaptureDevice),
            authorizationStatusForMediaType: AVMediaTypeVideo
        ]
    }
}

/// Has the system ask the user, if it never did.
pub fn ask() {
    autoreleasepool(|_| unsafe {
        if authorization() != AV_AUTHORIZATION_STATUS_NOT_DETERMINED {
            return;
        }
        let block = RcBlock::new(|granted: Bool| {
            ACCESS_ANSWER.store(if granted.as_bool() { 1 } else { 0 }, Ordering::SeqCst);
        });
        let _: () = msg_send![
            class!(AVCaptureDevice),
            requestAccessForMediaType: AVMediaTypeVideo,
            completionHandler: &*block
        ];
    });
}

/// 1 allowed, 0 not answered yet, -1 refused, -3 the system will not ask.
pub fn answer() -> c_int {
    match unsafe { authorization() } {
        AV_AUTHORIZATION_STATUS_AUTHORIZED => 1,
        AV_AUTHORIZATION_STATUS_NOT_DETERMINED => {
            if ACCESS_ANSWER.load(Ordering::SeqCst) == 0 {
                -3
            } else {
                0
            }
        }
        _ => -1,
    }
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

#[unsafe(no_mangle)]
pub extern "C" fn ys_camera_segment(h: u32, on: c_int) -> c_int {
    main_boundary(-1, || {
        let mask = Arc::clone(&get_camera(h)?.person.mask);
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
        let mask = Arc::clone(&get_camera(h)?.person.mask);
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
