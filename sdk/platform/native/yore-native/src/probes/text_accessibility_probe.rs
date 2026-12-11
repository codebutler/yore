//! AppKit text-accessibility probe (`scripts/native/text-accessibility-probe.mm`).
//!
//! Exercises the focused text-editing `NSAccessibilityElement` exposed by the
//! native desktop window from inside the same process.

use std::ffi::{c_int, c_void};
use std::mem::size_of;
use std::ptr;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send, sel};

use super::{NS_NOT_FOUND, NSApp, NSPoint, NSRange, NSRect, nsstring_from_bytes};

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    static NSAccessibilityTextFieldRole: *mut AnyObject;
}

unsafe fn find_window(window_id: c_int) -> *mut AnyObject {
    let app = unsafe { NSApp };
    if app.is_null() {
        return ptr::null_mut();
    }
    let windows: *mut AnyObject = unsafe { msg_send![app, windows] };
    if windows.is_null() {
        return ptr::null_mut();
    }
    let count: usize = unsafe { msg_send![windows, count] };
    for i in 0..count {
        let window: *mut AnyObject = unsafe { msg_send![windows, objectAtIndex: i] };
        if window.is_null() {
            continue;
        }
        let num: isize = unsafe { msg_send![window, windowNumber] };
        if num == window_id as isize {
            return window;
        }
    }
    ptr::null_mut()
}

unsafe fn last_ax_child(window: *mut AnyObject) -> *mut AnyObject {
    if window.is_null() {
        return ptr::null_mut();
    }
    let view: *mut AnyObject = unsafe { msg_send![window, contentView] };
    if view.is_null() {
        return ptr::null_mut();
    }
    let children: *mut AnyObject = unsafe { msg_send![view, accessibilityChildren] };
    if children.is_null() {
        return ptr::null_mut();
    }
    unsafe { msg_send![children, lastObject] }
}

#[unsafe(no_mangle)]
pub extern "C" fn ax_select(window_id: c_int, start: usize, length: usize) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let element = unsafe { last_ax_child(window) };
        if element.is_null() {
            return 0;
        }
        let role: *mut AnyObject = unsafe { msg_send![element, accessibilityRole] };
        if role.is_null() {
            return 0;
        }
        let is_tf: Bool = unsafe { msg_send![role, isEqualToString: NSAccessibilityTextFieldRole] };
        if !is_tf.as_bool() {
            return 0;
        }
        let _: () = unsafe {
            msg_send![element, setAccessibilitySelectedTextRange: NSRange::new(start, length)]
        };
        1
    })
}

/// # Safety
/// `bytes` must be valid for reads of `length` UTF-8 bytes when `length > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_replace(
    window_id: c_int,
    bytes: *const c_void,
    length: usize,
) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let element = unsafe { last_ax_child(window) };
        let text = unsafe { nsstring_from_bytes(bytes, length) };
        if element.is_null() {
            return 0;
        }
        let Some(text) = text else {
            return 0;
        };
        let _: () = unsafe { msg_send![element, setAccessibilitySelectedText: &*text] };
        1
    })
}

/// # Safety
/// `out` must be valid for writes of `bytes` bytes when non-empty.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_ranges(window_id: c_int, out: *mut f64, bytes: usize) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let element = unsafe { last_ax_child(window) };
        if element.is_null() {
            return 0;
        }
        let ranges: *mut AnyObject = unsafe { msg_send![element, accessibilitySelectedTextRanges] };
        if ranges.is_null() {
            return 0;
        }
        let count: usize = unsafe { msg_send![ranges, count] };
        if bytes < count.saturating_mul(2).saturating_mul(size_of::<f64>()) {
            return -2;
        }
        for i in 0..count {
            let val: *mut AnyObject = unsafe { msg_send![ranges, objectAtIndex: i] };
            let range: NSRange = unsafe { msg_send![val, rangeValue] };
            unsafe {
                *out.add(i * 2) = range.location as f64;
                *out.add(i * 2 + 1) = range.length as f64;
            }
        }
        count as c_int
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ax_select_multiple(window_id: c_int) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let element = unsafe { last_ax_child(window) };
        if element.is_null() {
            return 0;
        }
        let v0: *mut AnyObject =
            unsafe { msg_send![class!(NSValue), valueWithRange: NSRange::new(4, 3)] };
        let v1: *mut AnyObject =
            unsafe { msg_send![class!(NSValue), valueWithRange: NSRange::new(0, 3)] };
        let arr: *mut AnyObject =
            unsafe { msg_send![class!(NSMutableArray), arrayWithCapacity: 2usize] };
        let _: () = unsafe { msg_send![arr, addObject: v0] };
        let _: () = unsafe { msg_send![arr, addObject: v1] };
        let _: () = unsafe { msg_send![element, setAccessibilitySelectedTextRanges: arr] };
        1
    })
}

