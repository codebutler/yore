//! Native Metal + SDL3 windowing, swapchain, event loop, GPU timing, cursor,
//! clipboard, resize-transaction hold, and macOS peer wiring.
//!
//! Replaces `sdk/platform/native/skia/metal.mm` with the exact same `ys_*` C ABI.
//!
//! The same host runs on iOS, where SDL's window is a `UIWindow` with a Metal
//! view. Each AppKit call below is `target_os = "macos"`; on iOS it has a
//! UIKit counterpart or a named "unavailable" failure (`crate::ios`).

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::{CStr, CString, c_char, c_float, c_int, c_void};
use std::mem::size_of;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::rc::{Rc, Weak};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, OnceLock};

#[cfg(target_os = "macos")]
use block2::DynBlock;
use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
use objc2::{Encode, Encoding, class, msg_send, sel};

use crate::input::{
    yore_input_normalize_sdl_modifiers, yore_input_normalize_sdl_pinch, yore_input_sdl_key_location,
};
#[cfg(target_os = "ios")]
use crate::ios::{
    NSRect, NSSize, accessibility_tree, file_drag, file_panels, file_receive, menu_bar, print,
    text_accessibility, yore_macos_last_error,
};
#[cfg(target_os = "macos")]
use crate::macos::{
    NSPoint, NSRect, NSSize, accessibility_tree, file_drag, file_panels, file_receive, menu_bar,
    ns_app, nsstring, nsstring_to_string, print, text_accessibility, yore_macos_last_error,
};

use super::bridge::{
    TAG_METAL_APP, last_error_already_set, main_autorelease, main_boundary, require,
    yore_skia_bytes_put, yore_skia_foreign_get, yore_skia_foreign_put, yore_skia_frame_inspect,
    yore_skia_frame_set_presented, yore_skia_handle_erase, yore_skia_host_detach_ctx,
    yore_skia_host_get, yore_skia_host_put, yore_skia_host_use_count,
    yore_skia_mtl_context_abandon, yore_skia_mtl_context_abandoned, yore_skia_mtl_context_create,
    yore_skia_mtl_context_destroy, yore_skia_mtl_context_flush_surface,
    yore_skia_mtl_context_flush_sync, yore_skia_mtl_context_precompile,
    yore_skia_mtl_programs_warm, yore_skia_mtl_wrap_drawable, yore_skia_mtl_wrap_texture,
    yore_skia_surface_end_if_present, yore_skia_surface_is_live, yore_skia_surface_put,
    yore_skia_surface_unref,
};
use super::gpu_time::{GpuAttribution, GpuFrameTiming, GpuSpanLog, SkiaSpan};
use super::sdl::*;

/// Whether a host draws into the persistent output texture (`MetalHost::output_mode`)
/// when `ys_host_create`'s flags do not say.
const OUTPUT_TEXTURE_DEFAULT: bool = true;

/// Maximum duration a resize Core Animation transaction is held waiting for
/// the resized frame to present.
const RESIZE_HOLD_SECONDS: f64 = 0.1;

/// The same for a size the OS gave the window as a step of its own animation
/// (a zoom). The step's frame is laid out and drawn before the run loop turns
/// again, as a view drawing inside AppKit's resize would be, and a window
/// that grew to the display can take longer than `RESIZE_HOLD_SECONDS` to
/// build what the growth uncovered. Giving up earlier would show the new
/// bounds with the old frame in a corner of them.
const RESIZE_STEP_HOLD_SECONDS: f64 = 0.5;

/// How long a window asked to minimize or hide is taken to be on its way
/// out (`MetalHost::parked_at`): the Dock's minimize animation, about 0.6 s,
/// with room to spare.
const PARK_SECONDS: f64 = 1.0;

// Metal constants (verified against macOS SDK headers).
const MTL_PIXEL_FORMAT_BGRA8_UNORM: usize = 80;
const MTL_TEXTURE_USAGE_SHADER_READ: usize = 0x1;
const MTL_TEXTURE_USAGE_RENDER_TARGET: usize = 0x4;
const MTL_STORAGE_MODE_PRIVATE: usize = 2;
const MTL_RESOURCE_STORAGE_MODE_SHARED: usize = 0;
const MTL_COMMAND_BUFFER_STATUS_COMPLETED: usize = 4;
const MTL_COMMAND_BUFFER_STATUS_ERROR: usize = 5;

// AppKit / Carbon Apple Event constants.
#[cfg(target_os = "macos")]
const NS_EVENT_TYPE_KEY_DOWN: usize = 10;
const NS_EVENT_MODIFIER_SHIFT: usize = 1 << 17;
const NS_EVENT_MODIFIER_CONTROL: usize = 1 << 18;
const NS_EVENT_MODIFIER_OPTION: usize = 1 << 19;
const NS_EVENT_MODIFIER_COMMAND: usize = 1 << 20;

#[cfg(target_os = "macos")]
const K_CORE_EVENT_CLASS: u32 = 0x6165_7674; // 'aevt'
#[cfg(target_os = "macos")]
const K_AE_QUIT_APPLICATION: u32 = 0x7175_6974; // 'quit'
#[cfg(target_os = "macos")]
const USER_CANCELED_ERR: i32 = -128;
#[cfg(target_os = "macos")]
const KEY_ERROR_NUMBER: u32 = 0x6572_726e; // 'errn'

/// Whether `layer` presents in step with the display. An iOS
/// `CAMetalLayer` always does (it has no `displaySyncEnabled`).
fn layer_display_sync(layer: &AnyObject) -> bool {
    #[cfg(target_os = "macos")]
    {
        let b: Bool = unsafe { msg_send![layer, displaySyncEnabled] };
        b.as_bool()
    }
    #[cfg(target_os = "ios")]
    {
        let _ = layer;
        true
    }
}

/// SDL's property for the platform window: an `NSWindow` on macOS, a
/// `UIWindow` on iOS. Both answer `screen` (whose `maximumFramesPerSecond`
/// is the display's fastest rate); nothing else is sent to it on iOS.
#[cfg(target_os = "macos")]
const NATIVE_WINDOW_POINTER: &CStr = SDL_PROP_WINDOW_COCOA_WINDOW_POINTER;
#[cfg(target_os = "ios")]
const NATIVE_WINDOW_POINTER: &CStr = SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER;

// Window creation flags (`ys_window_create`).
const WINDOW_BORDERLESS: c_int = 1 << 0;
const WINDOW_RESIZABLE: c_int = 1 << 1;
const WINDOW_UTILITY: c_int = 1 << 2;
const WINDOW_POPUP_MENU: c_int = 1 << 3;
const WINDOW_TOOLTIP: c_int = 1 << 4;
const WINDOW_HIDDEN: c_int = 1 << 5;

// Menu taken-key modifier bits.
const TAKEN_COMMAND: u32 = 1;
const TAKEN_SHIFT: u32 = 2;
const TAKEN_OPTION: u32 = 4;
const TAKEN_CONTROL: u32 = 8;

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct MTLOrigin {
    x: usize,
    y: usize,
    z: usize,
}

unsafe impl Encode for MTLOrigin {
    const ENCODING: Encoding =
        Encoding::Struct("?", &[usize::ENCODING, usize::ENCODING, usize::ENCODING]);
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default)]
struct MTLSize {
    width: usize,
    height: usize,
    depth: usize,
}

unsafe impl Encode for MTLSize {
    const ENCODING: Encoding =
        Encoding::Struct("?", &[usize::ENCODING, usize::ENCODING, usize::ENCODING]);
}

#[repr(C)]
struct CFRunLoopTimerContext {
    version: isize,
    info: *mut c_void,
    retain: *const c_void,
    release: *const c_void,
    copy_description: *const c_void,
}

#[link(name = "Metal", kind = "framework")]
unsafe extern "C" {
    fn MTLCreateSystemDefaultDevice() -> *mut AnyObject;
}

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    fn CACurrentMediaTime() -> f64;
    static kCAGravityTopLeft: *mut AnyObject;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFAllocatorDefault: *const c_void;
    static kCFRunLoopCommonModes: *const c_void;
    static kCFRunLoopDefaultMode: *const c_void;
    fn CFAbsoluteTimeGetCurrent() -> f64;
    fn CFRunLoopGetMain() -> *mut c_void;
    fn CFRunLoopTimerCreate(
        allocator: *const c_void,
        fire_date: f64,
        interval: f64,
        flags: usize,
        order: isize,
        callout: extern "C" fn(*mut c_void, *mut c_void),
        context: *mut CFRunLoopTimerContext,
    ) -> *mut c_void;
    fn CFRunLoopAddTimer(rl: *mut c_void, timer: *mut c_void, mode: *const c_void);
    fn CFRunLoopTimerInvalidate(timer: *mut c_void);
    fn CFRunLoopRunInMode(
        mode: *const c_void,
        seconds: f64,
        return_after_source_handled: u8,
    ) -> i32;
    fn CFRelease(cf: *const c_void);
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> NSRect;
}

#[cfg(target_os = "macos")]
#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    static NSAppearanceNameAqua: *mut AnyObject;
    static NSAppearanceNameDarkAqua: *mut AnyObject;
    #[link_name = "NSEventTrackingRunLoopMode"]
    static TRACKING_RUN_LOOP_MODE: *const c_void;
}

#[cfg(target_os = "ios")]
#[link(name = "UIKit", kind = "framework")]
unsafe extern "C" {
    #[link_name = "UITrackingRunLoopMode"]
    static TRACKING_RUN_LOOP_MODE: *const c_void;
    fn UIAccessibilityIsReduceMotionEnabled() -> Bool;
}

fn resize_trace() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("YORE_NATIVE_RESIZE_TRACE").is_some())
}

fn gpu_trace() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("YORE_SKIA_GPU_TIME_TRACE").is_some())
}

#[inline]
fn media_time() -> f64 {
    unsafe { CACurrentMediaTime() }
}

#[inline]
fn trace_now_ms() -> f64 {
    media_time() * 1000.0
}

fn macos_last_error_or(fallback: &str) -> String {
    let ptr = yore_macos_last_error();
    if !ptr.is_null() {
        let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy();
        if !s.is_empty() {
            return s.into_owned();
        }
    }
    fallback.to_string()
}

// ---------------------------------------------------------------------------
// Event & GPU timing structs
// ---------------------------------------------------------------------------

struct Event {
    values: [f64; 16],
    text: Vec<u8>,
}

impl Event {
    fn new() -> Self {
        Self {
            values: [0.0; 16],
            text: Vec::new(),
        }
    }
}

struct Timing {
    frame: u32,
    presented_bits: AtomicU64,
    reported: AtomicBool,
    /// When it was committed, and the vsync its window's display link last
    /// ticked for then (the vsync it was drawn for; 0 with no link), ms on
    /// the media clock. Main thread only, set before the present is read.
    committed_bits: AtomicU64,
    tick_vsync: f64,
}

impl Timing {
    fn new(frame: u32, tick_vsync: f64) -> Self {
        Self {
            frame,
            presented_bits: AtomicU64::new(0.0_f64.to_bits()),
            reported: AtomicBool::new(false),
            committed_bits: AtomicU64::new(0.0_f64.to_bits()),
            tick_vsync,
        }
    }
}

/// The newest frame Metal reported shown: when it was committed, the vsync
/// it was drawn for (`Timing::tick_vsync`), when it was shown, and when the
/// shown frame before it was (ms, media clock; zeros before the first). How
/// far behind its vsync a frame showed, against the least that frames show,
/// is the presentation queue a loop paced by the display link drains
/// (present-drain.ts).
#[derive(Clone, Copy, Default)]
struct ShownFrame {
    committed: f64,
    tick_vsync: f64,
    shown: f64,
    before: f64,
}

struct Presented {
    _frame: u32,
    _submitted: f64,
    submitted_media: f64,
    command: Retained<AnyObject>,
    _drawable: Retained<AnyObject>,
}

struct GpuFrame {
    frame: u32,
    marker: Retained<AnyObject>,
    present: Retained<AnyObject>,
    flushed_media: f64,
    committed_media: f64,
    done: Arc<AtomicBool>,
}

#[derive(Copy, Clone)]
struct TakenKey {
    key_code: u16,
    modifiers: u32,
}

fn taken_modifiers_ns(flags: usize) -> u32 {
    (if (flags & NS_EVENT_MODIFIER_COMMAND) != 0 {
        TAKEN_COMMAND
    } else {
        0
    }) | (if (flags & NS_EVENT_MODIFIER_SHIFT) != 0 {
        TAKEN_SHIFT
    } else {
        0
    }) | (if (flags & NS_EVENT_MODIFIER_OPTION) != 0 {
        TAKEN_OPTION
    } else {
        0
    }) | (if (flags & NS_EVENT_MODIFIER_CONTROL) != 0 {
        TAKEN_CONTROL
    } else {
        0
    })
}

fn taken_modifiers_sdl(m: SDL_Keymod) -> u32 {
    (if (m & SDL_KMOD_GUI) != 0 {
        TAKEN_COMMAND
    } else {
        0
    }) | (if (m & SDL_KMOD_SHIFT) != 0 {
        TAKEN_SHIFT
    } else {
        0
    }) | (if (m & SDL_KMOD_ALT) != 0 {
        TAKEN_OPTION
    } else {
        0
    }) | (if (m & SDL_KMOD_CTRL) != 0 {
        TAKEN_CONTROL
    } else {
        0
    })
}

fn same_taken_key(taken: TakenKey, key: &SDL_KeyboardEvent) -> bool {
    let code = key.raw == taken.key_code
        || ((taken.key_code == 10 || taken.key_code == 50)
            && u32::from(key.raw) == 60u32 - u32::from(taken.key_code));
    code && taken_modifiers_sdl(key.mod_) == taken.modifiers
}

// ---------------------------------------------------------------------------
// YoreTimedCommandQueue (NSProxy forwarding wrapper for Metal command queue)
// ---------------------------------------------------------------------------

struct TimedQueueData {
    queue: Retained<AnyObject>,
    log: Arc<GpuSpanLog>,
}

static TIMED_QUEUE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreTimedCommandQueue", class!(NSProxy))
        .expect("YoreTimedCommandQueue class registration");
    builder.add_ivar::<*mut c_void>(c"_yore_data");
    unsafe {
        builder.add_method(
            sel!(commandBuffer),
            timed_queue_command_buffer as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(commandBufferWithUnretainedReferences),
            timed_queue_command_buffer_unretained
                as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(commandBufferWithDescriptor:),
            timed_queue_command_buffer_desc
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(forwardingTargetForSelector:),
            timed_queue_forwarding_target
                as extern "C" fn(*const AnyObject, Sel, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(methodSignatureForSelector:),
            timed_queue_method_signature
                as extern "C" fn(*const AnyObject, Sel, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(forwardInvocation:),
            timed_queue_forward_invocation as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(respondsToSelector:),
            timed_queue_responds_to_selector as extern "C" fn(*const AnyObject, Sel, Sel) -> Bool,
        );
        builder.add_method(
            sel!(conformsToProtocol:),
            timed_queue_conforms_to_protocol
                as extern "C" fn(*const AnyObject, Sel, *const AnyProtocol) -> Bool,
        );
        builder.add_method(
            sel!(dealloc),
            timed_queue_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

unsafe fn timed_queue_data(this: *const AnyObject) -> Option<&'static TimedQueueData> {
    if this.is_null() {
        return None;
    }
    let ivar = (*TIMED_QUEUE_CLASS).instance_variable(c"_yore_data")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*this) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr.cast::<TimedQueueData>() })
    }
}

unsafe fn attach_span_handler(data: &TimedQueueData, buffer: *mut AnyObject) -> *mut AnyObject {
    if buffer.is_null() {
        return ptr::null_mut();
    }
    let log = Arc::clone(&data.log);
    let created = media_time();
    let block = RcBlock::new(move |done: *mut AnyObject| {
        let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
            if !done.is_null() {
                let start: f64 = msg_send![done, GPUStartTime];
                let end: f64 = msg_send![done, GPUEndTime];
                log.add(SkiaSpan {
                    created,
                    start,
                    end,
                });
            }
        }));
    });
    let _: () = unsafe { msg_send![buffer, addCompletedHandler: &*block] };
    buffer
}

extern "C" fn timed_queue_command_buffer(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return ptr::null_mut();
        };
        let buf: *mut AnyObject = msg_send![&*data.queue, commandBuffer];
        attach_span_handler(data, buf)
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn timed_queue_command_buffer_unretained(
    this: *const AnyObject,
    _cmd: Sel,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return ptr::null_mut();
        };
        let buf: *mut AnyObject = msg_send![&*data.queue, commandBufferWithUnretainedReferences];
        attach_span_handler(data, buf)
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn timed_queue_command_buffer_desc(
    this: *const AnyObject,
    _cmd: Sel,
    descriptor: *mut AnyObject,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return ptr::null_mut();
        };
        let buf: *mut AnyObject = msg_send![&*data.queue, commandBufferWithDescriptor: descriptor];
        attach_span_handler(data, buf)
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn timed_queue_forwarding_target(
    this: *const AnyObject,
    _cmd: Sel,
    _sel: Sel,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        timed_queue_data(this)
            .map(|d| &*d.queue as *const AnyObject as *mut AnyObject)
            .unwrap_or(ptr::null_mut())
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn timed_queue_method_signature(
    this: *const AnyObject,
    _cmd: Sel,
    sel: Sel,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return ptr::null_mut();
        };
        msg_send![&*data.queue, methodSignatureForSelector: sel]
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn timed_queue_forward_invocation(
    this: *const AnyObject,
    _cmd: Sel,
    invocation: *mut AnyObject,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(data) = timed_queue_data(this)
            && !invocation.is_null()
        {
            let _: () = msg_send![invocation, invokeWithTarget: &*data.queue];
        }
    }));
}

extern "C" fn timed_queue_responds_to_selector(
    this: *const AnyObject,
    _cmd: Sel,
    sel: Sel,
) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return Bool::NO;
        };
        msg_send![&*data.queue, respondsToSelector: sel]
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn timed_queue_conforms_to_protocol(
    this: *const AnyObject,
    _cmd: Sel,
    protocol: *const AnyProtocol,
) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(data) = timed_queue_data(this) else {
            return Bool::NO;
        };
        msg_send![&*data.queue, conformsToProtocol: protocol]
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn timed_queue_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*TIMED_QUEUE_CLASS).instance_variable(c"_yore_data") {
            let slot = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Box::from_raw(ptr.cast::<TimedQueueData>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSProxy)), dealloc];
    }));
}

fn create_timed_command_queue(
    queue: Retained<AnyObject>,
    log: Arc<GpuSpanLog>,
) -> Retained<AnyObject> {
    unsafe {
        let cls = *TIMED_QUEUE_CLASS;
        let raw: *mut AnyObject = msg_send![cls, alloc];
        assert!(!raw.is_null(), "YoreTimedCommandQueue alloc failed");
        let ivar = cls
            .instance_variable(c"_yore_data")
            .expect("_yore_data ivar");
        let boxed = Box::into_raw(Box::new(TimedQueueData { queue, log })).cast::<c_void>();
        *ivar.load_ptr::<*mut c_void>(&*raw) = boxed;
        Retained::from_raw(raw).expect("non-null YoreTimedCommandQueue")
    }
}

// ---------------------------------------------------------------------------
// YoreQuitEvents (process quit Apple Event handler)
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
static QUIT_EVENTS_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreQuitEvents", class!(NSObject))
        .expect("YoreQuitEvents class registration");
    unsafe {
        builder.add_method(
            sel!(quit:reply:),
            quit_events_handler
                as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
        );
    }
    builder.register()
});

thread_local! {
    static LIVE_APP: RefCell<Weak<MetalApp>> = const { RefCell::new(Weak::new()) };
    #[cfg(target_os = "macos")]
    static QUIT_EVENTS_INSTALLED: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

/// The native event the test hooks queue: an accessibility press (20) on no
/// widget of window `handle`.
fn test_native_event(handle: u32) -> Event {
    let mut event = Event::new();
    event.values[0] = 20.0;
    event.values[15] = handle as f64;
    event
}

extern "C" fn test_push_timer_cb(_timer: *mut c_void, info: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if let Some(app) = LIVE_APP.with(|cell| cell.borrow().upgrade())
            && let Err(err) = app.push_event(test_native_event(info as usize as u32))
        {
            eprintln!("[yore-skia] warning: the test event could not be queued ({err})");
        }
    }));
}

thread_local! {
    /// What the last accessibility query of a test timer (`ys_host_test` op
    /// 10) answered: the first element's screen frame.
    static TEST_AX_FRAME: Cell<Option<NSRect>> = const { Cell::new(None) };
}

/// A test timer's accessibility query: what VoiceOver asks the window's first
/// accessibility element for (its frame), from inside whatever runs the run
/// loop when the timer fires (the idle wait, say).
#[cfg_attr(target_os = "ios", allow(unused_variables))]
extern "C" fn test_ax_query_cb(_timer: *mut c_void, info: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        #[cfg(target_os = "ios")]
        let frame: Option<NSRect> = None;
        #[cfg(target_os = "macos")]
        let frame = get_host(info as usize as u32).ok().and_then(|host| {
            let window = host.native_window().ok()?;
            unsafe {
                let view: *mut AnyObject = msg_send![window, contentView];
                let children: *mut AnyObject = msg_send![view, accessibilityChildren];
                if children.is_null() {
                    return None;
                }
                let first: *mut AnyObject = msg_send![children, firstObject];
                if first.is_null() {
                    return None;
                }
                let frame: NSRect = msg_send![first, accessibilityFrame];
                Some(frame)
            }
        });
        TEST_AX_FRAME.with(|cell| cell.set(frame));
    }));
}

/// A one-shot timer `ms` from now in the main run loop's default mode.
unsafe fn test_timer(ms: i32, callback: extern "C" fn(*mut c_void, *mut c_void), info: u32) {
    let mut ctx = CFRunLoopTimerContext {
        version: 0,
        info: info as usize as *mut c_void,
        retain: ptr::null(),
        release: ptr::null(),
        copy_description: ptr::null(),
    };
    unsafe {
        let timer = CFRunLoopTimerCreate(
            kCFAllocatorDefault,
            CFAbsoluteTimeGetCurrent() + (ms as f64) / 1000.0,
            0.0,
            0,
            0,
            callback,
            &mut ctx,
        );
        CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopDefaultMode);
        CFRelease(timer);
    }
}

