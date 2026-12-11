//! macOS native test/probe helpers in Rust (`feature = "probes"` / `feature = "probe-text-ax"`).
//!
//! Replaces the Objective-C++ and C++ test probes previously under `scripts/native/`:
//! - `text_accessibility_probe.rs` (`scripts/native/text-accessibility-probe.mm`)
//! - `text_clipboard_probe.rs` (`scripts/native/text-clipboard-probe.mm`)
//! - `resize_smoke.rs` (`scripts/native/resize-smoke.mm`)
//! - `ax_inprocess.rs` (`scripts/native/ax-inprocess.test.mm`)
//! - `file_drag_input.rs` (`scripts/native/file-drag-input.test.mm`)
//! - `text_event_probe.rs` (`scripts/native/text-event-probe.cc`)
//!
//! Kept strictly behind the opt-in `probes` / `probe-text-ax` Cargo features so
//! production `libyore_native.a` / `libyore-skia.dylib` carries zero test symbols.

pub mod text_accessibility_probe;

#[cfg(feature = "probes")]
pub mod ax_inprocess;
#[cfg(feature = "probes")]
pub mod file_drag_input;
#[cfg(feature = "probes")]
pub mod resize_smoke;
#[cfg(feature = "probes")]
pub mod text_clipboard_probe;
#[cfg(feature = "probes")]
pub mod text_event_probe;

use std::ffi::c_void;
use std::ptr;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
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

    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            origin: NSPoint { x, y },
            size: NSSize { width, height },
        }
    }
}

impl NSRange {
    pub const fn new(location: usize, length: usize) -> Self {
        Self { location, length }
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
    pub(crate) static NSApp: *mut AnyObject;
}

/// Creates a retained `NSString` from a UTF-8 byte buffer (preserving embedded NULs).
///
/// # Safety
/// `bytes` must be valid for reads of `length` bytes when `length > 0`.
pub unsafe fn nsstring_from_bytes(
    bytes: *const c_void,
    length: usize,
) -> Option<Retained<AnyObject>> {
    let alloc: *mut AnyObject = unsafe { msg_send![class!(NSString), alloc] };
    let ptr = if length == 0 { ptr::null() } else { bytes };
    let obj: *mut AnyObject = unsafe {
        msg_send![
            alloc,
            initWithBytes: ptr,
            length: length,
            encoding: NS_UTF8_STRING_ENCODING
        ]
    };
    unsafe { Retained::from_raw(obj) }
}

/// Creates a retained `NSString` from a Rust `&str`.
///
/// # Safety
/// Must be called within a valid Objective-C runtime context.
pub unsafe fn nsstring(s: &str) -> Retained<AnyObject> {
    unsafe { nsstring_from_bytes(s.as_ptr().cast::<c_void>(), s.len()) }
        .expect("NSString allocation failed")
}

/// Reads an `NSString*` into a Rust `String`.
///
/// # Safety
/// `obj` must be null or a valid `NSString` pointer.
pub unsafe fn nsstring_to_string(obj: *mut AnyObject) -> Option<String> {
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
    Some(String::from_utf8_lossy(bytes).into_owned())
}

/// Creates a retained `NSData` copying a byte slice.
///
/// # Safety
/// Must be called within a valid Objective-C runtime context.
#[cfg(feature = "probes")]
pub unsafe fn nsdata(bytes: &[u8]) -> Retained<AnyObject> {
    let alloc: *mut AnyObject = unsafe { msg_send![class!(NSData), alloc] };
    let ptr = if bytes.is_empty() {
        ptr::null()
    } else {
        bytes.as_ptr().cast::<c_void>()
    };
    let obj: *mut AnyObject = unsafe { msg_send![alloc, initWithBytes: ptr, length: bytes.len()] };
    unsafe { Retained::from_raw(obj).expect("NSData allocation failed") }
}

/// Wrapper for `Retained<AnyObject>` stored in synchronized globals.
#[cfg(feature = "probes")]
pub struct SendRetained(pub Retained<AnyObject>);
#[cfg(feature = "probes")]
unsafe impl Send for SendRetained {}
#[cfg(feature = "probes")]
unsafe impl Sync for SendRetained {}
