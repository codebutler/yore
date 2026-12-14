//! macOS AppKit platform peers in Rust.
//!
//! Replaces the seven standalone Objective-C++ AppKit subsystems previously
//! compiled into `libyore-skia`:
//! - `print.rs` (`sdk/platform/native/skia/print.{h,mm}`)
//! - `file_panels.rs` (`sdk/platform/native/macos/file-panels.{h,mm}`)
//! - `menu_bar.rs` (`sdk/platform/native/macos/menu-bar.{h,mm}`)
//! - `file_drag.rs` (`sdk/platform/native/skia/file-drag.{h,mm}`)
//! - `file_receive.rs` (`sdk/platform/native/skia/file-receive.{h,mm}`)
//! - `text_accessibility.rs` (`sdk/platform/native/skia/text-accessibility.{h,mm}`)
//! - `accessibility_tree.rs` (`sdk/platform/native/skia/accessibility-tree.{h,mm}`)

pub mod accessibility_tree;
pub mod file_drag;
pub mod file_panels;
pub mod file_receive;
pub mod menu_bar;
pub mod print;
pub mod script_guard;
pub mod text_accessibility;

use std::cell::RefCell;
use std::ffi::{CStr, CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{Encode, Encoding, RefEncode, class, msg_send};

pub(crate) const NS_UTF8_STRING_ENCODING: usize = 4;
pub(crate) const NS_NOT_FOUND: usize = isize::MAX as usize;

#[repr(C)]
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct NSPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct NSSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct NSRect {
    pub origin: NSPoint,
    pub size: NSSize,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct NSRange {
    pub location: usize,
    pub length: usize,
}

impl NSRect {
    pub const ZERO: Self = Self {
        origin: NSPoint { x: 0.0, y: 0.0 },
        size: NSSize {
            width: 0.0,
            height: 0.0,
        },
    };

    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            origin: NSPoint { x, y },
            size: NSSize { width, height },
        }
    }

    pub fn min_x(self) -> f64 {
        self.origin.x
    }

    pub fn min_y(self) -> f64 {
        self.origin.y
    }

    pub fn max_x(self) -> f64 {
        self.origin.x + self.size.width
    }

    pub fn max_y(self) -> f64 {
        self.origin.y + self.size.height
    }

    pub fn intersects(self, other: Self) -> bool {
        if self.size.width <= 0.0
            || self.size.height <= 0.0
            || other.size.width <= 0.0
            || other.size.height <= 0.0
        {
            return false;
        }
        self.min_x() < other.max_x()
            && other.min_x() < self.max_x()
            && self.min_y() < other.max_y()
            && other.min_y() < self.max_y()
    }
}

impl NSRange {
    pub const NOT_FOUND: Self = Self {
        location: NS_NOT_FOUND,
        length: 0,
    };

    pub const fn new(location: usize, length: usize) -> Self {
        Self { location, length }
    }

    pub const fn max_range(self) -> usize {
        self.location.saturating_add(self.length)
    }
}

unsafe impl Encode for NSPoint {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

unsafe impl RefEncode for NSPoint {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSSize {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

unsafe impl RefEncode for NSSize {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSRect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[NSPoint::ENCODING, NSSize::ENCODING]);
}

unsafe impl RefEncode for NSRect {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

unsafe impl Encode for NSRange {
    const ENCODING: Encoding = Encoding::Struct("_NSRange", &[usize::ENCODING, usize::ENCODING]);
}

unsafe impl RefEncode for NSRange {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    pub(crate) static NSLocalizedDescriptionKey: *mut AnyObject;
    pub(crate) static NSPOSIXErrorDomain: *mut AnyObject;
    pub(crate) static NSPrintSaveJob: *mut AnyObject;
    pub(crate) static NSPrintJobSavingURL: *mut AnyObject;
    pub(crate) static NSPasteboardTypeFileURL: *mut AnyObject;
    pub(crate) static NSPasteboardURLReadingFileURLsOnlyKey: *mut AnyObject;
    pub(crate) static NSURLIsAliasFileKey: *mut AnyObject;
    pub(crate) static NSAccessibilityTextFieldRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTextAreaRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySecureTextFieldSubrole: *mut AnyObject;
    pub(crate) static NSAccessibilityTabButtonSubrole: *mut AnyObject;
    pub(crate) static NSAccessibilityFocusedUIElementChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityValueChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilitySelectedTextChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityUIElementDestroyedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityLayoutChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilityButtonRole: *mut AnyObject;
    pub(crate) static NSAccessibilityLinkRole: *mut AnyObject;
    pub(crate) static NSAccessibilityCheckBoxRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRadioButtonRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRadioGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySliderRole: *mut AnyObject;
    pub(crate) static NSAccessibilityProgressIndicatorRole: *mut AnyObject;
    pub(crate) static NSAccessibilityImageRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySplitterRole: *mut AnyObject;
    pub(crate) static NSAccessibilityStaticTextRole: *mut AnyObject;
    pub(crate) static NSAccessibilityListRole: *mut AnyObject;
    pub(crate) static NSAccessibilityOutlineRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRowRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTableRole: *mut AnyObject;
    pub(crate) static NSAccessibilityCellRole: *mut AnyObject;
    pub(crate) static NSAccessibilityMenuRole: *mut AnyObject;
    pub(crate) static NSAccessibilityMenuItemRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTabGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilityToolbarRole: *mut AnyObject;