/// Runs the live app's native expiries that are due (an unanswered quit
/// request is cancelled after `termination_timeout`) and returns when the
/// next one is due (ms, the media clock), for the loop's idle wait: it
/// wakes for them, so they never wait for JavaScript's next turn. The
/// resize hold has a run-loop timer of its own.
pub(crate) fn native_expiries() -> Option<f64> {
    let app = LIVE_APP.with(|cell| cell.borrow().upgrade())?;
    if !app.initialized.get() {
        return None;
    }
    app.expire_terminations();
    let terms = app.terminations.try_borrow().ok()?;
    terms
        .iter()
        .map(|&(_, since)| (since + app.termination_timeout) * 1000.0)
        .reduce(f64::min)
}

/// When the live app's held resize expires (`CACurrentMediaTime`, ms), while
/// a window owes its frame: the loop's idle wait must not turn the run loop
/// until then (`MetalApp::pump`). An expired hold is released here.
pub(crate) fn resize_hold() -> Option<f64> {
    let app = LIVE_APP.with(|cell| cell.borrow().upgrade())?;
    if !app.initialized.get() {
        return None;
    }
    app.expire_resize();
    if !app.resize_waiting() {
        return None;
    }
    let state = app.resize.try_borrow().ok()?;
    state
        .held
        .then(|| (state.held_since + state.limit) * 1000.0)
}

/// What the live app has that JavaScript has not read, for the loop's idle
/// wait (`native_loop.rs`, main thread): how many events wait in its queue,
/// and how its open gamepads are read (SDL reads gamepads only when
/// updated: `pad_wake.rs`). None while no app is live (SDL is not running).
pub(crate) fn live_input() -> Option<(usize, super::pad_wake::PadReading)> {
    let app = LIVE_APP.with(|cell| cell.borrow().upgrade())?;
    if !app.initialized.get() {
        return None;
    }
    let queued = app.events.try_borrow().map_or(0, |events| events.len());
    let pads = app
        .gamepads
        .try_borrow()
        .map_or(super::pad_wake::PadReading::Polled, |pads| {
            super::pad_wake::reading(pads.values().map(|(_, announces)| *announces))
        });
    Some((queued, pads))
}

/// Precompiles the live app's stored GPU programs for up to `budget_ms`
/// (`ProgramCache`, bindings.cc); returns how many are left. The idle wait
/// calls it, so the programs are built while nothing is drawn (#2905).
pub(crate) fn precompile_programs(budget_ms: f64) -> i32 {
    let Some(app) = LIVE_APP.with(|cell| cell.borrow().upgrade()) else {
        return 0;
    };
    if !app.initialized.get() {
        return 0;
    }
    let ctx = app.context.get();
    if ctx.is_null() {
        return 0;
    }
    unsafe { yore_skia_mtl_context_precompile(ctx, budget_ms) }
}

/// The compiled-program cache's file (`ProgramCache`, bindings.cc):
/// `~/Library/Caches/<bundle id>/skia-programs.bin`, which an update keeps
/// (on iOS `~` is the app's container). `YORE_SKIA_PROGRAM_CACHE=0` turns
/// it off; any other value but `1` names the file.
fn program_cache_path() -> Option<CString> {
    match std::env::var("YORE_SKIA_PROGRAM_CACHE") {
        Ok(value) if value == "0" => return None,
        Ok(value) if !value.is_empty() && value != "1" => return CString::new(value).ok(),
        _ => {}
    }
    let home = std::env::var_os("HOME")?;
    let id = bundle_identifier().unwrap_or_else(|| "Yore".to_string());
    let dir = std::path::Path::new(&home).join("Library/Caches").join(id);
    std::fs::create_dir_all(&dir).ok()?;
    CString::new(dir.join("skia-programs.bin").to_str()?).ok()
}

/// The GPU programs a fresh install warms, recorded from runs of the desktop
/// (scripts/native/program-seed.ts). They are linked in, beside the Skia they
/// belong to, so every packaged app has them: a bundle, an iOS app, and a
/// single executable, whose embedded files native code cannot open.
static PROGRAM_SEED: &[u8] = include_bytes!("../../../skia/programs.bin");

/// The seed to warm: the linked one in an app (a process with a bundle
/// identifier, which a single executable has from its `__info_plist`), none
/// in a bare runtime such as a test's. `YORE_SKIA_PROGRAM_SEED` overrides it:
/// `0` none, `1` the linked one, anything else a file to read instead.
fn program_seed() -> std::borrow::Cow<'static, [u8]> {
    match std::env::var("YORE_SKIA_PROGRAM_SEED") {
        Ok(value) if value == "0" => Default::default(),
        Ok(value) if value == "1" => PROGRAM_SEED.into(),
        Ok(value) if !value.is_empty() => std::fs::read(value).unwrap_or_default().into(),
        _ if bundle_identifier().is_some() => PROGRAM_SEED.into(),
        _ => Default::default(),
    }
}

/// Starts compiling the programs the first frames need (`WarmJob`,
/// bindings.cc), once per process.
fn warm_programs(device: *const c_void) {
    let Some(cache) = program_cache_path() else {
        return;
    };
    let seed = program_seed();
    unsafe {
        yore_skia_mtl_programs_warm(device, cache.as_ptr(), seed.as_ptr().cast(), seed.len());
    }
}

/// The iOS executable's entry calls this before UIKit starts (entry.c), so
/// the compiles run beside the whole launch, not from the first Metal
/// context on, which a frame follows at once.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub extern "C" fn yore_ios_warm_programs() {
    std::thread::spawn(|| {
        let device = unsafe { MTLCreateSystemDefaultDevice() };
        if let Some(device) = unsafe { Retained::from_raw(device) } {
            warm_programs((&*device as *const AnyObject).cast());
        }
    });
}

/// The main bundle's identifier; None for a bare executable.
fn bundle_identifier() -> Option<String> {
    autoreleasepool(|_| unsafe {
        let bundle: *mut AnyObject = msg_send![class!(NSBundle), mainBundle];
        if bundle.is_null() {
            return None;
        }
        let id: *mut AnyObject = msg_send![bundle, bundleIdentifier];
        if id.is_null() {
            return None;
        }
        let utf8: *const c_char = msg_send![id, UTF8String];
        if utf8.is_null() {
            return None;
        }
        let id = CStr::from_ptr(utf8).to_string_lossy().into_owned();
        (!id.is_empty()).then_some(id)
    })
}

/// iOS asks an app to quit through no event: the system ends it.
#[cfg(target_os = "ios")]
fn install_quit_events() {}

#[cfg(target_os = "ios")]
fn answer_termination(_suspension: *mut c_void, _allow: bool) {}

#[cfg(target_os = "macos")]
fn install_quit_events() {
    QUIT_EVENTS_INSTALLED.with(|slot| {
        let mut guard = slot.borrow_mut();
        if guard.is_some() {
            return;
        }
        unsafe {
            let cls = *QUIT_EVENTS_CLASS;
            let raw: *mut AnyObject = msg_send![cls, new];
            let obj = Retained::from_raw(raw).expect("YoreQuitEvents new");
            let manager: *mut AnyObject =
                msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let _: () = msg_send![
                manager,
                setEventHandler: &*obj,
                andSelector: sel!(quit:reply:),
                forEventClass: K_CORE_EVENT_CLASS,
                andEventID: K_AE_QUIT_APPLICATION
            ];
            *guard = Some(obj);
        }
    });
}

#[cfg(target_os = "macos")]
fn answer_termination(suspension: *mut c_void, allow: bool) {
    unsafe {
        let manager: *mut AnyObject =
            msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        if !allow {
            let reply: *mut AnyObject =
                msg_send![manager, replyAppleEventForSuspensionID: suspension];
            let desc: *mut AnyObject = msg_send![
                class!(NSAppleEventDescriptor),
                descriptorWithInt32: USER_CANCELED_ERR
            ];
            let _: () = msg_send![
                reply,
                setParamDescriptor: desc,
                forKeyword: KEY_ERROR_NUMBER
            ];
        }
        let _: () = msg_send![manager, resumeWithSuspensionID: suspension];
    }
}

#[cfg(target_os = "macos")]
extern "C" fn quit_events_handler(
    _this: *mut AnyObject,
    _cmd: Sel,
    _event: *mut AnyObject,
    _reply: *mut AnyObject,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let app = LIVE_APP.with(|cell| cell.borrow().upgrade());
        let Some(app) = app else {
            unsafe {
                let _: () = msg_send![ns_app(), terminate: ptr::null_mut::<AnyObject>()];
            }
            return;
        };
        if !app.system_requests {
            unsafe {
                let _: () = msg_send![ns_app(), terminate: ptr::null_mut::<AnyObject>()];
            }
            return;
        }
        let suspension: *mut c_void = unsafe {
            let manager: *mut AnyObject =
                msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            msg_send![manager, suspendCurrentAppleEvent]
        };
        let mut out = Event::new();
        out.values[0] = 37.0;
        out.values[1] = media_time() * 1000.0;
        match app.push_event(out) {
            Ok(()) => {
                app.terminations
                    .borrow_mut()
                    .push((suspension, media_time()));
            }
            Err(err) => {
                eprintln!(
                    "[yore-skia] warning: a quit request could not be queued ({err}); cancelled"
                );
                answer_termination(suspension, false);
            }
        }
    }));
}

// ---------------------------------------------------------------------------
// MetalApp (fine-grained interior mutability so AppKit/SDL re-entry never panics)
// ---------------------------------------------------------------------------

struct ResizeState {
    holders: Vec<(Weak<MetalHost>, bool)>,
    held_since: f64,
    held: bool,
    /// How long this hold may last (`RESIZE_HOLD_SECONDS`, or longer).
    limit: f64,
    timer: *mut c_void,
}

impl Default for ResizeState {
    fn default() -> Self {
        Self {
            holders: Vec::new(),
            held_since: 0.0,
            held: false,
            limit: RESIZE_HOLD_SECONDS,
            timer: ptr::null_mut(),
        }
    }
}

#[derive(Default)]
struct GpuState {
    attribution: GpuAttribution,
    pending: VecDeque<GpuFrame>,
    timings: VecDeque<GpuFrameTiming>,
    last: GpuFrameTiming,
    timed: u32,
}

struct CursorState {
    system_cursors: HashMap<c_int, *mut SDL_Cursor>,
    image_cursor: *mut SDL_Cursor,
    image_surface: *mut SDL_Surface,
    image_pixels: Vec<u8>,
}

impl Default for CursorState {
    fn default() -> Self {
        Self {
            system_cursors: HashMap::new(),
            image_cursor: ptr::null_mut(),
            image_surface: ptr::null_mut(),
            image_pixels: Vec::new(),
        }
    }
}

pub(crate) struct MetalApp {
    initialized: Cell<bool>,
    resize: RefCell<ResizeState>,
    fail_stage: c_int,
    test_hooks: bool,
    device: Retained<AnyObject>,
    queue: Retained<AnyObject>,
    _skia_queue: Option<Retained<AnyObject>>,
    gpu_time: bool,
    spans: Arc<GpuSpanLog>,
    gpu: RefCell<GpuState>,
    /// Owned `GrDirectContext*` created by `yore_skia_mtl_context_create`.
    context: Cell<*mut c_void>,
    events: RefCell<VecDeque<Event>>,
    /// Each open gamepad, and whether it announces its changes (`pad_wake.rs`).
    gamepads: RefCell<HashMap<SDL_JoystickID, (*mut SDL_Gamepad, bool)>>,
    cursors: RefCell<CursorState>,
    windows: RefCell<HashMap<SDL_WindowID, Weak<MetalHost>>>,
    event_clock_offset: f64,
    system_requests: bool,
    terminations: RefCell<Vec<(*mut c_void, f64)>>,
    termination_timeout: f64,
    menu_taken: RefCell<Vec<TakenKey>>,
}

/// SDL's event watch: runs inside AppKit's own resize notification, before
/// the run loop turn that applied the new frame ends. A size a step of
/// `animate_frame`'s animation gave the window opens the resize hold there,
/// so the frame change waits in its Core Animation transaction for the frame
/// drawn at that size and the two reach the screen together. Any other
/// resize AppKit makes (its own `zoom:` in the OS-gesture measurement mode,
/// a display reconfiguration) gets no hold: one of those may run its steps
/// synchronously, where a hold could only make them land at once. Nor does
/// a step inside a tracking loop (an open menu), where nothing draws until
/// it ends: a hold there would only delay each step by its limit.
///
/// `catch_unwind` does nothing in the shipped library, whose release profile
/// aborts on a panic (`Cargo.toml`), so nothing here may panic: a borrow
/// already taken (AppKit re-entering us) skips the hold instead.
unsafe extern "C" fn resize_watch_cb(info: *mut c_void, event: *mut SDL_Event) -> bool {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if info.is_null() || event.is_null() {
            return;
        }
        if unsafe { (*event).event_type } != SDL_EVENT_WINDOW_RESIZED {
            return;
        }
        let app = unsafe { &*info.cast::<MetalApp>() };
        let resized = unsafe { (*event).window };
        let Ok(windows) = app.windows.try_borrow() else {
            return;
        };
        let Some(host) = windows.get(&resized.window_id).and_then(Weak::upgrade) else {
            return;
        };
        drop(windows);
        if host.animation.get() == 0 {
            return;
        }
        let free = app.resize.try_borrow_mut().is_ok()
            && host.state.try_borrow_mut().is_ok()
            && host.layer.try_borrow_mut().is_ok();
        if !free {
            return;
        }
        // A step while the window still owes the frame of the step before
        // would be one applied under that frame (`MetalApp::pump` keeps that
        // from happening); a size it asked for itself holds already.
        if app.resize_waits_for(&host) {
            if resize_trace() {
                eprintln!(
                    "[native-resize] step while waiting t={:.3} to={}x{}",
                    trace_now_ms(),
                    resized.data1,
                    resized.data2
                );
            }
            return;
        }
        let tracking: bool = unsafe {
            let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), currentRunLoop];
            let mode: *mut AnyObject = msg_send![run_loop, currentMode];
            let b: Bool = msg_send![mode, isEqual: TRACKING_RUN_LOOP_MODE.cast::<AnyObject>()];
            !mode.is_null() && b.as_bool()
        };
        if tracking {
            return;
        }
        if resize_trace() {
            eprintln!(
                "[native-resize] step t={:.3} to={}x{}",
                trace_now_ms(),
                resized.data1,
                resized.data2
            );
        }
        host.hold_resize_to(resized.data1, resized.data2, RESIZE_STEP_HOLD_SECONDS);
    }));
    true
}

extern "C" fn resize_hold_timer_cb(_timer: *mut c_void, info: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if info.is_null() {
            return;
        }
        let app = unsafe { &*info.cast::<MetalApp>() };
        if resize_trace() {
            eprintln!("[native-resize] hold timer t={:.3}", trace_now_ms());
        }
        app.release_all_resizes();
    }));
}

impl MetalApp {
    /// Queues an event for JavaScript. Every push goes through here: the
    /// loop's idle wait (`native_loop.rs`) counts them as input JavaScript has
    /// not read.
    fn push_event(&self, event: Event) -> Result<(), String> {
        let mut events = self.events.borrow_mut();
        require(events.len() < 8192, "native input queue overflow")?;
        events.push_back(event);
        super::native_loop::note_input();
        Ok(())
    }

    fn purge_window_events(&self, window_handle: u32) {
        let target = window_handle as f64;
        self.events.borrow_mut().retain(|e| e.values[15] != target);
    }

    /// The run loop timer that ends a hold nothing presented for.
    fn resize_hold_timer(self: &Rc<Self>, after: f64) -> *mut c_void {
        let mut ctx = CFRunLoopTimerContext {
            version: 0,
            info: Rc::as_ptr(self) as *mut c_void,
            retain: ptr::null(),
            release: ptr::null(),
            copy_description: ptr::null(),
        };
        unsafe {
            let t = CFRunLoopTimerCreate(
                kCFAllocatorDefault,
                CFAbsoluteTimeGetCurrent() + after,
                0.0,
                0,
                0,
                resize_hold_timer_cb,
                &mut ctx,
            );
            CFRunLoopAddTimer(CFRunLoopGetMain(), t, kCFRunLoopCommonModes);
            t
        }
    }

    fn hold_resize(self: &Rc<Self>, host: &Rc<MetalHost>, limit: f64) {
        if host.layer.borrow().is_none() {
            return;
        }
        self.expire_resize();
        let need_begin = !self.resize.borrow().held;
        if need_begin {
            unsafe {
                let _: () = msg_send![class!(CATransaction), begin];
            }
            let timer = self.resize_hold_timer(limit);
            let mut state = self.resize.borrow_mut();
            state.held = true;
            state.held_since = media_time();
            state.limit = limit;
            state.timer = timer;
        } else if limit > self.resize.borrow().limit {
            // A longer hold joins a shorter one: the one transaction waits
            // for both.
            let left = self.resize.borrow().held_since + limit - media_time();
            let timer = self.resize_hold_timer(left.max(0.0));
            let mut state = self.resize.borrow_mut();
            let old = std::mem::replace(&mut state.timer, timer);
            state.limit = limit;
            drop(state);
            if !old.is_null() {
                unsafe {
                    CFRunLoopTimerInvalidate(old);
                    CFRelease(old);
                }
            }
        }
        let mut state = self.resize.borrow_mut();
        for (weak, presented) in &mut state.holders {
            if let Some(existing) = weak.upgrade()
                && Rc::ptr_eq(&existing, host)
            {
                *presented = false;
                return;
            }
        }
        state.holders.push((Rc::downgrade(host), false));
        drop(state);
        if let Some(layer) = host.layer.borrow().as_ref() {
            unsafe {
                let _: () = msg_send![&**layer, setPresentsWithTransaction: Bool::YES];
            }
        }
    }

    fn release_resize(&self, host: &Rc<MetalHost>) {
        let should_release_all = {
            let mut state = self.resize.borrow_mut();
            let mut waiting = false;
            for (weak, presented) in &mut state.holders {
                if let Some(existing) = weak.upgrade()
                    && Rc::ptr_eq(&existing, host)
                {
                    *presented = true;
                }
                if !*presented {
                    waiting = true;
                }
            }
            !waiting
        };
        if should_release_all {
            self.release_all_resizes();
        }
    }

    fn forget_resize(&self, host: &MetalHost) {
        let should_release_all = {
            let mut state = self.resize.borrow_mut();
            state.holders.retain(|(weak, _)| {
                weak.upgrade()
                    .map(|existing| !ptr::eq(Rc::as_ptr(&existing), host))
                    .unwrap_or(false)
            });
            state.held && state.holders.iter().all(|(_, presented)| *presented)
        };
        if should_release_all {
            self.release_all_resizes();
        }
    }

    /// Whether any window owes the frame of a held resize. A borrow already
    /// taken (re-entry from AppKit) answers false rather than panicking.
    fn resize_waiting(&self) -> bool {
        let Ok(state) = self.resize.try_borrow() else {
            return false;
        };
        state
            .holders
            .iter()
            .any(|(weak, presented)| !*presented && weak.strong_count() > 0)
    }

    fn resize_waits_for(&self, host: &MetalHost) -> bool {
        let state = self.resize.borrow();
        for (weak, presented) in &state.holders {
            if let Some(existing) = weak.upgrade()
                && ptr::eq(Rc::as_ptr(&existing), host)
            {
                return !*presented;
            }
        }
        false
    }

    fn expire_resize(&self) {
        let expired = {
            let state = self.resize.borrow();
            state.held && media_time() - state.held_since > state.limit
        };
        if expired {
            if resize_trace() {
                eprintln!("[native-resize] hold expired t={:.3}", trace_now_ms());
            }
            self.release_all_resizes();
        }
    }

    fn release_all_resizes(&self) {
        let (timer, held_was, holders) = {
            let mut state = self.resize.borrow_mut();
            let timer = state.timer;
            state.timer = ptr::null_mut();
            let held_was = state.held;
            state.held = false;
            let holders = std::mem::take(&mut state.holders);
            (timer, held_was, holders)
        };
        if !timer.is_null() {
            unsafe {
                CFRunLoopTimerInvalidate(timer);
                CFRelease(timer);
            }
        }
        if held_was {
            unsafe {
                let _: () = msg_send![class!(CATransaction), commit];
            }
            if resize_trace() {
                eprintln!("[native-resize] released t={:.3}", trace_now_ms());
            }
        }
        for (weak, _) in holders {
            if let Some(host) = weak.upgrade()
                && let Some(layer) = host.layer.borrow().as_ref()
            {
                unsafe {
                    let _: () = msg_send![&**layer, setPresentsWithTransaction: Bool::NO];
                }
            }
        }
    }

    fn measure_gpu(&self) {
        if !self.gpu_time {
            return;
        }
        let mut gpu = self.gpu.borrow_mut();
        gpu.attribution.trace = gpu_trace();
        while let Some(front) = gpu.pending.front() {
            if !front.done.load(Ordering::Acquire) {
                break;
            }
            let f = gpu.pending.pop_front().unwrap();
            self.spans.drain_into(&mut gpu.attribution);
            let (marker_status, present_status): (usize, usize) = unsafe {
                (
                    msg_send![&*f.marker, status],
                    msg_send![&*f.present, status],
                )
            };
            if marker_status != MTL_COMMAND_BUFFER_STATUS_COMPLETED
                || present_status != MTL_COMMAND_BUFFER_STATUS_COMPLETED
            {
                continue;
            }
            let (m_start, m_end, p_start, p_end): (f64, f64, f64, f64) = unsafe {
                (
                    msg_send![&*f.marker, GPUStartTime],
                    msg_send![&*f.marker, GPUEndTime],
                    msg_send![&*f.present, GPUStartTime],
                    msg_send![&*f.present, GPUEndTime],
                )
            };
            let Some(timing) = gpu.attribution.measure(
                f.frame,
                m_start,
                m_end,
                p_start,
                p_end,
                f.flushed_media,
                f.committed_media,
            ) else {
                continue;
            };
            gpu.last = timing;
            gpu.timed += 1;
            if gpu.timings.len() >= 256 {
                gpu.timings.pop_front();
            }
            gpu.timings.push_back(timing);
        }
    }

    fn taken_by_menu(&self, key: &SDL_KeyboardEvent) -> bool {
        if !key.down {
            return false;
        }
        let mut taken = self.menu_taken.borrow_mut();
        if let Some(pos) = taken.iter().position(|t| same_taken_key(*t, key)) {
            taken.remove(pos);
            true
        } else {
            false
        }
    }

    fn expire_terminations(&self) {
        let now = media_time();
        let expired: Vec<*mut c_void> = {
            let mut terms = self.terminations.borrow_mut();
            let mut out = Vec::new();
            terms.retain(|&(suspension, since)| {
                if now - since < self.termination_timeout {
                    true
                } else {
                    out.push(suspension);
                    false
                }
            });
            out
        };
        for suspension in expired {
            eprintln!(
                "[yore-skia] warning: a quit request went unanswered for {:.0} s; cancelled",
                self.termination_timeout
            );
            answer_termination(suspension, false);
        }
    }