/// # Safety
/// `out` must be valid for writes of `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_line(
    window_id: c_int,
    index: c_int,
    out: *mut f64,
    bytes: usize,
) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return -2;
        }
        let element = unsafe { last_ax_child(window) };
        if element.is_null() {
            return -2;
        }
        let allowed: Bool = unsafe {
            msg_send![element, isAccessibilitySelectorAllowed: sel!(accessibilityLineForIndex:)]
        };
        if !allowed.as_bool() {
            return -2;
        }
        let line: isize = unsafe { msg_send![element, accessibilityLineForIndex: index as isize] };
        if line == NS_NOT_FOUND as isize {
            return -1;
        }
        if bytes < 2 * size_of::<f64>() {
            return -3;
        }
        let range: NSRange = unsafe { msg_send![element, accessibilityRangeForLine: line] };
        unsafe {
            *out = range.location as f64;
            *out.add(1) = range.length as f64;
        }
        line as c_int
    })
}

/// # Safety
/// `out` must be valid for writes of `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_frame(
    window_id: c_int,
    start: usize,
    length: usize,
    out: *mut f64,
    bytes: usize,
) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let view: *mut AnyObject = unsafe { msg_send![window, contentView] };
        let element = unsafe { last_ax_child(window) };
        if view.is_null() || element.is_null() {
            return 0;
        }
        let allowed: Bool = unsafe {
            msg_send![element, isAccessibilitySelectorAllowed: sel!(accessibilityFrameForRange:)]
        };
        if !allowed.as_bool() {
            return 0;
        }
        if bytes < 4 * size_of::<f64>() {
            return -1;
        }
        let screen: NSRect =
            unsafe { msg_send![element, accessibilityFrameForRange: NSRange::new(start, length)] };
        if screen == NSRect::ZERO {
            return 0;
        }
        let win_rect: NSRect = unsafe { msg_send![window, convertRectFromScreen: screen] };
        let mut local: NSRect = unsafe {
            msg_send![view, convertRect: win_rect, fromView: ptr::null_mut::<AnyObject>()]
        };
        let is_flipped: Bool = unsafe { msg_send![view, isFlipped] };
        if !is_flipped.as_bool() {
            let bounds: NSRect = unsafe { msg_send![view, bounds] };
            local.origin.y = bounds.size.height - (local.origin.y + local.size.height);
        }
        unsafe {
            *out = local.origin.x;
            *out.add(1) = local.origin.y;
            *out.add(2) = local.size.width;
            *out.add(3) = local.size.height;
        }
        1
    })
}

/// # Safety
/// `out` must be valid for writes of `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_hit(
    window_id: c_int,
    x: f64,
    y: f64,
    out: *mut f64,
    bytes: usize,
) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let view: *mut AnyObject = unsafe { msg_send![window, contentView] };
        let element = unsafe { last_ax_child(window) };
        if view.is_null() || element.is_null() {
            return 0;
        }
        let allowed: Bool = unsafe {
            msg_send![element, isAccessibilitySelectorAllowed: sel!(accessibilityRangeForPosition:)]
        };
        if !allowed.as_bool() {
            return 0;
        }
        if bytes < 2 * size_of::<f64>() {
            return -1;
        }
        let is_flipped: Bool = unsafe { msg_send![view, isFlipped] };
        let point = if is_flipped.as_bool() {
            NSPoint { x, y }
        } else {
            let bounds: NSRect = unsafe { msg_send![view, bounds] };
            NSPoint {
                x,
                y: bounds.size.height - y,
            }
        };
        let win_pt: NSPoint =
            unsafe { msg_send![view, convertPoint: point, toView: ptr::null_mut::<AnyObject>()] };
        let screen: NSPoint = unsafe { msg_send![window, convertPointToScreen: win_pt] };
        let range: NSRange = unsafe { msg_send![element, accessibilityRangeForPosition: screen] };
        if range.location == NS_NOT_FOUND {
            return 0;
        }
        unsafe {
            *out = range.location as f64;
            *out.add(1) = range.length as f64;
        }
        1
    })
}

/// # Safety
/// `bytes` must be valid for reads of `length` UTF-8 bytes when `length > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_label(window_id: c_int, bytes: *const c_void, length: usize) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { find_window(window_id) };
        if window.is_null() {
            return 0;
        }
        let element = unsafe { last_ax_child(window) };
        let expected: Option<Retained<AnyObject>> = unsafe { nsstring_from_bytes(bytes, length) };
        if element.is_null() {
            return 0;
        }
        let Some(expected) = expected else {
            return 0;
        };
        let label: *mut AnyObject = unsafe { msg_send![element, accessibilityLabel] };
        if label.is_null() {
            return 0;
        }
        let eq: Bool = unsafe { msg_send![label, isEqualToString: &*expected] };
        c_int::from(eq.as_bool())
    })
}