    pub(crate) fn NSAccessibilityPostNotification(
        element: *mut AnyObject,
        notification: *mut AnyObject,
    );
}

#[link(name = "Foundation", kind = "framework")]
unsafe extern "C" {
    pub(crate) fn NSTemporaryDirectory() -> *mut AnyObject;
}

unsafe extern "C" {
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(queue: *mut c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
}

/// Schedules a closure to run asynchronously on GCD's main queue.
pub(crate) fn dispatch_main<F: FnOnce() + Send + 'static>(f: F) {
    extern "C" fn trampoline<F: FnOnce()>(ctx: *mut c_void) {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let boxed: Box<F> = unsafe { Box::from_raw(ctx.cast::<F>()) };
            boxed();
        }));
    }
    let ptr = Box::into_raw(Box::new(f)).cast::<c_void>();
    unsafe {
        let queue = ptr::addr_of!(_dispatch_main_q) as *mut c_void;
        dispatch_async_f(queue, ptr, trampoline::<F>);
    }
}

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::default());
}

pub(crate) fn clear_last_error() {
    LAST_ERROR.with(|slot| {
        *slot.borrow_mut() = CString::default();
    });
}

pub(crate) fn set_last_error(message: impl AsRef<str>) {
    let cleaned = message.as_ref().replace('\0', " ");
    let cstr = CString::new(cleaned).unwrap_or_default();
    LAST_ERROR.with(|slot| {
        *slot.borrow_mut() = cstr;
    });
}

pub(crate) fn ffi_guard<R, F: FnOnce() -> R>(fallback: R, f: F) -> R {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(value) => value,
        Err(_) => {
            set_last_error("rust panic across native FFI boundary");
            fallback
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_macos_last_error() -> *const c_char {
    LAST_ERROR.with(|slot| slot.borrow().as_ptr())
}

/// Helper to create a retained `NSString` from a Rust `&str`.
pub(crate) unsafe fn nsstring(s: &str) -> Retained<AnyObject> {
    let alloc: *mut AnyObject = unsafe { msg_send![class!(NSString), alloc] };
    let obj: *mut AnyObject = unsafe {
        msg_send![
            alloc,
            initWithBytes: s.as_ptr().cast::<c_void>(),
            length: s.len(),
            encoding: NS_UTF8_STRING_ENCODING
        ]
    };
    assert!(!obj.is_null(), "NSString allocation failed");
    unsafe { Retained::from_raw(obj).expect("non-null NSString") }
}

/// Helper to create a retained `NSString` from a single UTF-16 code unit.
pub(crate) unsafe fn nsstring_from_unichar(ch: u16) -> Retained<AnyObject> {
    let alloc: *mut AnyObject = unsafe { msg_send![class!(NSString), alloc] };
    let obj: *mut AnyObject = unsafe {
        msg_send![
            alloc,
            initWithCharacters: (&ch as *const u16),
            length: 1usize
        ]
    };
    assert!(!obj.is_null(), "NSString unichar allocation failed");
    unsafe { Retained::from_raw(obj).expect("non-null NSString") }
}

/// Reads an `NSString*` into a Rust `String`. Returns `None` if null or non-UTF8.
pub(crate) unsafe fn nsstring_to_string(obj: *mut AnyObject) -> Option<String> {
    if obj.is_null() {
        return None;
    }
    let data: *mut AnyObject =
        unsafe { msg_send![obj, dataUsingEncoding: NS_UTF8_STRING_ENCODING] };
    if data.is_null() {
        return None;
    }
    let len: usize = unsafe { msg_send![data, length] };
    if len == 0 {
        return Some(String::new());
    }
    let ptr: *const c_void = unsafe { msg_send![data, bytes] };
    if ptr.is_null() {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), len) };
    String::from_utf8(bytes.to_vec()).ok()
}

/// Helper to create a retained `NSData` copying a byte slice.
pub(crate) unsafe fn nsdata(bytes: &[u8]) -> Retained<AnyObject> {
    let alloc: *mut AnyObject = unsafe { msg_send![class!(NSData), alloc] };
    let ptr = if bytes.is_empty() {
        ptr::null()
    } else {
        bytes.as_ptr().cast::<c_void>()
    };
    let obj: *mut AnyObject = unsafe { msg_send![alloc, initWithBytes: ptr, length: bytes.len()] };
    assert!(!obj.is_null(), "NSData allocation failed");
    unsafe { Retained::from_raw(obj).expect("non-null NSData") }
}