    fn reply_terminate(&self, allow: bool) -> c_int {
        let pending = std::mem::take(&mut *self.terminations.borrow_mut());
        let answered = pending.len() as c_int;
        for (suspension, _) in pending {
            answer_termination(suspension, allow);
        }
        answered
    }

    fn lookup_window(&self, sdl_id: SDL_WindowID) -> Option<Rc<MetalHost>> {
        self.windows
            .borrow()
            .get(&sdl_id)
            .and_then(|weak| weak.upgrade())
    }

    fn single_window(&self) -> Option<Rc<MetalHost>> {
        let windows = self.windows.borrow();
        if windows.len() == 1 {
            windows.values().next().and_then(|w| w.upgrade())
        } else {
            None
        }
    }

    fn pump(&self) -> Result<(), String> {
        if resize_trace() {
            eprintln!("[native-resize] pump t={:.3}", trace_now_ms());
        }
        self.expire_resize();
        if !self.terminations.borrow().is_empty() {
            self.expire_terminations();
        }
        let mut e: SDL_Event = unsafe { std::mem::zeroed() };
        let mut held;
        loop {
            // While a window owes the frame of a size it was given, nothing
            // turns the run loop, from any caller and for any window: a turn
            // could apply the OS's next animation step to that window under
            // the frame being drawn for the one before
            // (`NativeSkiaGeometryChanged`: the layout thrown away, the hold
            // left to expire). Events SDL already queued are still taken.
            // The hold ends by its present, `ResizeGiveUp`, its timer or
            // `expire_resize` above.
            //
            // SDL's queue, drained either way: the idle wait stops counting
            // it as unread unless SDL queued more meanwhile (native_loop.rs).
            let sdl_seen = super::native_loop::sdl_generation();
            held = self.resize_waiting();
            let got = if held {
                unsafe {
                    SDL_PeepEvents(&mut e, 1, SDL_GETEVENT, SDL_EVENT_FIRST, SDL_EVENT_LAST) > 0
                }
            } else {
                unsafe { SDL_PollEvent(&mut e) }
            };
            if !got {
                super::native_loop::sdl_drained(sdl_seen);
                break;
            }
            let mut out = Event::new();
            let event_type = unsafe { e.event_type };
            out.values[1] = (unsafe { e.common.timestamp } as f64) / 1e6 + self.event_clock_offset;

            let mut target: Option<Rc<MetalHost>> = None;
            let win_id = event_window(&e);
            if win_id != 0 {
                let Some(found) = self.lookup_window(win_id) else {
                    continue;
                };
                out.values[15] = found.handle.get() as f64;
                target = Some(found);
            }

            match event_type {
                SDL_EVENT_GAMEPAD_ADDED => {
                    let which = unsafe { e.gdevice.which };
                    if self.gamepads.borrow().contains_key(&which) {
                        continue;
                    }
                    let pad = unsafe { SDL_OpenGamepad(which) };
                    if pad.is_null() {
                        continue;
                    }
                    let guid = unsafe { SDL_GetGamepadGUIDForID(which) };
                    let mut announces = super::pad_wake::announces_changes(&guid.data);
                    if announces {
                        // Announced only when every open GameController pad
                        // holds the handler; one it missed is polled.
                        let watched = super::native_loop::watch_controllers();
                        let announcing = 1 + self
                            .gamepads
                            .borrow()
                            .values()
                            .filter(|(_, announces)| *announces)
                            .count();
                        announces = super::pad_wake::covered(watched, announcing);
                    }
                    self.gamepads.borrow_mut().insert(which, (pad, announces));
                    out.values[0] = 22.0;
                    out.values[2] = which as f64;
                }
                SDL_EVENT_GAMEPAD_REMOVED => {
                    let which = unsafe { e.gdevice.which };
                    if let Some((pad, _)) = self.gamepads.borrow_mut().remove(&which) {
                        unsafe { SDL_CloseGamepad(pad) };
                    }
                    out.values[0] = 23.0;
                    out.values[2] = which as f64;
                }
                SDL_EVENT_GAMEPAD_BUTTON_DOWN | SDL_EVENT_GAMEPAD_BUTTON_UP => {
                    let gb = unsafe { e.gbutton };
                    out.values[0] = 24.0;
                    out.values[2] = gb.which as f64;
                    out.values[3] = gb.button as f64;
                    out.values[4] = if event_type == SDL_EVENT_GAMEPAD_BUTTON_DOWN {
                        1.0
                    } else {
                        0.0
                    };
                }
                SDL_EVENT_GAMEPAD_AXIS_MOTION => {
                    let ga = unsafe { e.gaxis };
                    out.values[0] = 25.0;
                    out.values[2] = ga.which as f64;
                    out.values[3] = ga.axis as f64;
                    out.values[4] = ga.value as f64;
                }
                SDL_EVENT_QUIT | SDL_EVENT_WINDOW_CLOSE_REQUESTED => {
                    out.values[0] = 1.0;
                }
                SDL_EVENT_MOUSE_MOTION => {
                    let m = unsafe { e.motion };
                    if let Some(t) = &target {
                        t.set_mouse_pos(m.x as f64, m.y as f64);
                    }
                    out.values[0] = 2.0;
                    out.values[2] = m.x as f64;
                    out.values[3] = m.y as f64;
                    out.values[5] = m.state as f64;
                    out.values[6] = m.xrel as f64;
                    out.values[7] = m.yrel as f64;
                }
                SDL_EVENT_MOUSE_BUTTON_DOWN | SDL_EVENT_MOUSE_BUTTON_UP => {
                    let b = unsafe { e.button };
                    if let Some(t) = &target {
                        t.set_mouse_pos(b.x as f64, b.y as f64);
                    }
                    out.values[0] = if event_type == SDL_EVENT_MOUSE_BUTTON_DOWN {
                        3.0
                    } else {
                        4.0
                    };
                    out.values[2] = b.x as f64;
                    out.values[3] = b.y as f64;
                    out.values[4] = b.button as f64;
                }
                // A finger on a touch screen (a trackpad's are not: SDL
                // reports those as the mouse and its wheel): app event 39,
                // [2..3] where it is in window points, [4] the phase (1 down,
                // 2 move, 3 up, 4 cancelled), [5] the finger, [6] pressure.
                SDL_EVENT_FINGER_DOWN
                | SDL_EVENT_FINGER_MOTION
                | SDL_EVENT_FINGER_UP
                | SDL_EVENT_FINGER_CANCELED => {
                    let f = unsafe { e.tfinger };
                    if unsafe { SDL_GetTouchDeviceType(f.touch_id) } != SDL_TOUCH_DEVICE_DIRECT {
                        continue;
                    }
                    let Some(t) = &target else {
                        continue;
                    };
                    let mut w: c_int = 0;
                    let mut h: c_int = 0;
                    if !unsafe { SDL_GetWindowSize(t.window.get(), &mut w, &mut h) } {
                        continue;
                    }
                    out.values[0] = 39.0;
                    out.values[2] = f.x as f64 * w as f64;
                    out.values[3] = f.y as f64 * h as f64;
                    out.values[4] = match event_type {
                        SDL_EVENT_FINGER_DOWN => 1.0,
                        SDL_EVENT_FINGER_MOTION => 2.0,
                        SDL_EVENT_FINGER_UP => 3.0,
                        _ => 4.0,
                    };
                    // The finger's id, kept exact in a double (UIKit's are
                    // object addresses, well under 2^53).
                    out.values[5] = (f.finger_id & ((1 << 53) - 1)) as f64;
                    out.values[6] = f.pressure as f64;
                }
                SDL_EVENT_MOUSE_WHEEL => {
                    let w = unsafe { e.wheel };
                    if let Some(t) = &target {
                        t.set_mouse_pos(w.mouse_x as f64, w.mouse_y as f64);
                    }
                    out.values[0] = 5.0;
                    out.values[2] = w.mouse_x as f64;
                    out.values[3] = w.mouse_y as f64;
                    out.values[10] = w.x as f64;
                    out.values[11] = w.y as f64;
                }
                SDL_EVENT_PINCH_UPDATE => {
                    let p = unsafe { e.pinch };
                    if target.is_none() {
                        let focus = unsafe { SDL_GetMouseFocus() };
                        if !focus.is_null() {
                            target = self.lookup_window(unsafe { SDL_GetWindowID(focus) });
                        }
                        if target.is_none() {
                            target = self.single_window();
                        }
                        let Some(found) = &target else {
                            continue;
                        };
                        out.values[15] = found.handle.get() as f64;
                    }
                    let Some(t) = target else {
                        continue;
                    };
                    let mut delta_y = 0.0_f64;
                    if !unsafe { yore_input_normalize_sdl_pinch(p.scale as f64, &mut delta_y) } {
                        continue;
                    }
                    let (mut mx, mut my, has_pos) = t.mouse_pos();
                    if !has_pos {
                        let mut fx: c_float = 0.0;
                        let mut fy: c_float = 0.0;
                        let win = t.window.get();
                        if unsafe { SDL_GetMouseFocus() } == win {
                            unsafe { SDL_GetMouseState(&mut fx, &mut fy) };
                            mx = fx as f64;
                            my = fy as f64;
                        } else {
                            let mut wx: c_int = 0;
                            let mut wy: c_int = 0;
                            if unsafe { SDL_GetWindowPosition(win, &mut wx, &mut wy) } {
                                unsafe { SDL_GetGlobalMouseState(&mut fx, &mut fy) };
                                mx = fx as f64 - wx as f64;
                                my = fy as f64 - wy as f64;
                            } else {
                                mx = 0.0;
                                my = 0.0;
                            }
                        }
                    }
                    out.values[0] = 5.0;
                    out.values[2] = mx;
                    out.values[3] = my;
                    out.values[10] = 0.0;
                    out.values[11] = delta_y;
                    out.values[14] = 1.0;
                }
                SDL_EVENT_KEY_DOWN | SDL_EVENT_KEY_UP => {
                    let k = unsafe { e.key };
                    if self.system_requests && self.taken_by_menu(&k) {
                        continue;
                    }
                    let mut modifiers: u32 = 0;
                    require(
                        unsafe { yore_input_normalize_sdl_modifiers(k.mod_, &mut modifiers) },
                        "unsupported SDL modifiers",
                    )?;
                    out.values[0] = if event_type == SDL_EVENT_KEY_DOWN {
                        6.0
                    } else {
                        7.0
                    };
                    out.values[6] = k.key as f64;
                    out.values[7] = k.scancode as f64;
                    out.values[8] = modifiers as f64;
                    out.values[13] = k.raw as f64;
                    out.values[14] = u32::from(yore_input_sdl_key_location(k.scancode)) as f64;
                    out.values[9] = if k.repeat { 1.0 } else { 0.0 };
                    let name_ptr = unsafe { SDL_GetKeyName(k.key) };
                    if !name_ptr.is_null() {
                        out.text = unsafe { CStr::from_ptr(name_ptr) }.to_bytes().to_vec();
                    }
                }
                SDL_EVENT_TEXT_INPUT => {
                    let t = unsafe { e.text };
                    out.values[0] = 8.0;
                    if !t.text.is_null() {
                        out.text = unsafe { CStr::from_ptr(t.text) }.to_bytes().to_vec();
                    }
                }
                SDL_EVENT_DROP_BEGIN
                | SDL_EVENT_DROP_POSITION
                | SDL_EVENT_DROP_FILE
                | SDL_EVENT_DROP_COMPLETE => {
                    let d = unsafe { e.drop };
                    if d.window_id == 0 && self.system_requests {
                        if event_type != SDL_EVENT_DROP_FILE || d.data.is_null() {
                            continue;
                        }
                        let bytes = unsafe { CStr::from_ptr(d.data) }.to_bytes();
                        if bytes.is_empty() {
                            continue;
                        }
                        out.values[0] = if bytes[0] == b'/' { 35.0 } else { 36.0 };
                        out.text = bytes.to_vec();
                    } else {
                        out.values[0] = match event_type {
                            SDL_EVENT_DROP_BEGIN => 13.0,
                            SDL_EVENT_DROP_POSITION => 14.0,
                            SDL_EVENT_DROP_FILE => 15.0,
                            _ => 16.0,
                        };
                        out.values[2] = d.x as f64;
                        out.values[3] = d.y as f64;
                        if event_type == SDL_EVENT_DROP_FILE && !d.data.is_null() {
                            out.text = unsafe { CStr::from_ptr(d.data) }.to_bytes().to_vec();
                        }
                    }
                }
                SDL_EVENT_TEXT_EDITING => {
                    let ed = unsafe { e.edit };
                    out.values[0] = 9.0;
                    if !ed.text.is_null() {
                        out.text = unsafe { CStr::from_ptr(ed.text) }.to_bytes().to_vec();
                    }
                    out.values[13] = ed.start as f64;
                    out.values[14] = ed.length as f64;
                }
                SDL_EVENT_WINDOW_FOCUS_LOST => out.values[0] = 10.0,
                SDL_EVENT_WINDOW_FOCUS_GAINED => out.values[0] = 11.0,
                SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED | SDL_EVENT_WINDOW_RESIZED => {
                    out.values[0] = 12.0;
                }
                SDL_EVENT_WINDOW_MOVED => {
                    let w = unsafe { e.window };
                    out.values[0] = 28.0;
                    out.values[2] = w.data1 as f64;
                    out.values[3] = w.data2 as f64;
                }
                SDL_EVENT_WINDOW_MINIMIZED => out.values[0] = 29.0,
                SDL_EVENT_WINDOW_MAXIMIZED => out.values[0] = 30.0,
                SDL_EVENT_WINDOW_RESTORED => out.values[0] = 31.0,
                SDL_EVENT_WINDOW_SHOWN => out.values[0] = 32.0,
                SDL_EVENT_WINDOW_HIDDEN => out.values[0] = 33.0,
                SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED => out.values[0] = 34.0,
                _ => continue,
            }

            out.values[12] = out.text.len() as f64;
            if out.values[0] >= 2.0 && out.values[0] <= 5.0 {
                let mut modifiers: u32 = 0;
                require(
                    unsafe {
                        yore_input_normalize_sdl_modifiers(SDL_GetModState(), &mut modifiers)
                    },
                    "unsupported SDL pointer modifiers",
                )?;
                out.values[8] = modifiers as f64;
            }
            self.push_event(out)?;
        }
        // SDL's pump took everything in AppKit's queue too, unless a held
        // resize kept it from turning the run loop: then AppKit's head event
        // is still the one the idle wait reported.
        if !held {
            super::native_loop::appkit_drained();
        }
        self.menu_taken.borrow_mut().clear();
        Ok(())
    }
}

impl Drop for MetalApp {
    fn drop(&mut self) {
        autoreleasepool(|_| {
            self.release_all_resizes();
            self.reply_terminate(true);
            for (_, (pad, _)) in self.gamepads.get_mut().drain() {
                unsafe { SDL_CloseGamepad(pad) };
            }
            let cursors = self.cursors.get_mut();
            if self.initialized.get()
                && (!cursors.image_cursor.is_null() || !cursors.system_cursors.is_empty())
            {
                unsafe { SDL_SetCursor(SDL_GetDefaultCursor()) };
            }
            if !cursors.image_cursor.is_null() {
                unsafe { SDL_DestroyCursor(cursors.image_cursor) };
                cursors.image_cursor = ptr::null_mut();
            }
            if !cursors.image_surface.is_null() {
                unsafe { SDL_DestroySurface(cursors.image_surface) };
                cursors.image_surface = ptr::null_mut();
            }
            for (_, cursor) in cursors.system_cursors.drain() {
                unsafe { SDL_DestroyCursor(cursor) };
            }
            self.gpu.get_mut().pending.clear();
            let ctx = self.context.replace(ptr::null_mut());
            if !ctx.is_null() {
                unsafe { yore_skia_mtl_context_destroy(ctx) };
            }
            if self.initialized.replace(false) {
                // SDL_Quit drops every event watch, the idle wait's too.
                super::native_loop::sdl_quitting();
                unsafe {
                    SDL_RemoveEventWatch(
                        Some(resize_watch_cb),
                        ptr::from_mut(self).cast::<c_void>(),
                    );
                    SDL_Quit();
                }
            }
        });
    }
}

fn event_window(e: &SDL_Event) -> SDL_WindowID {
    unsafe {
        match e.event_type {
            SDL_EVENT_MOUSE_MOTION => e.motion.window_id,
            SDL_EVENT_MOUSE_BUTTON_DOWN | SDL_EVENT_MOUSE_BUTTON_UP => e.button.window_id,
            SDL_EVENT_MOUSE_WHEEL => e.wheel.window_id,
            SDL_EVENT_FINGER_DOWN
            | SDL_EVENT_FINGER_MOTION
            | SDL_EVENT_FINGER_UP
            | SDL_EVENT_FINGER_CANCELED => e.tfinger.window_id,
            SDL_EVENT_PINCH_BEGIN | SDL_EVENT_PINCH_UPDATE | SDL_EVENT_PINCH_END => {
                e.pinch.window_id
            }
            SDL_EVENT_KEY_DOWN | SDL_EVENT_KEY_UP => e.key.window_id,
            SDL_EVENT_TEXT_INPUT => e.text.window_id,
            SDL_EVENT_TEXT_EDITING => e.edit.window_id,
            SDL_EVENT_DROP_BEGIN
            | SDL_EVENT_DROP_POSITION
            | SDL_EVENT_DROP_FILE
            | SDL_EVENT_DROP_COMPLETE => e.drop.window_id,
            t if (SDL_EVENT_WINDOW_FIRST..=SDL_EVENT_WINDOW_LAST).contains(&t) => {
                e.window.window_id
            }
            _ => 0,
        }
    }
}

// ---------------------------------------------------------------------------
// MetalHost & FrameCtx
// ---------------------------------------------------------------------------

#[derive(Copy, Clone)]
struct HitRegion {
    rect: SDL_FRect,
    kind: SDL_HitTestResult,
}

struct HostState {
    output_texture: Option<Retained<AnyObject>>,
    output_surface: *mut c_void, // owned SkSurface* (released via yore_skia_surface_unref)
    output: u32,
    output_revision: u32,
    output_complete: bool,
    skipped_presents: u32,
    dropped_presents: u32,
    test_fail_acquire: bool,
    test_drop_drawables: u32,
    test_readback: Option<Retained<AnyObject>>,
    test_readback_command: Option<Retained<AnyObject>>,
    test_readback_width: usize,
    test_readback_height: usize,
    pending: Vec<Presented>,
    timings: VecDeque<Arc<Timing>>,
    revision: u32,
    active: u32,
    submitted: u32,
    completed: u32,
    width: c_int,
    height: c_int,
    logical_width: c_int,
    logical_height: c_int,
    last_mouse_x: f64,
    last_mouse_y: f64,
    has_mouse_pos: bool,
    fail_initial_poll: bool,
    last_presented: f64,
    last_presented_frame: u32,
    shown_frame: ShownFrame,
    gpu_latency_ms: f64,
    /// When the newest frame was committed (ms, media clock; 0 before the
    /// first): the window's own frame for a vsync is drawn once
    /// (`ys_window_frame`).
    last_commit_ms: f64,
}

impl Default for HostState {
    fn default() -> Self {
        Self {
            output_texture: None,
            output_surface: ptr::null_mut(),
            output: 0,
            output_revision: 0,
            output_complete: false,
            skipped_presents: 0,
            dropped_presents: 0,
            test_fail_acquire: false,
            test_drop_drawables: 0,
            test_readback: None,
            test_readback_command: None,
            test_readback_width: 0,
            test_readback_height: 0,
            pending: Vec::with_capacity(2),
            timings: VecDeque::new(),
            revision: 1,
            active: 0,
            submitted: 0,
            completed: 0,
            width: 0,
            height: 0,
            logical_width: 0,
            logical_height: 0,
            last_mouse_x: 0.0,
            last_mouse_y: 0.0,
            has_mouse_pos: false,
            fail_initial_poll: false,
            last_presented: 0.0,
            last_presented_frame: 0,
            shown_frame: ShownFrame::default(),
            gpu_latency_ms: 0.0,
            last_commit_ms: 0.0,
        }
    }
}

pub(crate) struct MetalHost {
    app: Rc<MetalApp>,
    handle: Cell<u32>,
    window: Cell<*mut SDL_Window>,
    view: Cell<SDL_MetalView>,
    file_drag: Cell<u32>,
    file_promises: Cell<u32>,
    print_handle: Cell<u32>,
    text_accessibility: Cell<u32>,
    /// The traits word the active text input was last started with
    /// (`ys_host_text_input`), or 0 while it is stopped.
    text_input_traits: Cell<c_int>,
    accessibility_tree: Cell<u32>,
    layer: RefCell<Option<Retained<AnyObject>>>,
    output_mode: bool,
    test_hooks: bool,
    sdl_id: Cell<SDL_WindowID>,
    parent_host: RefCell<Option<Weak<MetalHost>>>,
    children: RefCell<Vec<Weak<MetalHost>>>,
    closed: Cell<bool>,
    /// The animation of its frame AppKit is running for `animate_frame`
    /// (its serial), or 0.
    animation: Cell<u64>,
    /// When it was asked to minimize or hide (`media_time`), or 0 once
    /// shown or restored. SDL calls it minimized only when the Dock's
    /// animation ends (about 0.6 s later); until then this says it draws no
    /// frame. It lapses after `PARK_SECONDS`, from then on the window's own
    /// flags say: the Dock can give the window back without asking us, and
    /// macOS can refuse a minimize outright.
    parked_at: Cell<f64>,
    hit_regions: RefCell<Vec<HitRegion>>,
    state: RefCell<HostState>,
    /// Its display link (`native_loop.rs`, retained), made on the first
    /// `ys_window_frame_rate`; null until then, or when the view has none.
    frame_link: Cell<*mut AnyObject>,
    /// What the link was last asked (`ys_window_frame_rate`'s level), and
    /// the screen rate its range was set for (Hz): the range follows the
    /// window to a screen of another rate (`follow_screen_rate`).
    frame_link_level: Cell<c_int>,
    frame_link_hz: Cell<f64>,
    /// Test hooks only: a screen rate (Hz) to use instead of the screen's.
    test_screen_hz: Cell<f64>,
}

impl MetalHost {
    pub(crate) fn device_registry_id(&self) -> u64 {
        unsafe { msg_send![&*self.app.device, registryID] }
    }

    fn set_mouse_pos(&self, x: f64, y: f64) {
        let mut st = self.state.borrow_mut();
        st.last_mouse_x = x;
        st.last_mouse_y = y;
        st.has_mouse_pos = true;
    }

    fn mouse_pos(&self) -> (f64, f64, bool) {
        let st = self.state.borrow();
        (st.last_mouse_x, st.last_mouse_y, st.has_mouse_pos)
    }

    fn hit_test(&self, x: f32, y: f32) -> SDL_HitTestResult {
        for region in self.hit_regions.borrow().iter() {
            let r = region.rect;
            if x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h {
                return region.kind;
            }
        }
        SDL_HITTEST_NORMAL
    }

    fn flush_surface(&self, sk_surface: *mut c_void) {
        autoreleasepool(|_| {
            let ctx = self.app.context.get();
            if !ctx.is_null() {
                unsafe { yore_skia_mtl_context_flush_surface(ctx, sk_surface) };
            }
        });
    }

    fn hold_resize_to(self: &Rc<Self>, w: c_int, h: c_int, limit: f64) {
        let parked_at = self.parked_at.get();
        if self.closed.get() || (parked_at > 0.0 && media_time() - parked_at < PARK_SECONDS) {
            return;
        }
        {
            let st = self.state.borrow();
            if w == st.logical_width && h == st.logical_height {
                return;
            }
        }
        let flags = unsafe { SDL_GetWindowFlags(self.window.get()) };
        if (flags & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) != 0 {
            return;
        }
        self.app.hold_resize(self, limit);
    }

    fn geometry(&self) -> Result<(), String> {
        require(!self.closed.get(), "window closed")?;
        self.app.expire_resize();
        let mut w: c_int = 0;
        let mut h: c_int = 0;
        let mut lw: c_int = 0;
        let mut lh: c_int = 0;
        let win = self.window.get();
        require(
            unsafe { SDL_GetWindowSizeInPixels(win, &mut w, &mut h) },
            sdl_error(),
        )?;
        require(
            unsafe { SDL_GetWindowSize(win, &mut lw, &mut lh) },
            sdl_error(),
        )?;
        let changed = {
            let mut st = self.state.borrow_mut();
            if w != st.width || h != st.height || lw != st.logical_width || lh != st.logical_height
            {
                st.width = w;
                st.height = h;
                st.logical_width = lw;
                st.logical_height = lh;
                st.revision += 1;
                Some(st.revision)
            } else {
                None
            }
        };
        if let Some(rev) = changed
            && let Some(layer) = self.layer.borrow().as_ref()
        {
            unsafe {
                let _: () = msg_send![
                    &**layer,
                    setDrawableSize: NSSize { width: w as f64, height: h as f64 }
                ];
                if resize_trace() {
                    let bounds: NSRect = msg_send![&**layer, bounds];
                    let scale: f64 = msg_send![&**layer, contentsScale];
                    eprintln!(
                        "[native-resize] geometry t={:.3} rev={} px={}x{} layer={:.0}x{:.0}",
                        trace_now_ms(),
                        rev,
                        w,
                        h,
                        bounds.size.width * scale,
                        bounds.size.height * scale
                    );
                    let block = RcBlock::new(move || {
                        eprintln!(
                            "[native-resize] committed t={:.3} rev={}",
                            trace_now_ms(),
                            rev
                        );
                    });
                    let _: () = msg_send![class!(CATransaction), setCompletionBlock: &*block];
                }
            }
        }
        Ok(())
    }

    fn poll(&self) -> Result<(), String> {
        {
            let mut st = self.state.borrow_mut();
            if std::mem::replace(&mut st.fail_initial_poll, false) {
                return Err("injected initial poll failure".to_string());
            }
        }
        self.geometry()?;
        {
            let mut st = self.state.borrow_mut();
            let mut idx = 0;
            while idx < st.pending.len() {
                let status: usize = unsafe { msg_send![&*st.pending[idx].command, status] };
                require(
                    status != MTL_COMMAND_BUFFER_STATUS_ERROR,
                    "GPU command failed",
                )?;
                if status == MTL_COMMAND_BUFFER_STATUS_COMPLETED {
                    let gpu_end: f64 = unsafe { msg_send![&*st.pending[idx].command, GPUEndTime] };
                    st.gpu_latency_ms = (gpu_end - st.pending[idx].submitted_media) * 1000.0;
                    st.completed += 1;
                    st.pending.remove(idx);
                } else {
                    idx += 1;
                }
            }
        }
        self.app.measure_gpu();
        self.collect_presented();
        // Not while a window owes a held frame (`MetalApp::pump`).
        self.app.pump()?;
        Ok(())
    }

    /// Takes the presents Metal has reported since the last call: the
    /// newest shown (`last_presented`, `shown_frame`) and those that never
    /// reached the screen (`dropped_presents`).
    fn collect_presented(&self) {
        let mut st = self.state.borrow_mut();
        let mut idx = 0;
        while idx < st.timings.len() {
            if st.timings[idx].reported.load(Ordering::Acquire) {
                let timing = st.timings.remove(idx).expect("timing in range");
                let when = f64::from_bits(timing.presented_bits.load(Ordering::Relaxed));
                if when == 0.0 {
                    st.dropped_presents += 1;
                } else if when >= st.last_presented {
                    st.last_presented = when;
                    st.last_presented_frame = timing.frame;
                    let before = st.shown_frame.shown;
                    st.shown_frame = ShownFrame {
                        committed: f64::from_bits(timing.committed_bits.load(Ordering::Relaxed)),
                        tick_vsync: timing.tick_vsync,
                        shown: when,
                        before,
                    };
                }
            } else {
                idx += 1;
            }
        }
    }

    fn set_parent_host(self: &Rc<Self>, parent: Option<&Rc<MetalHost>>) {
        if let Some(prev) = self
            .parent_host
            .borrow_mut()
            .take()
            .and_then(|w| w.upgrade())
        {
            prev.children
                .borrow_mut()
                .retain(|w| w.upgrade().map(|c| !Rc::ptr_eq(&c, self)).unwrap_or(false));
        }
        if let Some(p) = parent {
            *self.parent_host.borrow_mut() = Some(Rc::downgrade(p));
            p.children.borrow_mut().push(Rc::downgrade(self));
        }
    }

    fn native_window(&self) -> Result<*mut AnyObject, String> {
        let win = self.window.get();
        require(!win.is_null(), "native window unavailable")?;
        let ns_win = unsafe {
            SDL_GetPointerProperty(
                SDL_GetWindowProperties(win),
                NATIVE_WINDOW_POINTER.as_ptr(),
                ptr::null_mut(),
            )
            .cast::<AnyObject>()
        };
        require(!ns_win.is_null(), "native window unavailable")?;
        Ok(ns_win)
    }

    fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        autoreleasepool(|_| {
            self.app.forget_resize(self);
            unsafe {
                super::native_loop::drop_frame_link(self.frame_link.replace(ptr::null_mut()))
            };
            let children: Vec<Rc<MetalHost>> = self
                .children
                .borrow_mut()
                .drain(..)
                .filter_map(|w| w.upgrade())
                .collect();
            for child in children {
                close_child(&child);
            }
            if let Some(parent) = self
                .parent_host
                .borrow_mut()
                .take()
                .and_then(|w| w.upgrade())
            {
                parent.children.borrow_mut().retain(|w| {
                    w.upgrade()
                        .map(|c| !ptr::eq(Rc::as_ptr(&c), self))
                        .unwrap_or(false)
                });
            }
            let sdl_id = self.sdl_id.replace(0);
            if sdl_id != 0 {
                self.app.windows.borrow_mut().remove(&sdl_id);
            }
            let h = self.handle.get();
            if h != 0 {
                self.app.purge_window_events(h);
                unsafe { yore_skia_host_detach_ctx(h) };
            }
            let ax_tree = self.accessibility_tree.replace(0);
            if ax_tree != 0 {
                accessibility_tree::yore_ax_tree_detach(ax_tree);
            }
            let text_ax = self.text_accessibility.replace(0);
            if text_ax != 0 {
                text_accessibility::yore_text_ax_detach(text_ax);
            }
            let fd = self.file_drag.replace(0);
            if fd != 0 {
                file_drag::yore_file_drag_detach(fd);
            }
            let fp = self.file_promises.replace(0);
            if fp != 0 {
                file_receive::yore_file_receive_detach(fp);
            }
            let pr = self.print_handle.replace(0);
            if pr != 0 {
                print::yore_print_detach(pr);
            }
            let pending = std::mem::take(&mut self.state.borrow_mut().pending);
            for p in pending {
                unsafe {
                    let _: () = msg_send![&*p.command, waitUntilCompleted];
                }
            }
            let output_surface = {
                let mut st = self.state.borrow_mut();
                let s = st.output_surface;
                st.output_surface = ptr::null_mut();
                st.output_texture = None;
                s
            };
            if !output_surface.is_null() {
                unsafe { yore_skia_surface_unref(output_surface) };
            }
            let ctx = self.app.context.get();
            if !ctx.is_null() {
                unsafe { yore_skia_mtl_context_flush_sync(ctx) };
            }
            *self.layer.borrow_mut() = None;
            let view = self.view.replace(ptr::null_mut());
            if !view.is_null() {
                unsafe { SDL_Metal_DestroyView(view) };
            }
            let win = self.window.replace(ptr::null_mut());
            if !win.is_null() {
                unsafe { SDL_DestroyWindow(win) };
            }
        });
    }
}

impl Drop for MetalHost {
    fn drop(&mut self) {
        self.close();
    }
}

fn close_child(child: &Rc<MetalHost>) {
    *child.parent_host.borrow_mut() = None;
    let h = child.handle.get();
    // Keep `child` alive through `close()` and erase its handle from C++ table.
    child.close();
    if h != 0 {
        unsafe { yore_skia_handle_erase(h) };
    }
}

struct FrameCtx {
    host: Rc<MetalHost>,
    drawable: RefCell<Option<Retained<AnyObject>>>,
    marker: RefCell<Option<Retained<AnyObject>>>,
    revision: u32,
    handle_id: Cell<u32>,
}

unsafe extern "C" fn frame_on_end(ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        autoreleasepool(|_| {
            let f = unsafe { &*ctx.cast::<FrameCtx>() };
            *f.drawable.borrow_mut() = None;
            *f.marker.borrow_mut() = None;
            let id = f.handle_id.get();
            let mut st = f.host.state.borrow_mut();
            if st.active == id {
                st.active = 0;
            }
        });
    }));
}

unsafe extern "C" fn frame_on_drop(ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ctx.is_null() {
            autoreleasepool(|_| unsafe {
                drop(Box::from_raw(ctx.cast::<FrameCtx>()));
            });
        }
    }));
}

unsafe extern "C" fn drop_metal_app(ptr: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            unsafe { drop(Rc::from_raw(ptr.cast::<MetalApp>())) };
        }
    }));
}

unsafe extern "C" fn drop_metal_host(ptr: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !ptr.is_null() {
            unsafe { drop(Rc::from_raw(ptr.cast::<MetalHost>())) };
        }
    }));
}

unsafe extern "C" fn flush_metal_host(rust_host: *mut c_void, sk_surface: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !rust_host.is_null() {
            unsafe { (&*rust_host.cast::<MetalHost>()).flush_surface(sk_surface) };
        }
    }));
}

// ---------------------------------------------------------------------------
// Handle lookup helpers
// ---------------------------------------------------------------------------

fn get_app(h: u32) -> Result<Rc<MetalApp>, String> {
    let ptr = unsafe { yore_skia_foreign_get(h, TAG_METAL_APP) };
    if ptr.is_null() {
        return Err(last_error_already_set());
    }
    let app = unsafe {
        let rc = Rc::from_raw(ptr.cast::<MetalApp>());
        let cloned = Rc::clone(&rc);
        let _ = Rc::into_raw(rc);
        cloned
    };
    Ok(app)
}

fn get_host(h: u32) -> Result<Rc<MetalHost>, String> {
    let ptr = unsafe { yore_skia_host_get(h) };
    if ptr.is_null() {
        return Err(last_error_already_set());
    }
    let host = unsafe {
        let rc = Rc::from_raw(ptr.cast::<MetalHost>());
        let cloned = Rc::clone(&rc);
        let _ = Rc::into_raw(rc);
        cloned
    };
    Ok(host)
}

// ---------------------------------------------------------------------------
// App & Window creation
// ---------------------------------------------------------------------------

fn make_app(
    fail_stage: c_int,
    gpu_time: bool,
    system_requests: bool,
) -> Result<Rc<MetalApp>, String> {
    let has_live = LIVE_APP.with(|cell| cell.borrow().upgrade().is_some());
    require(!has_live, "one SDL app per process")?;

    require(
        unsafe {
            SDL_SetHintWithPriority(
                SDL_HINT_KEYCODE_OPTIONS.as_ptr(),
                c"none".as_ptr(),
                SDL_HINT_OVERRIDE,
            )
        },
        sdl_error(),
    )?;
    // A trackpad fling keeps scrolling after the fingers lift, as in every
    // other Mac app: AppKit sends those momentum wheel events only when
    // AppleMomentumScrollSupported is on, and SDL turns it off unless this
    // hint says otherwise. It is read once, at SDL_Init. Default priority, so
    // `SDL_MAC_SCROLL_MOMENTUM=0` in the environment still turns it off.
    require(
        unsafe {
            SDL_SetHintWithPriority(
                SDL_HINT_MAC_SCROLL_MOMENTUM.as_ptr(),
                c"1".as_ptr(),
                SDL_HINT_DEFAULT,
            )
        },
        sdl_error(),
    )?;
    // A touch screen's fingers arrive as touches (app event 39), which the
    // shared input policy turns into presses and pans; SDL's own mouse made
    // from the first finger would press twice.
    #[cfg(target_os = "ios")]
    require(
        unsafe {
            SDL_SetHintWithPriority(
                SDL_HINT_TOUCH_MOUSE_EVENTS.as_ptr(),
                c"0".as_ptr(),
                SDL_HINT_OVERRIDE,
            )
        },
        sdl_error(),
    )?;
    require(
        unsafe { SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD) },
        sdl_error(),
    )?;

    // Guard so if creation fails below, SDL_Quit() runs.
    struct SdlInitGuard(bool);
    impl Drop for SdlInitGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { SDL_Quit() };
            }
        }
    }
    let mut sdl_guard = SdlInitGuard(true);

    let mut termination_timeout = 60.0_f64;
    if let Ok(val) = std::env::var("YORE_NATIVE_QUIT_TIMEOUT_MS")
        && let Ok(ms) = val.trim().parse::<f64>()
        && ms > 0.0
    {
        termination_timeout = ms / 1000.0;
    }
    if system_requests {
        install_quit_events();
    }
    require(fail_stage != 1, "injected SDL initialization failure")?;

    let device_raw = unsafe { MTLCreateSystemDefaultDevice() };
    let device =
        unsafe { Retained::from_raw(device_raw) }.ok_or_else(|| "Metal unavailable".to_string())?;
    let queue_raw: *mut AnyObject = unsafe { msg_send![&*device, newCommandQueue] };
    let queue =
        unsafe { Retained::from_raw(queue_raw) }.ok_or_else(|| "Metal unavailable".to_string())?;

    let spans = Arc::new(GpuSpanLog::new());
    let skia_queue = if gpu_time {
        Some(create_timed_command_queue(
            queue.clone(),
            Arc::clone(&spans),
        ))
    } else {
        None
    };

    let skia_queue_ptr: *const c_void = match &skia_queue {
        Some(sq) => (&**sq as *const AnyObject).cast(),
        None => (&*queue as *const AnyObject).cast(),
    };
    warm_programs((&*device as *const AnyObject).cast());
    let program_cache = program_cache_path();
    let ctx = unsafe {
        yore_skia_mtl_context_create(
            (&*device as *const AnyObject).cast(),
            skia_queue_ptr,
            program_cache
                .as_ref()
                .map_or(ptr::null(), |path| path.as_ptr()),
        )
    };
    if ctx.is_null() {
        return Err(last_error_already_set());
    }

    // Wrap ctx in a guard in case fail_stage == 3 fails right after.
    struct CtxGuard(*mut c_void);
    impl Drop for CtxGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { yore_skia_mtl_context_destroy(self.0) };
            }
        }
    }
    let mut ctx_guard = CtxGuard(ctx);

    require(fail_stage != 3, "injected Metal initialization failure")?;

    let event_clock_offset = media_time() * 1000.0 - (unsafe { SDL_GetTicksNS() } as f64) / 1e6;
    let raw_ctx = ctx_guard.0;
    ctx_guard.0 = ptr::null_mut();
    sdl_guard.0 = false;

    let app = Rc::new(MetalApp {
        initialized: Cell::new(true),
        resize: RefCell::new(ResizeState::default()),
        fail_stage,
        test_hooks: fail_stage == 5,
        device,
        queue,
        _skia_queue: skia_queue,
        gpu_time,
        spans,
        gpu: RefCell::new(GpuState::default()),
        context: Cell::new(raw_ctx),
        events: RefCell::new(VecDeque::new()),
        gamepads: RefCell::new(HashMap::new()),
        cursors: RefCell::new(CursorState::default()),
        windows: RefCell::new(HashMap::new()),
        event_clock_offset,
        system_requests,
        terminations: RefCell::new(Vec::new()),
        termination_timeout,
        menu_taken: RefCell::new(Vec::new()),
    });
    LIVE_APP.with(|cell| *cell.borrow_mut() = Rc::downgrade(&app));
    require(
        unsafe { SDL_AddEventWatch(Some(resize_watch_cb), Rc::as_ptr(&app) as *mut c_void) },
        sdl_error(),
    )?;
    Ok(app)
}

extern "C" fn drop_emit_cb(
    kind: c_int,
    x: f64,
    y: f64,
    token: u64,
    text: *const u8,
    text_len: usize,
    ctx: *mut c_void,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        let host = unsafe { &*ctx.cast::<MetalHost>() };
        let mut event = Event::new();
        event.values[0] = kind as f64;
        event.values[2] = x;
        event.values[3] = y;
        event.values[4] = token as f64;
        event.values[15] = host.handle.get() as f64;
        if !text.is_null() && text_len > 0 {
            event.text = unsafe { std::slice::from_raw_parts(text, text_len) }.to_vec();
        }
        event.values[12] = event.text.len() as f64;
        if let Err(err) = host.app.push_event(event) {
            eprintln!("[yore-skia] warning: a file drop could not be queued ({err})");
        }
    }));
}

extern "C" fn text_ax_action_cb(
    token: u64,
    revision: u64,
    kind: c_int,
    start: usize,
    length: usize,
    text: *const u8,
    text_len: usize,
    ctx: *mut c_void,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        let host = unsafe { &*ctx.cast::<MetalHost>() };
        let mut event = Event::new();
        event.values[0] = (16 + kind) as f64;
        event.values[1] = token as f64;
        event.values[2] = revision as f64;
        event.values[3] = start as f64;
        event.values[4] = (start + length) as f64;
        event.values[15] = host.handle.get() as f64;
        if !text.is_null() && text_len > 0 {
            event.text = unsafe { std::slice::from_raw_parts(text, text_len) }.to_vec();
        }
        if let Err(err) = host.app.push_event(event) {
            eprintln!(
                "[yore-skia] warning: a text accessibility action could not be queued ({err})"
            );
        }
    }));
}

extern "C" fn ax_tree_action_cb(kind: c_int, root: u64, widget: u64, ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if ctx.is_null() {
            return;
        }
        let host = unsafe { &*ctx.cast::<MetalHost>() };
        let mut event = Event::new();
        event.values[0] = (20 + kind) as f64;
        event.values[1] = root as f64;
        event.values[2] = widget as f64;
        event.values[15] = host.handle.get() as f64;
        if let Err(err) = host.app.push_event(event) {
            eprintln!("[yore-skia] warning: an accessibility action could not be queued ({err})");
        }
    }));
}