/// Creates a retained `NSURL` from a file path.
pub(crate) unsafe fn nsurl_file_path(path: &str, is_dir: bool) -> Retained<AnyObject> {
    let ns_path = unsafe { nsstring(path) };
    let raw: *mut AnyObject = unsafe {
        msg_send![
            class!(NSURL),
            fileURLWithPath: &*ns_path,
            isDirectory: Bool::new(is_dir)
        ]
    };
    unsafe { Retained::retain(raw).expect("non-null NSURL") }
}

/// Creates a retained `NSError` with domain, code, and optional localized description.
pub(crate) unsafe fn nserror_domain_message(
    domain: *mut AnyObject,
    code: isize,
    message: Option<&str>,
) -> Retained<AnyObject> {
    let user_info: Option<Retained<AnyObject>> = message.map(|msg| {
        let value = unsafe { nsstring(msg) };
        let key = unsafe { NSLocalizedDescriptionKey };
        let dict: *mut AnyObject =
            unsafe { msg_send![class!(NSDictionary), dictionaryWithObject: &*value, forKey: key] };
        unsafe { Retained::retain(dict).expect("non-null NSDictionary") }
    });
    let user_info_ptr = user_info
        .as_deref()
        .map_or(ptr::null_mut(), |d| d as *const AnyObject as *mut AnyObject);
    let raw: *mut AnyObject = unsafe {
        msg_send![
            class!(NSError),
            errorWithDomain: domain,
            code: code,
            userInfo: user_info_ptr
        ]
    };
    unsafe { Retained::retain(raw).expect("non-null NSError") }
}

/// Extracts `localizedDescription` from an `NSError*`, if non-null.
pub(crate) unsafe fn nserror_description(err: *mut AnyObject) -> Option<String> {
    if err.is_null() {
        return None;
    }
    let desc: *mut AnyObject = unsafe { msg_send![err, localizedDescription] };
    unsafe { nsstring_to_string(desc) }
}

/// Extracts `reason` or `name` from a caught `objc2::exception::Exception`.
pub(crate) unsafe fn nsexception_message(exc: *mut AnyObject) -> String {
    if exc.is_null() {
        return "Objective-C exception".to_string();
    }
    let reason: *mut AnyObject = unsafe { msg_send![exc, reason] };
    if let Some(s) = unsafe { nsstring_to_string(reason) }
        && !s.is_empty()
    {
        return s;
    }
    let name: *mut AnyObject = unsafe { msg_send![exc, name] };
    unsafe { nsstring_to_string(name) }.unwrap_or_else(|| "Objective-C exception".to_string())
}

/// Returns `NSThread.isMainThread`.
pub(crate) unsafe fn is_main_thread() -> bool {
    let main: Bool = unsafe { msg_send![class!(NSThread), isMainThread] };
    main.as_bool()
}

/// Returns `[NSApplication sharedApplication]`.
pub(crate) unsafe fn ns_app() -> *mut AnyObject {
    unsafe { msg_send![class!(NSApplication), sharedApplication] }
}

/// Writes a NUL-terminated UTF-8 buffer into `out`, returning:
/// - `1` on success
/// - `3` when `cap < data.len() + 1` (writing required size into `*needed`)
/// - `-1` on invalid buffer/overflow
pub(crate) unsafe fn write_nul_buffer(
    data: &[u8],
    out: *mut u8,
    cap: usize,
    needed: *mut u32,
) -> i32 {
    let required = match data
        .len()
        .checked_add(1)
        .and_then(|n| u32::try_from(n).ok())
    {
        Some(n) => n,
        None => {
            set_last_error("result buffer size overflow");
            return -1;
        }
    };
    if out.is_null() || cap < required as usize {
        if !needed.is_null() {
            unsafe { *needed = required };
        }
        return 3;
    }
    if !data.is_empty() {
        unsafe { ptr::copy_nonoverlapping(data.as_ptr(), out, data.len()) };
    }
    unsafe { *out.add(data.len()) = 0 };
    1
}

/// Validates a UTF-8 byte slice from C pointer + length.
pub(crate) unsafe fn utf8_from_raw<'a>(ptr: *const u8, len: usize) -> Option<&'a str> {
    if len == 0 {
        return Some("");
    }
    if ptr.is_null() {
        return None;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice).ok()
}

/// Converts a `CStr` name to a `&CStr` safely (helper for `ClassBuilder` ivars).
#[allow(dead_code)]
pub(crate) fn cstr_from_bytes(bytes: &[u8]) -> &CStr {
    CStr::from_bytes_with_nul(bytes).expect("valid CStr")
}

/// Wrapper for `Retained<AnyObject>` sent across threads when Objective-C
/// guarantees thread-safety (e.g., `NSURL`, `NSArray` of immutable items).
pub(crate) struct SendRetained(pub Retained<AnyObject>);
unsafe impl Send for SendRetained {}
unsafe impl Sync for SendRetained {}