#[allow(clippy::too_many_arguments)]
fn make_window(
    app: &Rc<MetalApp>,
    w: c_int,
    h: c_int,
    flags: c_int,
    parent: Option<&Rc<MetalHost>>,
    offset_x: c_int,
    offset_y: c_int,
    output_mode: bool,
) -> Result<u32, String> {
    require(w > 0 && h > 0, "invalid window dimensions")?;
    require((flags & !0x3f) == 0, "unknown window flags")?;
    let popup = (flags & (WINDOW_POPUP_MENU | WINDOW_TOOLTIP)) != 0;
    require(
        (flags & WINDOW_POPUP_MENU) == 0 || (flags & WINDOW_TOOLTIP) == 0,
        "a window is a menu or a tooltip",
    )?;
    require(!popup || parent.is_some(), "a popup window needs a parent")?;

    let host = Rc::new(MetalHost {
        app: Rc::clone(app),
        handle: Cell::new(0),
        window: Cell::new(ptr::null_mut()),
        view: Cell::new(ptr::null_mut()),
        file_drag: Cell::new(0),
        file_promises: Cell::new(0),
        print_handle: Cell::new(0),
        text_accessibility: Cell::new(0),
        text_input_traits: Cell::new(0),
        accessibility_tree: Cell::new(0),
        layer: RefCell::new(None),
        output_mode,
        test_hooks: app.test_hooks,
        sdl_id: Cell::new(0),
        parent_host: RefCell::new(None),
        children: RefCell::new(Vec::new()),
        closed: Cell::new(false),
        animation: Cell::new(0),
        parked_at: Cell::new(0.0),
        hit_regions: RefCell::new(Vec::new()),
        frame_link: Cell::new(ptr::null_mut()),
        frame_link_level: Cell::new(0),
        frame_link_hz: Cell::new(0.0),
        test_screen_hz: Cell::new(0.0),
        state: RefCell::new(HostState {
            fail_initial_poll: app.fail_stage == 4,
            ..HostState::default()
        }),
    });

    let mut sdl_flags = SDL_WINDOW_METAL | SDL_WINDOW_HIGH_PIXEL_DENSITY;
    if (flags & WINDOW_BORDERLESS) != 0 {
        sdl_flags |= SDL_WINDOW_BORDERLESS;
    }
    if (flags & WINDOW_RESIZABLE) != 0 {
        sdl_flags |= SDL_WINDOW_RESIZABLE;
    }
    if (flags & WINDOW_UTILITY) != 0 {
        sdl_flags |= SDL_WINDOW_UTILITY;
    }
    if (flags & WINDOW_POPUP_MENU) != 0 {
        sdl_flags |= SDL_WINDOW_POPUP_MENU;
    }
    if (flags & WINDOW_TOOLTIP) != 0 {
        sdl_flags |= SDL_WINDOW_TOOLTIP;
    }
    if (flags & WINDOW_HIDDEN) != 0 {
        sdl_flags |= SDL_WINDOW_HIDDEN;
    }

    let win = if popup {
        let p_win = parent.unwrap().window.get();
        unsafe { SDL_CreatePopupWindow(p_win, offset_x, offset_y, w, h, sdl_flags) }
    } else {
        unsafe { SDL_CreateWindow(c"Yore".as_ptr(), w, h, sdl_flags) }
    };
    host.window.set(win);
    require(!win.is_null(), sdl_error())?;

    if let Some(p) = parent
        && !popup
    {
        require(
            unsafe { SDL_SetWindowParent(win, p.window.get()) },
            sdl_error(),
        )?;
    }
    host.set_parent_host(parent);
    require(
        app.fail_stage != 2,
        "injected window initialization failure",
    )?;

    let view = unsafe { SDL_Metal_CreateView(win) };
    host.view.set(view);
    require(!view.is_null(), sdl_error())?;

    let native_win = host.native_window()?;
    // The AppKit peers attach to the window's content view; the iOS ones
    // (`crate::ios`) take nothing.
    #[cfg(target_os = "macos")]
    let content_view: *mut AnyObject = unsafe { msg_send![native_win, contentView] };
    #[cfg(target_os = "ios")]
    let content_view: *mut AnyObject = ptr::null_mut();
    let owner_ptr = Rc::as_ptr(&host) as *mut c_void;

    host.file_drag
        .set(file_drag::yore_file_drag_create(content_view.cast()));
    host.print_handle
        .set(print::yore_print_create(native_win.cast()));
    host.file_promises
        .set(file_receive::yore_file_receive_create(
            content_view.cast(),
            Some(drop_emit_cb),
            owner_ptr,
        ));
    let text_ax = text_accessibility::yore_text_ax_create(
        content_view.cast(),
        Some(text_ax_action_cb),
        owner_ptr,
    );
    host.text_accessibility.set(text_ax);
    host.accessibility_tree
        .set(accessibility_tree::yore_ax_tree_create(
            content_view.cast(),
            text_ax,
            Some(ax_tree_action_cb),
            owner_ptr,
        ));

    let layer_raw = unsafe { SDL_Metal_GetLayer(view).cast::<AnyObject>() };
    let layer = unsafe { Retained::retain(layer_raw) }
        .ok_or_else(|| "CAMetalLayer unavailable".to_string())?;
    unsafe {
        let _: () = msg_send![&*layer, setDevice: &*app.device];
        let _: () = msg_send![&*layer, setPixelFormat: MTL_PIXEL_FORMAT_BGRA8_UNORM];
        let _: () = msg_send![&*layer, setFramebufferOnly: Bool::NO];
        // Always synchronized on iOS, where the property does not exist.
        #[cfg(target_os = "macos")]
        let _: () = msg_send![&*layer, setDisplaySyncEnabled: Bool::YES];
        // A frame the window outgrew stays its own size at the top left
        // until the next one: never scaled to the new bounds.
        let _: () = msg_send![&*layer, setContentsGravity: kCAGravityTopLeft];
    }
    *host.layer.borrow_mut() = Some(layer);

    host.geometry()?;
    let sdl_id = unsafe { SDL_GetWindowID(win) };
    require(sdl_id != 0, sdl_error())?;
    host.sdl_id.set(sdl_id);
    app.windows
        .borrow_mut()
        .insert(sdl_id, Rc::downgrade(&host));

    let device_id = host.device_registry_id();
    let gr_ctx = app.context.get();
    let raw_host = Rc::into_raw(Rc::clone(&host)) as *mut c_void;
    let handle = unsafe {
        yore_skia_host_put(
            raw_host,
            Some(drop_metal_host),
            gr_ctx,
            device_id,
            Some(flush_metal_host),
        )
    };
    if handle == 0 {
        return Err(last_error_already_set());
    }
    host.handle.set(handle);
    Ok(handle)
}

fn close_window(h: u32) -> Result<c_int, String> {
    let host = get_host(h)?;
    require(host.state.borrow().active == 0, "host has active frame")?;
    require(
        file_drag::yore_file_drag_pending(host.file_drag.get()) == 0,
        "host has pending file export",
    )?;
    require(
        print::yore_print_pending(host.print_handle.get()) == 0,
        "host has a print in progress",
    )?;
    // `handles` holds the sole C++ `shared_ptr<Host>` when no Surface, Image,
    // EffectBuffer, or Frame is still alive on this host.
    let use_count = unsafe { yore_skia_host_use_count(h) };
    require(use_count == 1, "host has live GPU resources")?;
    host.close();
    unsafe { yore_skia_handle_erase(h) };
    Ok(1)
}

fn take_event(
    app: &MetalApp,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> Result<c_int, String> {
    let mut events = app.events.borrow_mut();
    let Some(front) = events.front() else {
        return Ok(0);
    };
    require(
        !out.is_null() && n >= 16 * size_of::<f64>(),
        "short event result",
    )?;
    unsafe {
        ptr::copy_nonoverlapping(front.values.as_ptr(), out, 16);
        *out.add(12) = front.text.len() as f64;
    }
    if length < front.text.len() {
        return Ok(2);
    }
    if !front.text.is_empty() {
        require(!text.is_null(), "missing event text buffer")?;
        unsafe { ptr::copy_nonoverlapping(front.text.as_ptr(), text, front.text.len()) };
    }
    events.pop_front();
    Ok(1)
}

#[cfg(target_os = "ios")]
fn is_dark_appearance() -> bool {
    // UIUserInterfaceStyleDark
    const DARK: isize = 2;
    unsafe {
        let traits: *mut AnyObject = msg_send![class!(UITraitCollection), currentTraitCollection];
        if traits.is_null() {
            return false;
        }
        let style: isize = msg_send![traits, userInterfaceStyle];
        style == DARK
    }
}

#[cfg(target_os = "ios")]
fn is_reduced_motion() -> bool {
    unsafe { UIAccessibilityIsReduceMotionEnabled() }.as_bool()
}

#[cfg(target_os = "ios")]
fn is_app_active() -> bool {
    // UIApplicationStateActive
    const ACTIVE: isize = 0;
    unsafe {
        let app: *mut AnyObject = msg_send![class!(UIApplication), sharedApplication];
        !app.is_null() && {
            let state: isize = msg_send![app, applicationState];
            state == ACTIVE
        }
    }
}

#[cfg(target_os = "macos")]
fn is_app_active() -> bool {
    let active: Bool = unsafe { msg_send![ns_app(), isActive] };
    active.as_bool()
}

#[cfg(target_os = "macos")]
fn is_dark_appearance() -> bool {
    unsafe {
        let app = ns_app();
        let appearance: *mut AnyObject = msg_send![app, effectiveAppearance];
        if appearance.is_null() {
            return false;
        }
        let names_ptrs = [NSAppearanceNameAqua, NSAppearanceNameDarkAqua];
        let names: *mut AnyObject = msg_send![
            class!(NSArray),
            arrayWithObjects: names_ptrs.as_ptr(),
            count: 2usize
        ];
        let best: *mut AnyObject = msg_send![appearance, bestMatchFromAppearancesWithNames: names];
        if best.is_null() {
            return false;
        }
        let eq: Bool = msg_send![best, isEqualToString: NSAppearanceNameDarkAqua];
        eq.as_bool()
    }
}

#[cfg(target_os = "macos")]
fn is_reduced_motion() -> bool {
    unsafe {
        let ws: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
        if ws.is_null() {
            return false;
        }
        let val: Bool = msg_send![ws, accessibilityDisplayShouldReduceMotion];
        val.as_bool()
    }
}

// ---------------------------------------------------------------------------
// Exported C ABI: App lifecycle, polling, cursor, menu, quit
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_create(w: c_int, h: c_int, fail_stage: c_int, flags: c_int) -> u32 {
    main_autorelease(0, || {
        require(w > 0 && h > 0, "invalid window dimensions")?;
        let app = make_app(fail_stage, (flags & 1) != 0, false)?;
        let output_mode = if (flags & 2) != 0 {
            true
        } else if (flags & 4) != 0 {
            false
        } else {
            OUTPUT_TEXTURE_DEFAULT
        };
        make_window(&app, w, h, WINDOW_RESIZABLE, None, 0, 0, output_mode)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_create(fail_stage: c_int, flags: c_int) -> u32 {
    main_autorelease(0, || {
        let app = make_app(fail_stage, (flags & 1) != 0, true)?;
        let raw = Rc::into_raw(app) as *mut c_void;
        let handle =
            unsafe { yore_skia_foreign_put(TAG_METAL_APP, raw, Some(drop_metal_app), None) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_close(app: u32) -> c_int {
    main_boundary(-1, || {
        let _ = get_app(app)?;
        unsafe { yore_skia_handle_erase(app) };
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_reply_terminate(app: u32, allow: c_int) -> c_int {
    main_autorelease(-1, || Ok(get_app(app)?.reply_terminate(allow != 0)))
}

extern "C" fn menu_command_cb(command: *const u8, len: usize, _ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if let Some(live) = LIVE_APP.with(|c| c.borrow().upgrade()) {
            let mut out = Event::new();
            out.values[0] = 38.0;
            out.values[1] = media_time() * 1000.0;
            if !command.is_null() && len > 0 {
                out.text = unsafe { std::slice::from_raw_parts(command, len) }.to_vec();
            }
            if let Err(err) = live.push_event(out) {
                eprintln!("[yore-skia] warning: a menu choice could not be queued ({err})");
            }
        }
    }));
}

extern "C" fn menu_key_taken_cb(key_code: u16, flags: u64, _ctx: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if let Some(live) = LIVE_APP.with(|c| c.borrow().upgrade()) {
            let mut taken = live.menu_taken.borrow_mut();
            if taken.len() < 64 {
                taken.push(TakenKey {
                    key_code,
                    modifiers: taken_modifiers_ns(flags as usize),
                });
            }
        }
    }));
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_set_menu(app: u32, json: *const u8, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let owner = get_app(app)?;
        require(
            owner.system_requests,
            "only a many-window app has a menu bar",
        )?;
        require(!json.is_null() && bytes > 0, "missing menu bar description")?;
        menu_bar::yore_menu_bar_set_callbacks(
            Some(menu_command_cb),
            ptr::null_mut(),
            Some(menu_key_taken_cb),
            ptr::null_mut(),
        );
        let applied = unsafe { menu_bar::yore_menu_bar_apply(json, bytes) };
        require(
            applied == 1,
            macos_last_error_or("menu bar description unreadable"),
        )?;
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_menu_test(
    app: u32,
    op: c_int,
    input: *const u8,
    in_bytes: usize,
    out: *mut u8,
    out_bytes: usize,
) -> c_int {
    main_autorelease(-1, || {
        let owner = get_app(app)?;
        require(owner.test_hooks, "app test hooks are off")?;
        match op {
            1 => {
                let mut needed: u32 = 0;
                let rc = unsafe { menu_bar::yore_menu_bar_snapshot(out, out_bytes, &mut needed) };
                if rc == 3 {
                    require(
                        !out.is_null() && out_bytes >= 4,
                        "short menu snapshot buffer",
                    )?;
                    unsafe { ptr::copy_nonoverlapping(needed.to_le_bytes().as_ptr(), out, 4) };
                    return Ok(3);
                }
                require(rc == 1, "menu snapshot failed")?;
                Ok(1)
            }
            2 => {
                require(!input.is_null() && in_bytes > 0, "missing menu test input")?;
                let rc = unsafe { menu_bar::yore_menu_bar_perform_path(input, in_bytes) };
                require(rc >= 0, macos_last_error_or("menu path is not an array"))?;
                Ok(rc)
            }
            3 => {
                require(!input.is_null() && in_bytes > 0, "missing menu test input")?;
                let slice = unsafe { std::slice::from_raw_parts(input, in_bytes) };
                let parsed: serde_json::Value = serde_json::from_slice(slice)
                    .map_err(|_| "key press is not an object".to_string())?;
                let Some(obj) = parsed.as_object() else {
                    return Err("key press is not an object".to_string());
                };
                let window_handle = obj.get("window").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let host = get_host(window_handle)?;
                require(Rc::ptr_eq(&host.app, &owner), "window of another app")?;

                let mut ns_flags: usize = 0;
                let mut sdl_mod: SDL_Keymod = SDL_KMOD_NONE;
                if let Some(mods) = obj.get("modifiers").and_then(|v| v.as_array()) {
                    for name in mods.iter().filter_map(|v| v.as_str()) {
                        match name {
                            "cmd" => {
                                ns_flags |= NS_EVENT_MODIFIER_COMMAND;
                                sdl_mod |= SDL_KMOD_LGUI;
                            }
                            "shift" => {
                                ns_flags |= NS_EVENT_MODIFIER_SHIFT;
                                sdl_mod |= SDL_KMOD_LSHIFT;
                            }
                            "alt" => {
                                ns_flags |= NS_EVENT_MODIFIER_OPTION;
                                sdl_mod |= SDL_KMOD_LALT;
                            }
                            "ctrl" => {
                                ns_flags |= NS_EVENT_MODIFIER_CONTROL;
                                sdl_mod |= SDL_KMOD_LCTRL;
                            }
                            _ => {}
                        }
                    }
                }
                let scancode = obj.get("scancode").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
                let key_code = obj.get("keyCode").and_then(|v| v.as_u64()).unwrap_or(0) as u16;
                let Some(characters) = obj.get("characters").and_then(|v| v.as_str()) else {
                    return Err("key press has no characters".to_string());
                };

                let mut key: SDL_Event = unsafe { std::mem::zeroed() };
                unsafe {
                    key.key.event_type = SDL_EVENT_KEY_DOWN;
                    key.key.timestamp = SDL_GetTicksNS();
                    key.key.window_id = SDL_GetWindowID(host.window.get());
                    key.key.scancode = scancode;
                    key.key.key = SDL_GetKeyFromScancode(scancode, SDL_KMOD_NONE, false);
                    key.key.mod_ = sdl_mod;
                    key.key.raw = key_code;
                    key.key.down = true;
                }
                require(unsafe { SDL_PushEvent(&mut key) }, sdl_error())?;

                if obj
                    .get("sdlOnly")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    return Ok(1);
                }

                send_appkit_key(&host, ns_flags, key_code, characters)?;
                Ok(1)
            }
            _ => Err("unknown app menu test hook".to_string()),
        }
    })
}

/// Sends a key-down to AppKit as the menu bar receives it (`ys_app_menu_test`).
#[cfg(target_os = "macos")]
fn send_appkit_key(
    host: &MetalHost,
    ns_flags: usize,
    key_code: u16,
    characters: &str,
) -> Result<(), String> {
    unsafe {
        let native_win = host.native_window()?;
        let win_num: isize = msg_send![native_win, windowNumber];
        let proc_info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
        let uptime: f64 = msg_send![proc_info, systemUptime];
        let ns_chars = nsstring(characters);
        let event: *mut AnyObject = msg_send![
            class!(NSEvent),
            keyEventWithType: NS_EVENT_TYPE_KEY_DOWN,
            location: NSPoint { x: 0.0, y: 0.0 },
            modifierFlags: ns_flags,
            timestamp: uptime,
            windowNumber: win_num,
            context: ptr::null_mut::<AnyObject>(),
            characters: &*ns_chars,
            charactersIgnoringModifiers: &*ns_chars,
            isARepeat: Bool::NO,
            keyCode: key_code
        ];
        let _: () = msg_send![ns_app(), sendEvent: event];
    }
    Ok(())
}

#[cfg(target_os = "ios")]
fn send_appkit_key(
    _host: &MetalHost,
    _ns_flags: usize,
    _key_code: u16,
    _characters: &str,
) -> Result<(), String> {
    Err("the menu bar is unavailable on iOS".to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_create(
    app: u32,
    w: c_int,
    h: c_int,
    flags: c_int,
    parent: u32,
    offset_x: c_int,
    offset_y: c_int,
) -> u32 {
    main_autorelease(0, || {
        let owner = get_app(app)?;
        let parent_host = if parent != 0 {
            Some(get_host(parent)?)
        } else {
            None
        };
        if let Some(p) = &parent_host {
            require(Rc::ptr_eq(&p.app, &owner), "parent window of another app")?;
        }
        make_window(
            &owner,
            w,
            h,
            flags,
            parent_host.as_ref(),
            offset_x,
            offset_y,
            OUTPUT_TEXTURE_DEFAULT,
        )
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_destroy(window: u32) -> c_int {
    main_autorelease(-1, || close_window(window))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_poll(app: u32, out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        require(
            !out.is_null() && bytes >= 3 * size_of::<f64>(),
            "short app status",
        )?;
        let owner = get_app(app)?;
        owner.pump()?;
        let active = is_app_active();
        unsafe {
            *out = if is_dark_appearance() { 1.0 } else { 0.0 };
            *out.add(1) = if is_reduced_motion() { 1.0 } else { 0.0 };
            *out.add(2) = if active { 1.0 } else { 0.0 };
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_pending(app: u32) -> c_int {
    main_autorelease(-1, || {
        let owner = get_app(app)?;
        owner.pump()?;
        Ok(owner.events.borrow().len().min(c_int::MAX as usize) as c_int)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_cursor(
    app: u32,
    system: c_int,
    rgba: *const u8,
    bytes: usize,
    width: c_int,
    height: c_int,
    hot_x: c_int,
    hot_y: c_int,
) -> c_int {
    main_autorelease(-1, || {
        let owner = get_app(app)?;
        if bytes == 0 {
            if system < 0 {
                require(unsafe { SDL_HideCursor() }, sdl_error())?;
                return Ok(1);
            }
            require(system < SDL_SYSTEM_CURSOR_COUNT, "unknown system cursor")?;
            let cursor = {
                let mut cursors = owner.cursors.borrow_mut();
                if let Some(&existing) = cursors.system_cursors.get(&system) {
                    existing
                } else {
                    let created = unsafe { SDL_CreateSystemCursor(system) };
                    require(!created.is_null(), sdl_error())?;
                    cursors.system_cursors.insert(system, created);
                    created
                }
            };
            require(unsafe { SDL_ShowCursor() }, sdl_error())?;
            require(unsafe { SDL_SetCursor(cursor) }, sdl_error())?;
            return Ok(if unsafe { SDL_GetCursor() } == cursor {
                1
            } else {
                0
            });
        }
        require(!rgba.is_null(), "missing cursor pixels")?;
        require(
            width > 0 && height > 0 && width <= 256 && height <= 256,
            "invalid cursor size",
        )?;
        require(
            bytes == (width as usize) * (height as usize) * 4,
            "cursor pixels do not match its size",
        )?;
        require(
            hot_x >= 0 && hot_x < width && hot_y >= 0 && hot_y < height,
            "cursor hotspot outside it",
        )?;
        let mut pixels = unsafe { std::slice::from_raw_parts(rgba, bytes) }.to_vec();
        let surface = unsafe {
            SDL_CreateSurfaceFrom(
                width,
                height,
                SDL_PIXELFORMAT_ABGR8888,
                pixels.as_mut_ptr().cast(),
                width * 4,
            )
        };
        require(!surface.is_null(), sdl_error())?;
        let cursor = unsafe { SDL_CreateColorCursor(surface, hot_x, hot_y) };
        if cursor.is_null() {
            unsafe { SDL_DestroySurface(surface) };
            return Err(sdl_error());
        }
        if !unsafe { SDL_ShowCursor() } {
            unsafe {
                SDL_DestroyCursor(cursor);
                SDL_DestroySurface(surface);
            }
            return Err(sdl_error());
        }
        if !unsafe { SDL_SetCursor(cursor) } {
            unsafe {
                SDL_DestroyCursor(cursor);
                SDL_DestroySurface(surface);
            }
            return Err(sdl_error());
        }
        let mut cursors = owner.cursors.borrow_mut();
        if !cursors.image_cursor.is_null() {
            unsafe { SDL_DestroyCursor(cursors.image_cursor) };
        }
        if !cursors.image_surface.is_null() {
            unsafe { SDL_DestroySurface(cursors.image_surface) };
        }
        cursors.image_cursor = cursor;
        cursors.image_surface = surface;
        cursors.image_pixels = pixels;
        Ok(if unsafe { SDL_GetCursor() } == cursor {
            1
        } else {
            0
        })
    })
}

// ---------------------------------------------------------------------------
// Exported C ABI: Host poll, GPU timing, events, resize, capture, close
// ---------------------------------------------------------------------------

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_poll(h: u32, out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        require(
            !out.is_null() && bytes >= 25 * size_of::<f64>(),
            "short host status",
        )?;
        let host = get_host(h)?;
        host.poll()?;

        let flags = unsafe { SDL_GetWindowFlags(host.window.get()) };
        let dark = is_dark_appearance();
        let reduced = is_reduced_motion();
        let display_sync: bool = host
            .layer
            .borrow()
            .as_ref()
            .map(|layer| layer_display_sync(layer))
            .unwrap_or(false);

        let st = host.state.borrow();
        let gpu = host.app.gpu.borrow();
        unsafe {
            *out = st.width as f64;
            *out.add(1) = st.height as f64;
            *out.add(2) = st.revision as f64;
            *out.add(3) = st.submitted as f64;
            *out.add(4) = st.completed as f64;
            *out.add(5) = st.pending.len() as f64;
            *out.add(6) = st.logical_width as f64;
            *out.add(7) = st.logical_height as f64;
            *out.add(8) = st.last_presented;
            *out.add(9) = st.last_presented_frame as f64;
            *out.add(10) = media_time() * 1000.0;
            *out.add(11) = if dark { 1.0 } else { 0.0 };
            *out.add(12) = if reduced { 1.0 } else { 0.0 };
            *out.add(13) = if (flags & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) != 0 {
                1.0
            } else {
                0.0
            };
            *out.add(14) = if (flags & SDL_WINDOW_INPUT_FOCUS) != 0 {
                1.0
            } else {
                0.0
            };
            *out.add(15) = st.gpu_latency_ms;
            *out.add(16) = gpu.last.frame_ms;
            *out.add(17) = gpu.last.busy_ms;
            *out.add(18) = gpu.last.idle_gap_ms;
            *out.add(19) = gpu.last.tail_ms;
            *out.add(20) = gpu.last.buffers as f64;
            *out.add(21) = gpu.last.frame as f64;
            *out.add(22) = gpu.timed as f64;
            *out.add(23) = if host.output_mode { 1.0 } else { 0.0 };
            *out.add(24) = st.skipped_presents as f64;
            if bytes >= 26 * size_of::<f64>() {
                *out.add(25) = if display_sync { 1.0 } else { 0.0 };
            }
            if bytes >= 27 * size_of::<f64>() {
                *out.add(26) = st.dropped_presents as f64;
            }
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_gpu_frames(h: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        host.app.measure_gpu();
        let room = if out.is_null() {
            0
        } else {
            bytes / (7 * size_of::<f64>())
        };
        let mut gpu = host.app.gpu.borrow_mut();
        let mut n: c_int = 0;
        while (n as usize) < room
            && let Some(t) = gpu.timings.pop_front()
        {
            unsafe {
                let row = out.add((n as usize) * 7);
                *row = t.frame as f64;
                *row.add(1) = t.frame_ms;
                *row.add(2) = t.busy_ms;
                *row.add(3) = t.idle_gap_ms;
                *row.add(4) = t.tail_ms;
                *row.add(5) = t.buffers as f64;
                *row.add(6) = t.late_spans as f64;
            }
            n += 1;
        }
        Ok(n)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_gpu_time_replay(
    events: *const f64,
    event_bytes: usize,
    count: u32,
    out: *mut f64,
    bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        require(
            (!events.is_null() || count == 0)
                && event_bytes >= (count as usize) * 8 * size_of::<f64>(),
            "short replay events",
        )?;
        let mut attribution = GpuAttribution::default();
        let room = if out.is_null() {
            0
        } else {
            bytes / (7 * size_of::<f64>())
        };
        let mut n: usize = 0;
        for i in 0..(count as usize) {
            let e = unsafe { std::slice::from_raw_parts(events.add(i * 8), 8) };
            if e[0] == 0.0 {
                attribution.add(SkiaSpan {
                    created: e[1],
                    start: e[2],
                    end: e[3],
                });
                continue;
            }
            let Some(t) = attribution.measure(e[1] as u32, e[2], e[3], e[4], e[5], e[6], e[7])
            else {
                continue;
            };
            require(n < room, "short replay result")?;
            unsafe {
                let row = out.add(n * 7);
                *row = t.frame as f64;
                *row.add(1) = t.frame_ms;
                *row.add(2) = t.busy_ms;
                *row.add(3) = t.idle_gap_ms;
                *row.add(4) = t.tail_ms;
                *row.add(5) = t.buffers as f64;
                *row.add(6) = t.late_spans as f64;
            }
            n += 1;
        }
        Ok(n as c_int)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_event(
    h: u32,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        take_event(&host.app, out, n, text, length)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_event(
    app: u32,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> c_int {
    main_autorelease(-1, || {
        let owner = get_app(app)?;
        if owner.events.borrow().is_empty() {
            owner.pump()?;
        }
        take_event(&owner, out, n, text, length)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_resize(h: u32, w: c_int, height: c_int) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        host.end_animation()?;
        host.hold_resize_to(w, height, RESIZE_HOLD_SECONDS);
        require(
            unsafe { SDL_SetWindowSize(host.window.get(), w, height) },
            sdl_error(),
        )?;
        host.geometry()?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_capture(h: u32, capture: c_int) -> c_int {
    main_boundary(-1, || {
        let _ = get_host(h)?;
        require(unsafe { SDL_CaptureMouse(capture != 0) }, sdl_error())?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_relative_mouse(h: u32, enabled: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        require(
            unsafe { SDL_SetWindowRelativeMouseMode(host.window.get(), enabled != 0) },
            sdl_error(),
        )?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_close(h: u32) -> c_int {
    main_autorelease(-1, || close_window(h))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_test(
    h: u32,
    op: c_int,
    x: c_int,
    y: c_int,
    out: *mut u8,
    bytes: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        require(host.test_hooks, "host test hooks are off")?;
        match op {
            1 => {
                host.state.borrow_mut().test_drop_drawables += 1;
                Ok(1)
            }
            2 => {
                host.state.borrow_mut().test_fail_acquire = true;
                Ok(1)
            }
            3 => {
                unsafe { yore_skia_mtl_context_abandon(host.app.context.get()) };
                Ok(1)
            }
            4 => {
                require(!out.is_null() && bytes >= 4, "short test pixel")?;
                let (cmd, buf, rw, rh) = {
                    let st = host.state.borrow();
                    let Some(cmd) = st.test_readback_command.clone() else {
                        return Err("no drawable presented".to_string());
                    };
                    let Some(buf) = st.test_readback.clone() else {
                        return Err("no drawable presented".to_string());
                    };
                    (cmd, buf, st.test_readback_width, st.test_readback_height)
                };
                unsafe {
                    let _: () = msg_send![&*cmd, waitUntilCompleted];
                    let status: usize = msg_send![&*cmd, status];
                    require(
                        status == MTL_COMMAND_BUFFER_STATUS_COMPLETED,
                        "GPU command failed",
                    )?;
                    require(
                        x >= 0 && y >= 0 && (x as usize) < rw && (y as usize) < rh,
                        "test pixel out of bounds",
                    )?;
                    let contents: *const u8 = msg_send![&*buf, contents];
                    let bgra = contents.add(((y as usize) * rw + (x as usize)) * 4);
                    *out = *bgra.add(2);
                    *out.add(1) = *bgra.add(1);
                    *out.add(2) = *bgra;
                    *out.add(3) = *bgra.add(3);
                }
                Ok(1)
            }
            5 => {
                require(!out.is_null() && bytes >= 1, "short test hit")?;
                unsafe { *out = host.hit_test(x as f32, y as f32) as u8 };
                Ok(1)
            }
            6 => {
                require(!out.is_null() && bytes >= 2, "short test hold")?;
                let waits = host.app.resize_waits_for(&host);
                let held = host.app.resize.borrow().held;
                unsafe {
                    *out = if waits { 1 } else { 0 };
                    *out.add(1) = if held { 1 } else { 0 };
                }
                Ok(1)
            }
            7 => {
                require((0..=5000).contains(&x), "test run-loop time out of range")?;
                let until = media_time() + (x as f64) / 1000.0;
                loop {
                    let left = until - media_time();
                    if left <= 0.0 {
                        break;
                    }
                    unsafe { CFRunLoopRunInMode(TRACKING_RUN_LOOP_MODE, left, 0) };
                }
                Ok(1)
            }
            8 => {
                // Queues an accessibility press for this window at once, as a
                // run-loop callback does (ax_tree_action_cb).
                host.app.push_event(test_native_event(host.handle.get()))?;
                Ok(1)
            }
            9 => {
                // The same, from a one-shot timer `x` ms from now in the main
                // run loop's default mode: it fires inside whatever runs the
                // loop then (the idle wait, say).
                require((0..=5000).contains(&x), "test timer time out of range")?;
                unsafe { test_timer(x, test_push_timer_cb, host.handle.get()) };
                Ok(1)
            }
            10 => {
                // Asks the window's first accessibility element for its frame
                // from a one-shot timer `x` ms from now, as VoiceOver's query
                // would arrive; op 11 reads the answer.
                require((0..=5000).contains(&x), "test timer time out of range")?;
                TEST_AX_FRAME.with(|cell| cell.set(None));
                unsafe { test_timer(x, test_ax_query_cb, host.handle.get()) };
                Ok(1)
            }
            11 => {
                // The answer as four f64s (screen x, y, width, height); NaN
                // when the timer has not fired or there was no element.
                require(
                    !out.is_null() && bytes >= 4 * size_of::<f64>(),
                    "short test frame",
                )?;
                let frame = TEST_AX_FRAME.with(Cell::get);
                let values = frame.map_or([f64::NAN; 4], |f| {
                    [f.origin.x, f.origin.y, f.size.width, f.size.height]
                });
                for (index, value) in values.iter().enumerate() {
                    let bytes = value.to_ne_bytes();
                    unsafe { ptr::copy_nonoverlapping(bytes.as_ptr(), out.add(index * 8), 8) };
                }
                Ok(1)
            }
            12 => {
                // A screen rate (Hz) to use instead of the screen's; 0 is the
                // screen's own.
                host.test_screen_hz.set(f64::from(x));
                Ok(1)
            }
            13 => {
                // The window's link's preferred maximum rate (Hz; 0 with no
                // link), as one f64.
                require(
                    !out.is_null() && bytes >= size_of::<f64>(),
                    "short test rate",
                )?;
                let rate = super::native_loop::frame_link_max_hz(host.frame_link.get());
                let bytes = rate.to_ne_bytes();
                unsafe { ptr::copy_nonoverlapping(bytes.as_ptr(), out, 8) };
                Ok(1)
            }
            _ => Err("unknown host test hook".to_string()),
        }
    })
}

// ---------------------------------------------------------------------------
// Exported C ABI: Frame acquire & present
// ---------------------------------------------------------------------------

struct ReleaseUnreported<'a> {
    handle: u32,
    host: &'a MetalHost,
}

impl Drop for ReleaseUnreported<'_> {
    fn drop(&mut self) {
        if self.handle != 0 {
            unsafe { yore_skia_handle_erase(self.handle) };
            let mut st = self.host.state.borrow_mut();
            if st.output == self.handle {
                st.output = 0;
            }
        }
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_frame_acquire(
    h: u32,
    revision: u32,
    info: *mut i32,
    bytes: usize,
) -> u32 {
    main_autorelease(0, || {
        require(
            !info.is_null() && bytes >= 2 * size_of::<i32>(),
            "short frame info",
        )?;
        let host = get_host(h)?;
        host.poll()?;
        {
            let st = host.state.borrow();
            require(st.revision == revision, "stale geometry")?;
            require(st.active == 0, "active frame exists")?;
            require(st.pending.len() < 2, "presentation backpressure")?;
        }
        let ctx = host.app.context.get();
        if unsafe { yore_skia_mtl_context_abandoned(ctx) } != 0 {
            host.state.borrow_mut().output_complete = false;
            return Err("GPU context lost".to_string());
        }

        let mut unreported = ReleaseUnreported {
            handle: 0,
            host: &host,
        };
        let mut drawable: Option<Retained<AnyObject>> = None;
        let mut marker: Option<Retained<AnyObject>> = None;
        let age: i32;
        let frame_surface_raw: *mut c_void;
        let mut owned_direct_surface: *mut c_void = ptr::null_mut();

        struct SurfaceUnrefGuard(*mut c_void);
        impl Drop for SurfaceUnrefGuard {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { yore_skia_surface_unref(self.0) };
                }
            }
        }

        if host.output_mode {
            let (cur_output, cur_surface, cur_rev, w, ht) = {
                let st = host.state.borrow();
                (
                    st.output,
                    st.output_surface,
                    st.output_revision,
                    st.width,
                    st.height,
                )
            };
            let live = cur_rev == revision
                && !cur_surface.is_null()
                && unsafe { yore_skia_surface_is_live(cur_output, cur_surface) } != 0;
            if !live {
                if cur_output != 0 {
                    unsafe { yore_skia_surface_end_if_present(cur_output) };
                }
                let surface_ptr = if cur_rev != revision || cur_surface.is_null() {
                    {
                        let mut st = host.state.borrow_mut();
                        let old = st.output_surface;
                        st.output_surface = ptr::null_mut();
                        st.output_texture = None;
                        if !old.is_null() {
                            unsafe { yore_skia_surface_unref(old) };
                        }
                    }
                    let tex = unsafe {
                        let desc: *mut AnyObject = msg_send![
                            class!(MTLTextureDescriptor),
                            texture2DDescriptorWithPixelFormat: MTL_PIXEL_FORMAT_BGRA8_UNORM,
                            width: w as usize,
                            height: ht as usize,
                            mipmapped: Bool::NO
                        ];
                        let _: () = msg_send![
                            desc,
                            setUsage: MTL_TEXTURE_USAGE_RENDER_TARGET | MTL_TEXTURE_USAGE_SHADER_READ
                        ];
                        let _: () = msg_send![desc, setStorageMode: MTL_STORAGE_MODE_PRIVATE];
                        let raw: *mut AnyObject =
                            msg_send![&*host.app.device, newTextureWithDescriptor: desc];
                        Retained::from_raw(raw)
                    }
                    .ok_or_else(|| "output texture unavailable".to_string())?;

                    let wrapped = unsafe {
                        yore_skia_mtl_wrap_texture(ctx, (&*tex as *const AnyObject).cast(), w, ht)
                    };
                    if wrapped.is_null() {
                        return Err(last_error_already_set());
                    }
                    let mut st = host.state.borrow_mut();
                    st.output_texture = Some(tex);
                    st.output_surface = wrapped;
                    st.output_revision = revision;
                    wrapped
                } else {
                    cur_surface
                };

                let out_handle = unsafe {
                    yore_skia_surface_put(h, surface_ptr, 0, ptr::null_mut(), None, None)
                };
                if out_handle == 0 {
                    return Err(last_error_already_set());
                }
                {
                    let mut st = host.state.borrow_mut();
                    st.output = out_handle;
                    st.output_complete = false;
                }
                unreported.handle = out_handle;
            }
            let st = host.state.borrow();
            age = if st.output_complete { 1 } else { 0 };
            frame_surface_raw = st.output_surface;
        } else {
            let next_drawable = {
                let layer_guard = host.layer.borrow();
                let layer = layer_guard
                    .as_ref()
                    .ok_or_else(|| "drawable unavailable".to_string())?;
                let raw: *mut AnyObject = unsafe { msg_send![&**layer, nextDrawable] };
                unsafe { Retained::retain(raw) }
            }
            .ok_or_else(|| "drawable unavailable".to_string())?;
            drawable = Some(next_drawable);
            age = 0;
            frame_surface_raw = ptr::null_mut();
        }

        let injected_fail =
            std::mem::replace(&mut host.state.borrow_mut().test_fail_acquire, false);
        require(!injected_fail, "injected acquire failure")?;

        if host.app.gpu_time {
            let m = unsafe {
                let raw: *mut AnyObject = msg_send![&*host.app.queue, commandBuffer];
                Retained::retain(raw)
            }
            .ok_or_else(|| "GPU marker unavailable".to_string())?;
            unsafe {
                let blit: *mut AnyObject = msg_send![&*m, blitCommandEncoder];
                let _: () = msg_send![blit, endEncoding];
                let _: () = msg_send![&*m, commit];
            }
            marker = Some(m);
        }

        let mut direct_guard = SurfaceUnrefGuard(ptr::null_mut());
        let final_surface_raw = if !host.output_mode {
            let (w, ht) = {
                let st = host.state.borrow();
                (st.width, st.height)
            };
            let dr = drawable.as_ref().unwrap();
            let tex: *mut AnyObject = unsafe { msg_send![&**dr, texture] };
            let (tw, th): (usize, usize) =
                unsafe { (msg_send![tex, width], msg_send![tex, height]) };
            require(
                tw == w as usize && th == ht as usize,
                "drawable geometry mismatch",
            )?;
            owned_direct_surface = unsafe { yore_skia_mtl_wrap_drawable(ctx, tex.cast(), w, ht) };
            if owned_direct_surface.is_null() {
                return Err(last_error_already_set());
            }
            direct_guard.0 = owned_direct_surface;
            owned_direct_surface
        } else {
            frame_surface_raw
        };

        let frame_ctx = Box::into_raw(Box::new(FrameCtx {
            host: Rc::clone(&host),
            drawable: RefCell::new(drawable),
            marker: RefCell::new(marker),
            revision,
            handle_id: Cell::new(0),
        }));
        let frame_handle = unsafe {
            yore_skia_surface_put(
                h,
                final_surface_raw,
                1,
                frame_ctx.cast::<c_void>(),
                Some(frame_on_end),
                Some(frame_on_drop),
            )
        };
        // `yore_skia_surface_put` retained its own `sk_sp<SkSurface>`; drop our local ref if direct.
        drop(direct_guard);
        let _ = owned_direct_surface;
        if frame_handle == 0 {
            return Err(last_error_already_set());
        }
        unsafe { (*frame_ctx).handle_id.set(frame_handle) };
        unreported.handle = 0;

        let out_surface_handle = {
            let mut st = host.state.borrow_mut();
            st.active = frame_handle;
            if host.output_mode {
                st.output as i32
            } else {
                0
            }
        };
        unsafe {
            *info = age;
            *info.add(1) = out_surface_handle;
        }
        Ok(frame_handle)
    })
}

struct ResizeGiveUp<'a> {
    host: &'a Rc<MetalHost>,
}

impl Drop for ResizeGiveUp<'_> {
    fn drop(&mut self) {
        if self.host.app.resize_waits_for(self.host) {
            self.host.app.release_resize(self.host);
        }
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_frame_present(
    h: u32,
    rects: *const i32,
    bytes: usize,
    count: i32,
) -> c_int {
    main_autorelease(-1, || {
        require(count >= -1, "invalid damage count")?;
        require(
            count <= 0 || (!rects.is_null() && bytes >= (count as usize) * 4 * size_of::<i32>()),
            "short damage rectangles",
        )?;

        let mut frame_ctx_ptr: *mut c_void = ptr::null_mut();
        let mut sk_surface_ptr: *mut c_void = ptr::null_mut();
        let mut ended: c_int = 0;
        let mut presented: c_int = 0;
        if unsafe {
            yore_skia_frame_inspect(
                h,
                &mut frame_ctx_ptr,
                &mut sk_surface_ptr,
                &mut ended,
                &mut presented,
            )
        } == 0
        {
            return Err(last_error_already_set());
        }
        require(ended == 0 && presented == 0, "invalid frame receipt")?;
        require(!frame_ctx_ptr.is_null(), "invalid frame receipt")?;

        let frame_ctx = unsafe { &*frame_ctx_ptr.cast::<FrameCtx>() };
        let host = Rc::clone(&frame_ctx.host);
        host.geometry()?;
        {
            let st = host.state.borrow();
            require(
                st.active == h && st.revision == frame_ctx.revision,
                "stale frame identity",
            )?;
        }

        let _give_up = ResizeGiveUp { host: &host };

        let display_sync: bool = host
            .layer
            .borrow()
            .as_ref()
            .map(|layer| layer_display_sync(layer))
            .unwrap_or(false);
        require(display_sync, "display sync turned off: frames could tear")?;

        if count == 0 {
            unsafe { yore_skia_frame_set_presented(h) };
            return Ok(1);
        }

        let ctx = host.app.context.get();
        if unsafe { yore_skia_mtl_context_abandoned(ctx) } != 0 {
            host.state.borrow_mut().output_complete = false;
            return Err("GPU context lost".to_string());
        }

        let texture_mode = host.output_mode && frame_ctx.drawable.borrow().is_none();
        if texture_mode {
            host.state.borrow_mut().output_complete = false;
        }
        host.flush_surface(sk_surface_ptr);
        let flushed_media = media_time();

        if texture_mode {
            let dropped_by_hook = {
                let mut st = host.state.borrow_mut();
                if st.test_drop_drawables > 0 {
                    st.test_drop_drawables -= 1;
                    true
                } else {
                    false
                }
            };
            let next_drawable = if dropped_by_hook {
                None
            } else {
                let layer_guard = host.layer.borrow();
                layer_guard.as_ref().and_then(|layer| unsafe {
                    let raw: *mut AnyObject = msg_send![&**layer, nextDrawable];
                    Retained::retain(raw)
                })
            };

            let mismatch_or_none = match &next_drawable {
                None => true,
                Some(dr) => {
                    let st = host.state.borrow();
                    match &st.output_texture {
                        None => true,
                        Some(out_tex) => unsafe {
                            let dr_tex: *mut AnyObject = msg_send![&**dr, texture];
                            let dw: usize = msg_send![dr_tex, width];
                            let dh: usize = msg_send![dr_tex, height];
                            let ow: usize = msg_send![&**out_tex, width];
                            let oh: usize = msg_send![&**out_tex, height];
                            dw != ow || dh != oh
                        },
                    }
                }
            };

            if mismatch_or_none {
                *frame_ctx.drawable.borrow_mut() = None;
                {
                    let mut st = host.state.borrow_mut();
                    st.output_complete = true;
                    st.skipped_presents += 1;
                }
                unsafe { yore_skia_frame_set_presented(h) };
                return Ok(2);
            }
            *frame_ctx.drawable.borrow_mut() = next_drawable;
        }

        let drawable = frame_ctx
            .drawable
            .borrow()
            .clone()
            .ok_or_else(|| "drawable unavailable".to_string())?;
        let command = unsafe {
            let raw: *mut AnyObject = msg_send![&*host.app.queue, commandBuffer];
            Retained::retain(raw)
        }
        .ok_or_else(|| "presentation command unavailable".to_string())?;

        if texture_mode {
            let out_tex = host
                .state
                .borrow()
                .output_texture
                .clone()
                .ok_or_else(|| "output texture unavailable".to_string())?;
            unsafe {
                let blit: *mut AnyObject = msg_send![&*command, blitCommandEncoder];
                require(!blit.is_null(), "presentation blit unavailable")?;
                let dr_tex: *mut AnyObject = msg_send![&*drawable, texture];
                let _: () = msg_send![blit, copyFromTexture: &*out_tex, toTexture: dr_tex];
                let _: () = msg_send![blit, endEncoding];
            }
        }

        let mut readback_width: usize = 0;
        let mut readback_height: usize = 0;
        let mut did_readback = false;
        if host.test_hooks {
            unsafe {
                let shown: *mut AnyObject = msg_send![&*drawable, texture];
                let w: usize = msg_send![shown, width];
                let ht: usize = msg_send![shown, height];
                let row = w * 4;
                let total = row * ht;
                let buf = {
                    let mut st = host.state.borrow_mut();
                    let need_new = match &st.test_readback {
                        None => true,
                        Some(existing) => {
                            let len: usize = msg_send![&**existing, length];
                            len < total
                        }
                    };
                    if need_new {
                        let raw: *mut AnyObject = msg_send![
                            &*host.app.device,
                            newBufferWithLength: total,
                            options: MTL_RESOURCE_STORAGE_MODE_SHARED
                        ];
                        st.test_readback = Retained::from_raw(raw);
                    }
                    st.test_readback.clone()
                }
                .ok_or_else(|| "test readback unavailable".to_string())?;
                let read: *mut AnyObject = msg_send![&*command, blitCommandEncoder];
                require(!read.is_null(), "test readback unavailable")?;
                let _: () = msg_send![
                    read,
                    copyFromTexture: shown,
                    sourceSlice: 0usize,
                    sourceLevel: 0usize,
                    sourceOrigin: MTLOrigin { x: 0, y: 0, z: 0 },
                    sourceSize: MTLSize { width: w, height: ht, depth: 1 },
                    toBuffer: &*buf,
                    destinationOffset: 0usize,
                    destinationBytesPerRow: row,
                    destinationBytesPerImage: total
                ];
                let _: () = msg_send![read, endEncoding];
                did_readback = true;
                readback_width = w;
                readback_height = ht;
            }
        }

        if std::env::var_os("YORE_SKIA_PRESENTATION_TRACE").is_some() {
            let st = host.state.borrow();
            if st.submitted % 64 == 0 {
                let mut reported = 0usize;
                let mut dropped = 0usize;
                for entry in &st.timings {
                    if entry.reported.load(Ordering::Acquire) {
                        reported += 1;
                        if f64::from_bits(entry.presented_bits.load(Ordering::Relaxed)) == 0.0 {
                            dropped += 1;
                        }
                    }
                }
                eprintln!(
                    "[native-presentation] submitted={} completed={} pending={} timing={} reported={} dropped={} skipped={}",
                    st.submitted,
                    st.completed,
                    st.pending.len(),
                    st.timings.len(),
                    reported,
                    dropped,
                    st.skipped_presents
                );
            }
        }

        require(
            host.state.borrow().timings.len() < 256,
            "presentation timing queue overflow",
        )?;
        let timing = Arc::new(Timing::new(
            h,
            super::native_loop::link_tick(host.frame_link.get()).0,
        ));
        let (trace_w, trace_h): (usize, usize) = unsafe {
            let dr_tex: *mut AnyObject = msg_send![&*drawable, texture];
            (msg_send![dr_tex, width], msg_send![dr_tex, height])
        };
        if resize_trace() {
            eprintln!(
                "[native-resize] present t={:.3} rev={} drawable={}x{}",
                trace_now_ms(),
                frame_ctx.revision,
                trace_w,
                trace_h
            );
        }
        // When the drawable reaches the screen, where Metal says so: the iOS
        // Simulator's drawables have no presented handler, and their
        // presents go unreported (no shown frame, no dropped one).
        let reports_present: bool = unsafe {
            let b: Bool = msg_send![
                &*drawable,
                respondsToSelector: sel!(addPresentedHandler:)
            ];
            b.as_bool()
        };
        if reports_present {
            let timing_cb = Arc::clone(&timing);
            // The loop trace's present ring (native_loop.rs), while it runs.
            let committed =
                super::native_loop::recording_presents().then(super::native_loop::media_now_ms);
            let block = RcBlock::new(move |presented_drawable: *mut AnyObject| {
                let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
                    if !presented_drawable.is_null() {
                        let pt: f64 = msg_send![presented_drawable, presentedTime];
                        if let Some(committed) = committed {
                            super::native_loop::note_present(committed, pt * 1000.0);
                        }
                        timing_cb
                            .presented_bits
                            .store((pt * 1000.0).to_bits(), Ordering::Relaxed);
                        timing_cb.reported.store(true, Ordering::Release);
                        if resize_trace() {
                            eprintln!(
                                "[native-resize] shown t={:.3} drawable={}x{}",
                                pt * 1000.0,
                                trace_w,
                                trace_h
                            );
                        }
                    }
                }));
            });
            unsafe {
                let _: () = msg_send![&*drawable, addPresentedHandler: &*block];
            }
            host.state
                .borrow_mut()
                .timings
                .push_back(Arc::clone(&timing));
        }

        let with_transaction: bool = host
            .layer
            .borrow()
            .as_ref()
            .map(|layer| {
                let b: Bool = unsafe { msg_send![&**layer, presentsWithTransaction] };
                b.as_bool()
            })
            .unwrap_or(false);
        if !with_transaction {
            unsafe {
                let _: () = msg_send![&*command, presentDrawable: &*drawable];
            }
        }

        let marker = frame_ctx.marker.borrow().clone();
        let done: Option<Arc<AtomicBool>> = marker.as_ref().map(|_| {
            let flag = Arc::new(AtomicBool::new(false));
            let flag_cb = Arc::clone(&flag);
            let block = RcBlock::new(move |_cmd: *mut AnyObject| {
                flag_cb.store(true, Ordering::Release);
            });
            unsafe {
                let _: () = msg_send![&*command, addCompletedHandler: &*block];
            }
            flag
        });

        let committed_media = media_time();
        unsafe {
            let _: () = msg_send![&*command, commit];
        }
        host.state.borrow_mut().last_commit_ms = committed_media * 1000.0;
        timing
            .committed_bits
            .store((committed_media * 1000.0).to_bits(), Ordering::Relaxed);
        if with_transaction {
            unsafe {
                let _: () = msg_send![&*command, waitUntilScheduled];
                let _: () = msg_send![&*drawable, present];
            }
            host.app.release_resize(&host);
        }

        if did_readback {
            let mut st = host.state.borrow_mut();
            st.test_readback_command = Some(command.clone());
            st.test_readback_width = readback_width;
            st.test_readback_height = readback_height;
        }
        if let (Some(m), Some(d)) = (marker, done) {
            let mut gpu = host.app.gpu.borrow_mut();
            if gpu.pending.len() >= 16 {
                gpu.pending.pop_front();
            }
            gpu.pending.push_back(GpuFrame {
                frame: h,
                marker: m,
                present: command.clone(),
                flushed_media,
                committed_media,
                done: d,
            });
        }
        {
            let mut st = host.state.borrow_mut();
            st.pending.push(Presented {
                _frame: h,
                _submitted: (unsafe { SDL_GetTicksNS() } as f64) / 1e6,
                submitted_media: media_time(),
                command,
                _drawable: drawable,
            });
            st.submitted += 1;
            if texture_mode {
                st.output_complete = true;
            }
        }
        unsafe { yore_skia_frame_set_presented(h) };
        Ok(1)
    })
}

// ---------------------------------------------------------------------------
// Exported C ABI: Clipboard
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read(h: u32) -> u32 {
    main_boundary(0, || {
        let _ = get_host(h)?;
        if !unsafe { SDL_HasClipboardText() } {
            return Ok(0);
        }
        let ptr = unsafe { SDL_GetClipboardText() };
        require(!ptr.is_null(), sdl_error())?;
        let bytes = unsafe { CStr::from_ptr(ptr) }.to_bytes();
        let handle = unsafe {
            yore_skia_bytes_put(
                bytes.as_ptr(),
                bytes.len(),
                c"clipboard copy failed".as_ptr(),
            )
        };
        unsafe { SDL_free(ptr.cast()) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write(h: u32, text: *const u8, n: usize) -> c_int {
    main_boundary(-1, || {
        let _ = get_host(h)?;
        require(!text.is_null() && n > 0, "invalid clipboard text span")?;
        let slice = unsafe { std::slice::from_raw_parts(text, n) };
        require(
            slice[n - 1] == 0 && !slice[..n - 1].contains(&0),
            "invalid clipboard text span",
        )?;
        Ok(if unsafe { SDL_SetClipboardText(text.cast::<c_char>()) } {
            1
        } else {
            0
        })
    })
}

fn clipboard_read_mime(h: u32, mime: &CStr) -> u32 {
    main_boundary(0, || {
        let _ = get_host(h)?;
        if !unsafe { SDL_HasClipboardData(mime.as_ptr()) } {
            return Ok(0);
        }
        let mut size: usize = 0;
        let data = unsafe { SDL_GetClipboardData(mime.as_ptr(), &mut size) };
        require(!data.is_null(), sdl_error())?;
        let handle = unsafe {
            yore_skia_bytes_put(data.cast::<u8>(), size, c"clipboard copy failed".as_ptr())
        };
        unsafe { SDL_free(data) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read_html(h: u32) -> u32 {
    clipboard_read_mime(h, c"text/html")
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read_png(h: u32) -> u32 {
    clipboard_read_mime(h, c"image/png")
}

struct RichClipboard {
    text: Vec<u8>,
    html: Vec<u8>,
}

unsafe extern "C" fn rich_clipboard_data(
    userdata: *mut c_void,
    mime: *const c_char,
    size: *mut usize,
) -> *const c_void {
    if userdata.is_null() || size.is_null() {
        return ptr::null();
    }
    let content = unsafe { &*userdata.cast::<RichClipboard>() };
    let is_html = !mime.is_null() && unsafe { CStr::from_ptr(mime) }.to_bytes() == b"text/html";
    let bytes = if is_html {
        &content.html
    } else {
        &content.text
    };
    unsafe { *size = bytes.len() };
    bytes.as_ptr().cast()
}

unsafe extern "C" fn rich_clipboard_cleanup(userdata: *mut c_void) {
    if !userdata.is_null() {
        unsafe { drop(Box::from_raw(userdata.cast::<RichClipboard>())) };
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_rich(
    h: u32,
    text: *const u8,
    n: usize,
    html: *const u8,
    m: usize,
) -> c_int {
    main_boundary(-1, || {
        let _ = get_host(h)?;
        require(!text.is_null() && n > 0, "invalid clipboard text span")?;
        let text_slice = unsafe { std::slice::from_raw_parts(text, n) };
        require(
            text_slice[n - 1] == 0 && !text_slice[..n - 1].contains(&0),
            "invalid clipboard text span",
        )?;
        require(!html.is_null() && m > 0, "invalid clipboard HTML span")?;
        let html_slice = unsafe { std::slice::from_raw_parts(html, m) };
        require(
            html_slice[m - 1] == 0 && !html_slice[..m - 1].contains(&0),
            "invalid clipboard HTML span",
        )?;
        let content = Box::into_raw(Box::new(RichClipboard {
            text: text_slice[..n - 1].to_vec(),
            html: html_slice[..m - 1].to_vec(),
        }))
        .cast::<c_void>();
        let types = [
            c"text/plain;charset=utf-8".as_ptr(),
            c"text/plain".as_ptr(),
            c"text/html".as_ptr(),
        ];
        Ok(
            if unsafe {
                SDL_SetClipboardData(
                    Some(rich_clipboard_data),
                    Some(rich_clipboard_cleanup),
                    content,
                    types.as_ptr(),
                    types.len(),
                )
            } {
                1
            } else {
                0
            },
        )
    })
}

unsafe extern "C" fn png_clipboard_data(
    userdata: *mut c_void,
    _mime: *const c_char,
    size: *mut usize,
) -> *const c_void {
    if userdata.is_null() || size.is_null() {
        return ptr::null();
    }
    let bytes = unsafe { &*userdata.cast::<Vec<u8>>() };
    unsafe { *size = bytes.len() };
    bytes.as_ptr().cast()
}

unsafe extern "C" fn png_clipboard_cleanup(userdata: *mut c_void) {
    if !userdata.is_null() {
        unsafe { drop(Box::from_raw(userdata.cast::<Vec<u8>>())) };
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_png(h: u32, bytes: *const u8, n: usize) -> c_int {
    main_boundary(-1, || {
        let _ = get_host(h)?;
        require(!bytes.is_null() && n > 0, "empty clipboard PNG")?;
        let data = Box::into_raw(Box::new(
            unsafe { std::slice::from_raw_parts(bytes, n) }.to_vec(),
        ))
        .cast::<c_void>();
        let types = [c"image/png".as_ptr()];
        Ok(
            if unsafe {
                SDL_SetClipboardData(
                    Some(png_clipboard_data),
                    Some(png_clipboard_cleanup),
                    data,
                    types.as_ptr(),
                    types.len(),
                )
            } {
                1
            } else {
                0
            },
        )
    })
}

// ---------------------------------------------------------------------------
// Exported C ABI: Window info, hit regions, ops, geometry, display, title, parent
// ---------------------------------------------------------------------------

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_window_info(
    h: u32,
    out: *mut f64,
    n: usize,
    title: *mut u8,
    title_bytes: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        require(
            !out.is_null() && n >= 4 * size_of::<f64>(),
            "short window info",
        )?;
        // An iOS window fills its screen: no window number, its origin at
        // the screen's, and SDL's title.
        #[cfg(target_os = "ios")]
        unsafe {
            let raw = SDL_GetWindowTitle(host.window.get());
            let title_utf8 = if raw.is_null() {
                &[][..]
            } else {
                CStr::from_ptr(raw).to_bytes()
            };
            *out = 0.0;
            *out.add(1) = 0.0;
            *out.add(2) = 0.0;
            *out.add(3) = title_utf8.len() as f64;
            if !title_utf8.is_empty() && title_bytes >= title_utf8.len() {
                require(!title.is_null(), "missing window title buffer")?;
                ptr::copy_nonoverlapping(title_utf8.as_ptr(), title, title_utf8.len());
            }
        }
        #[cfg(target_os = "macos")]
        let window = host.native_window()?;
        #[cfg(target_os = "macos")]
        unsafe {
            let content_view: *mut AnyObject = msg_send![window, contentView];
            let bounds: NSRect = msg_send![content_view, bounds];
            let view_rect: NSRect =
                msg_send![content_view, convertRect: bounds, toView: ptr::null_mut::<AnyObject>()];
            let rect: NSRect = msg_send![window, convertRectToScreen: view_rect];
            let win_num: isize = msg_send![window, windowNumber];
            let display_h = CGDisplayBounds(CGMainDisplayID()).size.height;
            let ns_title: *mut AnyObject = msg_send![window, title];
            let title_str = nsstring_to_string(ns_title).unwrap_or_default();
            let title_utf8 = title_str.as_bytes();
            *out = win_num as f64;
            *out.add(1) = rect.origin.x;
            *out.add(2) = display_h - rect.max_y();
            *out.add(3) = title_utf8.len() as f64;
            if !title_utf8.is_empty() && title_bytes >= title_utf8.len() {
                require(!title.is_null(), "missing window title buffer")?;
                ptr::copy_nonoverlapping(title_utf8.as_ptr(), title, title_utf8.len());
            }
        }
        Ok(1)
    })
}

unsafe extern "C" fn sdl_hit_test_cb(
    _win: *mut SDL_Window,
    point: *const SDL_Point,
    data: *mut c_void,
) -> SDL_HitTestResult {
    catch_unwind(AssertUnwindSafe(|| {
        if point.is_null() || data.is_null() {
            return SDL_HITTEST_NORMAL;
        }
        let host = unsafe { &*data.cast::<MetalHost>() };
        let pt = unsafe { *point };
        host.hit_test(pt.x as f32, pt.y as f32)
    }))
    .unwrap_or(SDL_HITTEST_NORMAL)
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_set_hit_regions(
    w: u32,
    rects: *const f32,
    rect_bytes: usize,
    kinds: *const i32,
    kind_bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(w)?;
        let count = kind_bytes / size_of::<i32>();
        require(
            kind_bytes.is_multiple_of(size_of::<i32>())
                && rect_bytes == count * 4 * size_of::<f32>(),
            "hit regions and kinds disagree",
        )?;
        require(
            count == 0 || (!rects.is_null() && !kinds.is_null()),
            "missing hit regions",
        )?;
        let mut regions = Vec::with_capacity(count);
        for i in 0..count {
            let r = unsafe { std::slice::from_raw_parts(rects.add(i * 4), 4) };
            for &v in r {
                require(v.is_finite(), "invalid hit region")?;
            }
            require(r[2] >= 0.0 && r[3] >= 0.0, "invalid hit region size")?;
            let kind = unsafe { *kinds.add(i) };
            require(
                (SDL_HITTEST_NORMAL..=SDL_HITTEST_RESIZE_LEFT).contains(&kind),
                "invalid hit region kind",
            )?;
            regions.push(HitRegion {
                rect: SDL_FRect {
                    x: r[0],
                    y: r[1],
                    w: r[2],
                    h: r[3],
                },
                kind,
            });
        }
        let empty = regions.is_empty();
        *host.hit_regions.borrow_mut() = regions;
        if empty {
            require(
                unsafe { SDL_SetWindowHitTest(host.window.get(), None, ptr::null_mut()) },
                sdl_error(),
            )?;
        } else {
            require(
                unsafe {
                    SDL_SetWindowHitTest(
                        host.window.get(),
                        Some(sdl_hit_test_cb),
                        Rc::as_ptr(&host) as *mut c_void,
                    )
                },
                sdl_error(),
            )?;
        }
        Ok(1)
    })
}

/// Serials of `animate_frame`'s animations, so the end of one a later one
/// replaced is not taken for the end of the later one.
#[cfg(target_os = "macos")]
static ANIMATION_SERIAL: AtomicU64 = AtomicU64::new(0);

/// Moves and resizes `host`'s window to `frame` (screen coordinates) over the
/// time AppKit gives a resize of that distance. The call returns at once: the
/// frame changes step by step on the run loop, each step a resize the window
/// reports and redraws like a drag of its edge.
#[cfg(target_os = "macos")]
fn animate_frame(host: &Rc<MetalHost>, ns_win: *mut AnyObject, frame: NSRect) {
    let serial = ANIMATION_SERIAL.fetch_add(1, Ordering::Relaxed) + 1;
    host.animation.set(serial);
    let weak = Rc::downgrade(host);
    let ended = RcBlock::new(move || {
        if let Some(host) = weak.upgrade()
            && host.animation.get() == serial
        {
            host.animation.set(0);
        }
    });
    unsafe {
        let duration: f64 = msg_send![ns_win, animationResizeTime: frame];
        if resize_trace() {
            eprintln!(
                "[native-resize] animate t={:.3} to={:.0},{:.0} {:.0}x{:.0} over={:.3}",
                trace_now_ms(),
                frame.origin.x,
                frame.origin.y,
                frame.size.width,
                frame.size.height,
                duration
            );
        }
        let block = RcBlock::new(move |context: *mut AnyObject| {
            let _: () = msg_send![context, setDuration: duration];
            let animator: *mut AnyObject = msg_send![ns_win, animator];
            let _: () = msg_send![animator, setFrame: frame, display: Bool::YES];
        });
        let _: () = msg_send![
            class!(NSAnimationContext),
            runAnimationGroup: &*block,
            completionHandler: &*ended
        ];
    }
}

impl MetalHost {
    /// Ends `animate_frame`'s animation where it is, before the window is
    /// given a rect or size of its own: a frame set without the animator
    /// leaves the animation running, and its remaining steps take the window
    /// back towards where it was going (measured: a Tile asked part of the
    /// way through a zoom ended at the zoom's rect). Replacing it with a
    /// zero-length animation of the frame it has is what stops it.
    fn end_animation(&self) -> Result<(), String> {
        if self.animation.replace(0) == 0 {
            return Ok(());
        }
        // Nothing animates an iOS window's frame (`ys_window_animate_rect`).
        #[cfg(target_os = "ios")]
        return Ok(());
        #[cfg(target_os = "macos")]
        self.end_frame_animation()
    }

    #[cfg(target_os = "macos")]
    fn end_frame_animation(&self) -> Result<(), String> {
        let ns_win = self.native_window()?;
        unsafe {
            let here: NSRect = msg_send![ns_win, frame];
            let block = RcBlock::new(move |context: *mut AnyObject| {
                let _: () = msg_send![context, setDuration: 0.0f64];
                let animator: *mut AnyObject = msg_send![ns_win, animator];
                let _: () = msg_send![animator, setFrame: here, display: Bool::NO];
            });
            let _: () = msg_send![
                class!(NSAnimationContext),
                runAnimationGroup: &*block,
                completionHandler: ptr::null::<DynBlock<dyn Fn()>>()
            ];
        }
        Ok(())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_op(w: u32, op: c_int) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(w)?;
        let window = host.window.get();
        // A window asked to minimize or hide draws no frame for a size it is
        // given meanwhile (a zoom's steps go on through the Dock's
        // animation): the frame it owes is let go now, rather than holding
        // every window's Core Animation commits until the hold expires.
        match op {
            0 | 5 => {
                host.parked_at.set(media_time());
                if host.app.resize_waits_for(&host) {
                    host.app.release_resize(&host);
                }
            }
            1 | 2 | 4 => host.parked_at.set(0.0),
            _ => {}
        }
        match op {
            0 => require(unsafe { SDL_MinimizeWindow(window) }, sdl_error())?,
            1 => require(unsafe { SDL_MaximizeWindow(window) }, sdl_error())?,
            2 => require(unsafe { SDL_RestoreWindow(window) }, sdl_error())?,
            #[cfg(target_os = "macos")]
            3 => {
                let ns_win = host.native_window()?;
                unsafe {
                    let _: () = msg_send![ns_win, orderFront: ptr::null_mut::<AnyObject>()];
                }
            }
            // Bring to front without focus: an iOS window is always in front.
            #[cfg(target_os = "ios")]
            3 => require(unsafe { SDL_RaiseWindow(window) }, sdl_error())?,
            4 => require(unsafe { SDL_ShowWindow(window) }, sdl_error())?,
            5 => require(unsafe { SDL_HideWindow(window) }, sdl_error())?,
            6 => require(unsafe { SDL_RaiseWindow(window) }, sdl_error())?,
            _ => return Err("unknown window operation".to_string()),
        }
        Ok(1)
    })
}

/// Pauses the window's display link (`level` 0) or runs it (1) at its
/// screen's fastest rate (`native_loop.rs`, "Frames from the display
/// link"). The first call makes the link. 1 when the window has a link, 0
/// when it cannot have one (before macOS 14, or a window already closed
/// natively, as its parent's close takes a child): its frames are then the
/// caller's to pace, and the caller's loop goes on.
#[unsafe(no_mangle)]
pub extern "C" fn ys_window_frame_rate(w: u32, level: c_int) -> c_int {
    main_autorelease(-1, || {
        let Ok(host) = get_host(w) else {
            return Ok(0);
        };
        let Ok(ns_window) = host.native_window() else {
            return Ok(0);
        };
        let mut link = host.frame_link.get();
        if link.is_null() {
            if level <= 0 {
                return Ok(1);
            }
            link = unsafe { super::native_loop::make_frame_link(ns_window) };
            if link.is_null() {
                return Ok(0);
            }
            host.frame_link.set(link);
        }
        let max_hz = screen_max_hz(&host, ns_window);
        unsafe { super::native_loop::set_frame_link_rate(link, level, max_hz) };
        host.frame_link_level.set(level);
        host.frame_link_hz.set(max_hz);
        Ok(1)
    })
}

/// The fastest rate of the screen `ns_window` is on (Hz; 0 when it is on
/// none), or the test hooks' stand-in.
fn screen_max_hz(host: &MetalHost, ns_window: *mut AnyObject) -> f64 {
    let test = host.test_screen_hz.get();
    if test > 0.0 {
        return test;
    }
    unsafe {
        let screen: *mut AnyObject = msg_send![ns_window, screen];
        if screen.is_null() {
            0.0
        } else {
            let fps: isize = msg_send![screen, maximumFramesPerSecond];
            fps as f64
        }
    }
}

/// Keeps a running link's rate range at the fastest rate of the screen its
/// window is on now: a window dragged from a 120 Hz panel to a 60 Hz display
/// mid-animation (or back) has its range set again, not left at the rate of
/// the screen it was on when the link was asked to run.
fn follow_screen_rate(host: &MetalHost) {
    let link = host.frame_link.get();
    let level = host.frame_link_level.get();
    if link.is_null() || level <= 0 {
        return;
    }
    let Ok(ns_window) = host.native_window() else {
        return;
    };
    let max_hz = screen_max_hz(host, ns_window);
    if max_hz != host.frame_link_hz.get() {
        unsafe { super::native_loop::set_frame_link_rate(link, level, max_hz) };
        host.frame_link_hz.set(max_hz);
    }
}

/// The window's own display-link tick and frame, into `out` (f64s), after
/// setting a running link's rate range again if the window is now on a
/// screen of another rate (`follow_screen_rate`): the
/// vsync its link last ticked for and the target a frame drawn now is shown
/// at (ms, media clock; zeros before its first tick, or with no link), when
/// its newest frame was committed (ms; 0 before the first), and 1 while it
/// owes the OS the frame of a held resize. A window on another screen, or
/// at another rate, ticks for vsyncs of its own: a turn draws it once per
/// vsync of its own screen, whichever window's tick woke the loop. Then its
/// newest frame Metal reported shown (`ShownFrame`): when it was committed,
/// the vsync it was drawn for, when it was shown and when the shown frame
/// before it was (zeros before the first). How many it wrote.
///
/// # Safety
/// `out` must be valid for `bytes` bytes of f64 writes (or null when `bytes`
/// is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_frame(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let written = (bytes / size_of::<f64>()).min(8);
        // A window already closed natively (a parent's close takes its
        // children) has no link and no frame: zeros, not an error.
        let Ok(host) = get_host(w) else {
            for index in 0..written {
                unsafe { *out.add(index) = 0.0 };
            }
            return Ok(written as c_int);
        };
        follow_screen_rate(&host);
        let (vsync, target) = super::native_loop::link_tick(host.frame_link.get());
        host.collect_presented();
        let (committed, shown) = {
            let st = host.state.borrow();
            (st.last_commit_ms, st.shown_frame)
        };
        host.app.expire_resize();
        let held = host.app.resize_waits_for(&host);
        let values = [
            vsync,
            target,
            committed,
            if held { 1.0 } else { 0.0 },
            shown.committed,
            shown.tick_vsync,
            shown.shown,
            shown.before,
        ];
        let written = (bytes / size_of::<f64>()).min(values.len());
        for (index, value) in values.iter().take(written).enumerate() {
            unsafe { *out.add(index) = *value };
        }
        Ok(written as c_int)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_set_rect(
    w: u32,
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
) -> c_int {
    main_autorelease(-1, || {
        require(width > 0 && height > 0, "invalid window size")?;
        let host = get_host(w)?;
        let window = host.window.get();
        host.end_animation()?;
        host.hold_resize_to(width, height, RESIZE_HOLD_SECONDS);
        require(unsafe { SDL_SetWindowPosition(window, x, y) }, sdl_error())?;
        require(
            unsafe { SDL_SetWindowSize(window, width, height) },
            sdl_error(),
        )?;
        host.geometry()?;
        Ok(1)
    })
}

/// As `ys_window_set_rect`, with the frame changing over a moment as the
/// OS's own zoom does for a window with a system titlebar (a maximize, and
/// the way back). A window nobody sees (hidden, minimized) takes the rect at
/// once.
#[unsafe(no_mangle)]
pub extern "C" fn ys_window_animate_rect(
    w: u32,
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
) -> c_int {
    let hidden = main_autorelease(-1, || {
        require(width > 0 && height > 0, "invalid window size")?;
        let host = get_host(w)?;
        let flags = unsafe { SDL_GetWindowFlags(host.window.get()) };
        if (flags & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) != 0 {
            return Ok(1);
        }
        // An iOS window's frame is the system's to animate: it takes the
        // rect at once.
        #[cfg(target_os = "ios")]
        return Ok(1);
        #[cfg(target_os = "macos")]
        let ns_win = host.native_window()?;
        #[cfg(target_os = "macos")]
        unsafe {
            // SDL's rect is the content's, from the main display's top left;
            // AppKit's frame is from its bottom left.
            let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
            let main: *mut AnyObject = msg_send![screens, firstObject];
            require(!main.is_null(), "no display")?;
            let display: NSRect = msg_send![main, frame];
            let content = NSRect {
                origin: NSPoint {
                    x: f64::from(x),
                    y: display.size.height - f64::from(y) - f64::from(height),
                },
                size: NSSize {
                    width: f64::from(width),
                    height: f64::from(height),
                },
            };
            let frame: NSRect = msg_send![ns_win, frameRectForContentRect: content];
            animate_frame(&host, ns_win, frame);
        }
        #[cfg(target_os = "macos")]
        Ok(0)
    });
    match hidden {
        1 => ys_window_set_rect(w, x, y, width, height),
        0 => 1,
        failed => failed,
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_rect(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 4 * size_of::<f64>(),
            "short window rect",
        )?;
        let host = get_host(w)?;
        let window = host.window.get();
        let (mut x, mut y, mut width, mut height): (c_int, c_int, c_int, c_int) = (0, 0, 0, 0);
        require(
            unsafe { SDL_GetWindowPosition(window, &mut x, &mut y) },
            sdl_error(),
        )?;
        require(
            unsafe { SDL_GetWindowSize(window, &mut width, &mut height) },
            sdl_error(),
        )?;
        unsafe {
            *out = x as f64;
            *out.add(1) = y as f64;
            *out.add(2) = width as f64;
            *out.add(3) = height as f64;
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_display(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        require(
            !out.is_null() && bytes >= 9 * size_of::<f64>(),
            "short window display",
        )?;
        let host = get_host(w)?;
        let window = host.window.get();
        let display = unsafe { SDL_GetDisplayForWindow(window) };
        require(display != 0, sdl_error())?;
        let mut bounds = SDL_Rect::default();
        let mut usable = SDL_Rect::default();
        require(
            unsafe { SDL_GetDisplayBounds(display, &mut bounds) },
            sdl_error(),
        )?;
        require(
            unsafe { SDL_GetDisplayUsableBounds(display, &mut usable) },
            sdl_error(),
        )?;
        let scale = unsafe { SDL_GetWindowDisplayScale(window) };
        require(scale > 0.0, sdl_error())?;
        let values = [
            bounds.x, bounds.y, bounds.w, bounds.h, usable.x, usable.y, usable.w, usable.h,
        ];
        unsafe {
            for (i, &v) in values.iter().enumerate() {
                *out.add(i) = v as f64;
            }
            *out.add(8) = scale as f64;
            if bytes >= 10 * size_of::<f64>() {
                let mut hz = 0.0_f64;
                let ns_win = SDL_GetPointerProperty(
                    SDL_GetWindowProperties(window),
                    NATIVE_WINDOW_POINTER.as_ptr(),
                    ptr::null_mut(),
                )
                .cast::<AnyObject>();
                if !ns_win.is_null() {
                    let screen: *mut AnyObject = msg_send![ns_win, screen];
                    if !screen.is_null() {
                        let fps: isize = msg_send![screen, maximumFramesPerSecond];
                        hz = fps as f64;
                    }
                }
                if hz <= 0.0 {
                    let mode = SDL_GetCurrentDisplayMode(display);
                    if !mode.is_null() {
                        hz = (*mode).refresh_rate as f64;
                    }
                }
                *out.add(9) = if hz > 0.0 { hz } else { 0.0 };
            }
            // Four more values ask for the window's safe area (in window
            // points): what a notch, rounded corners or a home indicator
            // leave alone. A whole desktop window's is the window.
            if bytes >= 14 * size_of::<f64>() {
                let mut safe = SDL_Rect::default();
                require(SDL_GetWindowSafeArea(window, &mut safe), sdl_error())?;
                for (i, v) in [safe.x, safe.y, safe.w, safe.h].into_iter().enumerate() {
                    *out.add(10 + i) = v as f64;
                }
            }
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_set_title(w: u32, title: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!title.is_null() || bytes == 0, "missing window title")?;
        let slice = if bytes == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(title, bytes) }
        };
        require(!slice.contains(&0), "window title contains NUL")?;
        let cstr = CString::new(slice).map_err(|_| "window title contains NUL".to_string())?;
        let host = get_host(w)?;
        require(
            unsafe { SDL_SetWindowTitle(host.window.get(), cstr.as_ptr()) },
            sdl_error(),
        )?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_set_parent(w: u32, parent: u32, modal: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(w)?;
        let owner = if parent != 0 {
            Some(get_host(parent)?)
        } else {
            None
        };
        require(
            modal == 0 || owner.is_some(),
            "a modal window needs a parent",
        )?;
        if let Some(o) = &owner {
            require(
                Rc::ptr_eq(&o.app, &host.app),
                "parent window of another app",
            )?;
            let mut cursor = Some(Rc::clone(o));
            while let Some(above) = cursor {
                require(
                    !Rc::ptr_eq(&above, &host),
                    "a window cannot be parented under itself",
                )?;
                cursor = above
                    .parent_host
                    .borrow()
                    .as_ref()
                    .and_then(|w| w.upgrade());
            }
        }
        if modal == 0 {
            require(
                unsafe { SDL_SetWindowModal(host.window.get(), false) },
                sdl_error(),
            )?;
        }
        let parent_win = owner.as_ref().map_or(ptr::null_mut(), |o| o.window.get());
        require(
            unsafe { SDL_SetWindowParent(host.window.get(), parent_win) },
            sdl_error(),
        )?;
        host.set_parent_host(owner.as_ref());
        if modal != 0 {
            require(
                unsafe { SDL_SetWindowModal(host.window.get(), true) },
                sdl_error(),
            )?;
        }
        Ok(1)
    })
}

// ---------------------------------------------------------------------------
// Exported C ABI: Text input
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_text_input_active(h: u32) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        Ok(if unsafe { SDL_TextInputActive(host.window.get()) } {
            1
        } else {
            0
        })
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_text_input(
    h: u32,
    enabled: c_int,
    values: *const f64,
    n: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let win = host.window.get();
        if enabled == 0 {
            host.text_input_traits.set(0);
            if unsafe { SDL_TextInputActive(win) } {
                require(unsafe { SDL_StopTextInput(win) }, sdl_error())?;
            }
            return Ok(1);
        }
        if n == 0 {
            require(
                unsafe { SDL_SetTextInputArea(win, ptr::null(), 0) },
                sdl_error(),
            )?;
        } else {
            require(
                !values.is_null() && n >= 4 * size_of::<f64>(),
                "short text input rectangle",
            )?;
            let v = unsafe { std::slice::from_raw_parts(values, 4) };
            let rect = SDL_Rect {
                x: v[0] as c_int,
                y: v[1] as c_int,
                w: (v[2] as c_int).max(1),
                h: (v[3] as c_int).max(1),
            };
            require(unsafe { SDL_SetTextInputArea(win, &rect, 0) }, sdl_error())?;
        }
        // Started again only when it is stopped or its traits change: on iOS
        // a restart re-adds the keyboard's text field.
        if !unsafe { SDL_TextInputActive(win) } || host.text_input_traits.get() != enabled {
            start_text_input(win, enabled)?;
            #[cfg(target_os = "ios")]
            set_smart_text_traits(win, enabled & 2 != 0);
            host.text_input_traits.set(enabled);
        }
        Ok(1)
    })
}

/// Starts (or restarts) text input with the keyboard traits packed in
/// `word` (`packTextEntry` in `renderer/text-entry.ts`, documented at
/// `ys_host_text_input` in `abi.h`): bit 1 autocorrect off, bits 2–3
/// capitalization (0 sentences, 1 none, 2 words, 3 characters), bit 4 a
/// hidden password. A plain 1 is prose: SDL's defaults, as before traits.
fn start_text_input(win: *mut SDL_Window, word: c_int) -> Result<(), String> {
    if word == 1 {
        return require(unsafe { SDL_StartTextInput(win) }, sdl_error());
    }
    let props = unsafe { SDL_CreateProperties() };
    require(props != 0, sdl_error())?;
    let capitalization = match (word >> 2) & 3 {
        1 => SDL_CAPITALIZE_NONE,
        2 => SDL_CAPITALIZE_WORDS,
        3 => SDL_CAPITALIZE_LETTERS,
        _ => SDL_CAPITALIZE_SENTENCES,
    };
    let kind = if word & 16 != 0 {
        SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_HIDDEN
    } else {
        SDL_TEXTINPUT_TYPE_TEXT
    };
    let started = unsafe {
        SDL_SetNumberProperty(props, SDL_PROP_TEXTINPUT_TYPE_NUMBER.as_ptr(), kind)
            && SDL_SetNumberProperty(
                props,
                SDL_PROP_TEXTINPUT_CAPITALIZATION_NUMBER.as_ptr(),
                capitalization,
            )
            && SDL_SetBooleanProperty(
                props,
                SDL_PROP_TEXTINPUT_AUTOCORRECT_BOOLEAN.as_ptr(),
                word & 2 == 0,
            )
            && SDL_StartTextInputWithProperties(win, props)
    };
    let error = if started { None } else { Some(sdl_error()) };
    unsafe { SDL_DestroyProperties(props) };
    match error {
        None => Ok(()),
        Some(error) => Err(error),
    }
}

/// UIKit's smart quotes, smart dashes and smart insert/delete on SDL's
/// keyboard text field, which SDL's text input properties do not cover:
/// off for verbatim text (a typed `"` stays `"`, `--` stays `--`), the
/// system's default otherwise. SDL adds the field to its root view
/// controller's view; the keyboard reads the traits again on
/// `reloadInputViews`.
#[cfg(target_os = "ios")]
fn set_smart_text_traits(win: *mut SDL_Window, verbatim: bool) {
    // UITextSmart*Type: 0 default, 1 no.
    let value: isize = if verbatim { 1 } else { 0 };
    unsafe {
        let props = SDL_GetWindowProperties(win);
        let window = SDL_GetPointerProperty(
            props,
            SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER.as_ptr(),
            ptr::null_mut(),
        ) as *mut AnyObject;
        if window.is_null() {
            return;
        }
        let controller: *mut AnyObject = msg_send![window, rootViewController];
        if controller.is_null() {
            return;
        }
        let view: *mut AnyObject = msg_send![controller, view];
        if view.is_null() {
            return;
        }
        let subviews: *mut AnyObject = msg_send![view, subviews];
        let count: usize = msg_send![subviews, count];
        let field_class = class!(UITextField);
        for index in 0..count {
            let child: *mut AnyObject = msg_send![subviews, objectAtIndex: index];
            let is_field: Bool = msg_send![child, isKindOfClass: field_class];
            if !is_field.as_bool() {
                continue;
            }
            let _: () = msg_send![child, setSmartQuotesType: value];
            let _: () = msg_send![child, setSmartDashesType: value];
            let _: () = msg_send![child, setSmartInsertDeleteType: value];
            let _: () = msg_send![child, reloadInputViews];
        }
    }
}

// ---------------------------------------------------------------------------
// Exported C ABI: Delegation to macOS Rust peers (file drag, print, panels, AX)
// ---------------------------------------------------------------------------

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_export(
    h: u32,
    name: *const u8,
    name_bytes: usize,
    bytes: *const u8,
    count: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        let rc = unsafe {
            file_drag::yore_file_drag_begin_file(
                host.file_drag.get(),
                name,
                name_bytes,
                bytes,
                count,
            )
        };
        require(rc >= 0, macos_last_error_or("invalid export filename"))?;
        Ok(rc)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_files_export(
    h: u32,
    metadata: *const u8,
    metadata_size: usize,
    bytes: *const u8,
    count: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        let rc = unsafe {
            file_drag::yore_file_drag_begin_entries(
                host.file_drag.get(),
                metadata,
                metadata_size,
                bytes,
                count,
            )
        };
        require(rc >= 0, macos_last_error_or("invalid export metadata"))?;
        Ok(rc)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_file_export_pending(h: u32) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        if file_drag::yore_file_drag_pending(host.file_drag.get()) != 0 {
            return Ok(1);
        }
        let failure = file_drag::yore_file_drag_failure(host.file_drag.get());
        if !failure.is_null() {
            let msg = unsafe { CStr::from_ptr(failure) }
                .to_string_lossy()
                .into_owned();
            return Err(msg);
        }
        Ok(0)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_print_pdf(
    h: u32,
    pdf: *const u8,
    count: usize,
    title: *const u8,
    title_bytes: usize,
    destination: *const u8,
    destination_bytes: usize,
    landscape: c_int,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        require(!pdf.is_null() && count > 0, "missing print document")?;
        let started = unsafe {
            print::yore_print_pdf(
                host.print_handle.get(),
                pdf,
                count,
                title,
                title_bytes,
                if landscape != 0 { 1 } else { 0 },
                destination,
                destination_bytes,
            )
        };
        if started != 1 {
            let failure = print::yore_print_failure(host.print_handle.get());
            let msg = if failure.is_null() {
                "print failed".to_string()
            } else {
                unsafe { CStr::from_ptr(failure) }
                    .to_string_lossy()
                    .into_owned()
            };
            return Err(msg);
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_print_status(h: u32) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        if print::yore_print_pending(host.print_handle.get()) != 0 {
            return Ok(2);
        }
        let failure = print::yore_print_failure(host.print_handle.get());
        if !failure.is_null() {
            let msg = unsafe { CStr::from_ptr(failure) }
                .to_string_lossy()
                .into_owned();
            return Err(msg);
        }
        Ok(
            if print::yore_print_completed(host.print_handle.get()) != 0 {
                1
            } else {
                0
            },
        )
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_panel_open(h: u32, json: *const u8, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let window = if h != 0 {
            let host = get_host(h)?;
            host.native_window()?.cast::<c_void>()
        } else {
            ptr::null_mut()
        };
        require(!json.is_null() && bytes > 0, "missing file panel request")?;
        let started = unsafe { file_panels::yore_file_panels_open(json, bytes, window) };
        if started != 1 {
            let failure = file_panels::yore_file_panels_failure();
            let msg = if failure.is_null() {
                "file panel failed".to_string()
            } else {
                unsafe { CStr::from_ptr(failure) }
                    .to_string_lossy()
                    .into_owned()
            };
            return Err(msg);
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_panel_status(out: *mut u8, cap: usize) -> c_int {
    main_autorelease(-1, || {
        let state = file_panels::yore_file_panels_state();
        require(state != -2, "no file panel is open")?;
        if state == 0 {
            return Ok(0);
        }
        if state == 2 {
            file_panels::yore_file_panels_finish();
            return Ok(2);
        }
        let mut needed: u32 = 0;
        let rc = unsafe { file_panels::yore_file_panels_paths_json(out, cap, &mut needed) };
        if rc == 3 {
            require(
                !out.is_null() && cap >= 4,
                "file panel result buffer too small",
            )?;
            unsafe { ptr::copy_nonoverlapping(needed.to_le_bytes().as_ptr(), out, 4) };
            return Ok(3);
        }
        require(
            rc == 1,
            macos_last_error_or("file panel paths are not encodable"),
        )?;
        file_panels::yore_file_panels_finish();
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_file_panel_cancel() -> c_int {
    main_boundary(-1, || {
        if file_panels::yore_file_panels_state() != 0 {
            return Ok(0);
        }
        file_panels::yore_file_panels_cancel();
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_trash(
    path: *const u8,
    path_bytes: usize,
    out: *mut u8,
    cap: usize,
) -> c_int {
    main_autorelease(-1, || {
        let length = unsafe { file_panels::yore_file_panels_trash(path, path_bytes, out, cap) };
        require(length >= 0, macos_last_error_or("move to trash failed"))?;
        Ok(length)
    })
}

pub type YoreTextGeometry = Option<extern "C" fn(f64, f64, f64, f64, f64, *mut f64) -> c_int>;
pub type YoreAccessibleFrame = Option<extern "C" fn(f64, f64, *mut f64) -> c_int>;

extern "C" fn text_geometry_no_ctx(
    kind: f64,
    token: f64,
    revision: f64,
    first: f64,
    second: f64,
    result: *mut f64,
    ctx: *mut c_void,
) -> c_int {
    if ctx.is_null() {
        return 0;
    }
    let f: extern "C" fn(f64, f64, f64, f64, f64, *mut f64) -> c_int =
        unsafe { std::mem::transmute(ctx) };
    f(kind, token, revision, first, second, result)
}

extern "C" fn ax_frame_no_ctx(root: f64, widget: f64, out: *mut f64, ctx: *mut c_void) -> c_int {
    if ctx.is_null() {
        return 0;
    }
    let f: extern "C" fn(f64, f64, *mut f64) -> c_int = unsafe { std::mem::transmute(ctx) };
    f(root, widget, out)
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_text_geometry(h: u32, query: YoreTextGeometry) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let rc = match query {
            Some(f) => text_accessibility::yore_text_ax_set_geometry(
                host.text_accessibility.get(),
                Some(text_geometry_no_ctx),
                f as *mut c_void,
            ),
            None => text_accessibility::yore_text_ax_set_geometry(
                host.text_accessibility.get(),
                None,
                ptr::null_mut(),
            ),
        };
        require(rc == 1, macos_last_error_or("text geometry failed"))?;
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_text_geometry_context(
    h: u32,
    query: text_accessibility::TextAxGeometryCallback,
    context: *mut c_void,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let rc = text_accessibility::yore_text_ax_set_geometry(
            host.text_accessibility.get(),
            query,
            context,
        );
        require(rc == 1, macos_last_error_or("text geometry failed"))?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_accessibility_frames(h: u32, query: YoreAccessibleFrame) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        match query {
            Some(f) => accessibility_tree::yore_ax_tree_set_frame(
                host.accessibility_tree.get(),
                Some(ax_frame_no_ctx),
                f as *mut c_void,
            ),
            None => accessibility_tree::yore_ax_tree_set_frame(
                host.accessibility_tree.get(),
                None,
                ptr::null_mut(),
            ),
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_accessibility_frames_context(
    h: u32,
    query: accessibility_tree::AxTreeFrameCallback,
    context: *mut c_void,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        accessibility_tree::yore_ax_tree_set_frame(host.accessibility_tree.get(), query, context);
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_accessibility_tree(
    h: u32,
    json: *const u8,
    count: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        let rc = unsafe {
            accessibility_tree::yore_ax_tree_apply_json(host.accessibility_tree.get(), json, count)
        };
        require(rc == 1, macos_last_error_or("invalid accessibility tree"))?;
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_text_accessibility(
    h: u32,
    json: *const u8,
    count: usize,
) -> c_int {
    main_autorelease(-1, || {
        let host = get_host(h)?;
        let rc = unsafe {
            text_accessibility::yore_text_ax_update_json(host.text_accessibility.get(), json, count)
        };
        require(
            rc == 1,
            macos_last_error_or("invalid accessibility snapshot"),
        )?;
        Ok(1)
    })
}
