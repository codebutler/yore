//! Test-only OS-queued input and Finder AX geometry helpers (`scripts/native/file-drag-input.test.mm`).
//!
//! Used by the native drag/export/promise/Finder GPU acceptance tests.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::ptr;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::{NSApp, NSPoint, NSRect, NSSize, nsstring};

const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
const K_CG_SESSION_EVENT_TAP: u32 = 1;
const K_AX_ERROR_SUCCESS: i32 = 0;
const K_AX_VALUE_TYPE_CG_POINT: u32 = 1;
const K_AX_VALUE_TYPE_CG_SIZE: u32 = 2;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGWarpMouseCursorPosition(new_cursor_position: NSPoint) -> i32;
    fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: NSPoint,
        mouse_button: u32,
    ) -> *mut c_void;
    fn CGEventCreateKeyboardEvent(
        source: *const c_void,
        virtual_key: u16,
        key_down: bool,
    ) -> *mut c_void;
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CGEventPostToPid(pid: i32, event: *mut c_void);
    fn CGSessionCopyCurrentDictionary() -> *mut AnyObject;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: *const c_void);
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFGetTypeID(cf: *const c_void) -> usize;
    fn CFEqual(a: *const c_void, b: *const c_void) -> u8;
    fn CFArrayGetTypeID() -> usize;
    fn CFArrayGetCount(array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(array: *const c_void, idx: isize) -> *const c_void;
    fn CFStringGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFBooleanGetValue(boolean: *const c_void) -> u8;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXUIElementGetTypeID() -> usize;
    fn AXValueGetTypeID() -> usize;
    fn AXUIElementCreateApplication(pid: i32) -> *mut c_void;
    fn AXUIElementCopyAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *const c_void,
    ) -> i32;
    fn AXUIElementPerformAction(element: *const c_void, action: *const c_void) -> i32;
    fn AXValueCreate(the_type: u32, value_ptr: *const c_void) -> *mut c_void;
    fn AXValueGetValue(value: *const c_void, the_type: u32, value_ptr: *mut c_void) -> u8;
}

#[unsafe(no_mangle)]
pub extern "C" fn pointer_global(event_type: c_int, x: f64, y: f64, pid: c_int) -> c_int {
    unsafe {
        let point = NSPoint { x, y };
        CGWarpMouseCursorPosition(point);
        let event = CGEventCreateMouseEvent(
            ptr::null(),
            event_type as u32,
            point,
            K_CG_MOUSE_BUTTON_LEFT,
        );
        if !event.is_null() {
            if pid != 0 {
                CGEventPostToPid(pid, event);
            } else {
                CGEventPost(K_CG_SESSION_EVENT_TAP, event);
            }
            CFRelease(event);
        }
        c_int::from(AXIsProcessTrusted() != 0)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn screen_height() -> f64 {
    autoreleasepool(|_| unsafe {
        let screens: *mut AnyObject = msg_send![class!(NSScreen), screens];
        if screens.is_null() {
            return 0.0;
        }
        let first: *mut AnyObject = msg_send![screens, firstObject];
        if first.is_null() {
            return 0.0;
        }
        let frame: NSRect = msg_send![first, frame];
        frame.size.height
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn activate_source(x: f64, y: f64) {
    autoreleasepool(|_| unsafe {
        let app = NSApp;
        if app.is_null() {
            return;
        }
        let mut window: *mut AnyObject = msg_send![app, keyWindow];
        if window.is_null() {
            let windows: *mut AnyObject = msg_send![app, windows];
            if !windows.is_null() {
                window = msg_send![windows, firstObject];
            }
        }
        let _: () = msg_send![app, activateIgnoringOtherApps: Bool::YES];
        if window.is_null() {
            return;
        }
        let _: () = msg_send![window, makeKeyAndOrderFront: ptr::null_mut::<AnyObject>()];
        let content_view: *mut AnyObject = msg_send![window, contentView];
        let bounds: NSRect = if content_view.is_null() {
            NSRect::ZERO
        } else {
            msg_send![content_view, bounds]
        };
        let point: NSPoint = msg_send![
            window,
            convertPointToScreen: NSPoint { x, y: bounds.size.height - y }
        ];
        pointer_global(
            K_CG_EVENT_MOUSE_MOVED as c_int,
            point.x,
            screen_height() - point.y,
            0,
        );
        let active: Bool = msg_send![app, isActive];
        let win_num: isize = msg_send![window, windowNumber];
        let is_key: Bool = msg_send![window, isKeyWindow];
        let visible: Bool = msg_send![window, isVisible];
        eprintln!(
            "ACTIVATE active={} window={} key={} visible={}",
            i32::from(active.as_bool()),
            win_num,
            i32::from(is_key.as_bool()),
            i32::from(visible.as_bool()),
        );
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn escape(pid: c_int) {
    unsafe {
        for down in [true, false] {
            let event = CGEventCreateKeyboardEvent(ptr::null(), 53, down);
            if !event.is_null() {
                CGEventPostToPid(pid, event);
                CFRelease(event);
            }
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn console_available() -> c_int {
    autoreleasepool(|_| unsafe {
        let raw = CGSessionCopyCurrentDictionary();
        let Some(session) = Retained::from_raw(raw) else {
            return 0;
        };
        let locked_key = nsstring("CGSSessionScreenIsLocked");
        let locked_val: *mut AnyObject = msg_send![&*session, objectForKey: &*locked_key];
        let locked = if locked_val.is_null() {
            false
        } else {
            let b: Bool = msg_send![locked_val, boolValue];
            b.as_bool()
        };
        let console_key = nsstring("kCGSSessionOnConsoleKey");
        let console_val: *mut AnyObject = msg_send![&*session, objectForKey: &*console_key];
        let on_console = if console_val.is_null() {
            false
        } else {
            let b: Bool = msg_send![console_val, boolValue];
            b.as_bool()
        };
        c_int::from(!locked && on_console)
    })
}

unsafe fn finder_window(folder: *const c_char) -> *mut c_void {
    if folder.is_null() {
        return ptr::null_mut();
    }
    let bundle_id = unsafe { nsstring("com.apple.finder") };
    let apps: *mut AnyObject = unsafe {
        msg_send![
            class!(NSRunningApplication),
            runningApplicationsWithBundleIdentifier: &*bundle_id
        ]
    };
    if apps.is_null() {
        return ptr::null_mut();
    }
    let count: usize = unsafe { msg_send![apps, count] };
    if count == 0 {
        return ptr::null_mut();
    }
    let first: *mut AnyObject = unsafe { msg_send![apps, firstObject] };
    let pid: i32 = unsafe { msg_send![first, processIdentifier] };
    let app = unsafe { AXUIElementCreateApplication(pid) };
    if app.is_null() {
        return ptr::null_mut();
    }

    let ax_windows = unsafe { nsstring("AXWindows") };
    let ax_title = unsafe { nsstring("AXTitle") };
    let folder_str = unsafe { CStr::from_ptr(folder) }.to_string_lossy();
    let expected = unsafe { nsstring(&folder_str) };

    let mut windows: *const c_void = ptr::null();
    let mut result: *mut c_void = ptr::null_mut();
    if unsafe {
        AXUIElementCopyAttributeValue(app, (&*ax_windows as *const AnyObject).cast(), &mut windows)
            == K_AX_ERROR_SUCCESS
            && !windows.is_null()
            && CFGetTypeID(windows) == CFArrayGetTypeID()
    } {
        let win_count = unsafe { CFArrayGetCount(windows) };
        for i in 0..win_count {
            let window = unsafe { CFArrayGetValueAtIndex(windows, i) };
            let mut title: *const c_void = ptr::null();
            if unsafe {
                AXUIElementCopyAttributeValue(
                    window,
                    (&*ax_title as *const AnyObject).cast(),
                    &mut title,
                ) == K_AX_ERROR_SUCCESS
                    && !title.is_null()
                    && CFGetTypeID(title) == CFStringGetTypeID()
            } {
                let eq: Bool =
                    unsafe { msg_send![title.cast::<AnyObject>(), isEqualToString: &*expected] };
                if eq.as_bool() {
                    result = unsafe { CFRetain(window) as *mut c_void };
                }
            }
            if !title.is_null() {
                unsafe { CFRelease(title) };
            }
            if !result.is_null() {
                break;
            }
        }
    }
    if !windows.is_null() {
        unsafe { CFRelease(windows) };
    }
    unsafe { CFRelease(app) };
    result
}

unsafe fn element_frame(element: *const c_void, out: *mut f64) -> bool {
    let ax_pos = unsafe { nsstring("AXPosition") };
    let ax_size = unsafe { nsstring("AXSize") };
    let mut position: *const c_void = ptr::null();
    let mut size: *const c_void = ptr::null();
    let ep = unsafe {
        AXUIElementCopyAttributeValue(
            element,
            (&*ax_pos as *const AnyObject).cast(),
            &mut position,
        )
    };
    let es = unsafe {
        AXUIElementCopyAttributeValue(element, (&*ax_size as *const AnyObject).cast(), &mut size)
    };
    let mut ok = false;
    if ep == K_AX_ERROR_SUCCESS
        && es == K_AX_ERROR_SUCCESS
        && !position.is_null()
        && !size.is_null()
        && unsafe {
            CFGetTypeID(position) == AXValueGetTypeID() && CFGetTypeID(size) == AXValueGetTypeID()
        }
    {
        let mut point = NSPoint::default();
        let mut dimensions = NSSize::default();
        if unsafe {
            AXValueGetValue(
                position,
                K_AX_VALUE_TYPE_CG_POINT,
                (&mut point as *mut NSPoint).cast(),
            ) != 0
                && AXValueGetValue(
                    size,
                    K_AX_VALUE_TYPE_CG_SIZE,
                    (&mut dimensions as *mut NSSize).cast(),
                ) != 0
        } {
            unsafe {
                *out = point.x;
                *out.add(1) = point.y;
                *out.add(2) = dimensions.width;
                *out.add(3) = dimensions.height;
            }
            ok = true;
        }
    }
    if !position.is_null() {
        unsafe { CFRelease(position) };
    }
    if !size.is_null() {
        unsafe { CFRelease(size) };
    }
    ok
}

unsafe fn selected_frame(
    element: *const c_void,
    selected_by_parent: bool,
    depth: i32,
    out: *mut f64,
) -> bool {
    if depth > 12 {
        return false;
    }
    let ax_selected = unsafe { nsstring("AXSelected") };
    let mut selected: *const c_void = ptr::null();
    unsafe {
        AXUIElementCopyAttributeValue(
            element,
            (&*ax_selected as *const AnyObject).cast(),
            &mut selected,
        );
    }
    let is_selected = !selected.is_null()
        && unsafe {
            CFGetTypeID(selected) == CFBooleanGetTypeID() && CFBooleanGetValue(selected) != 0
        };
    if !selected.is_null() {
        unsafe { CFRelease(selected) };
    }
    if (selected_by_parent || is_selected)
        && unsafe { element_frame(element, out) && *out.add(2) > 0.0 && *out.add(3) > 0.0 }
    {
        return true;
    }

    let ax_sel_children = unsafe { nsstring("AXSelectedChildren") };
    let ax_children = unsafe { nsstring("AXChildren") };
    let attrs = [
        (&*ax_sel_children as *const AnyObject).cast::<c_void>(),
        (&*ax_children as *const AnyObject).cast::<c_void>(),
    ];
    for attr_cf in attrs {
        let mut children: *const c_void = ptr::null();
        if unsafe { AXUIElementCopyAttributeValue(element, attr_cf, &mut children) }
            != K_AX_ERROR_SUCCESS
            || children.is_null()
        {
            continue;
        }
        if unsafe { CFGetTypeID(children) == CFArrayGetTypeID() } {
            let count = unsafe { CFArrayGetCount(children) };
            let from_selected = unsafe {
                CFEqual(
                    attr_cf,
                    (&*ax_sel_children as *const AnyObject).cast::<c_void>(),
                ) != 0
            };
            for i in 0..count {
                let child = unsafe { CFArrayGetValueAtIndex(children, i) };
                if !child.is_null()
                    && unsafe { CFGetTypeID(child) == AXUIElementGetTypeID() }
                    && unsafe { selected_frame(child, from_selected, depth + 1, out) }
                {
                    unsafe { CFRelease(children) };
                    return true;
                }
            }
        }
        unsafe { CFRelease(children) };
    }
    false
}

/// # Safety
/// `folder` must be null or a valid NUL-terminated C string; `out` must be null or valid for 4 `f64`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn finder_selected_frame(folder: *const c_char, out: *mut f64) -> c_int {
    autoreleasepool(|_| {
        if out.is_null() {
            return 0;
        }
        let window = unsafe { finder_window(folder) };
        if window.is_null() {
            return 0;
        }
        let found = unsafe { selected_frame(window, false, 0, out) };
        unsafe { CFRelease(window) };
        c_int::from(found)
    })
}

/// # Safety
/// `folder` must be null or a valid NUL-terminated C string; `previous` must be null or valid for 4 `f64`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn finder_place_window(
    folder: *const c_char,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    previous: *mut f64,
) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { finder_window(folder) };
        if window.is_null() {
            return 0;
        }
        if !previous.is_null() {
            unsafe {
                element_frame(window, previous);
            }
        }
        let point = NSPoint { x, y };
        let dimensions = NSSize { width, height };
        let position =
            unsafe { AXValueCreate(K_AX_VALUE_TYPE_CG_POINT, (&point as *const NSPoint).cast()) };
        let size = unsafe {
            AXValueCreate(
                K_AX_VALUE_TYPE_CG_SIZE,
                (&dimensions as *const NSSize).cast(),
            )
        };
        let ax_pos = unsafe { nsstring("AXPosition") };
        let ax_size = unsafe { nsstring("AXSize") };
        let ep = unsafe {
            AXUIElementSetAttributeValue(window, (&*ax_pos as *const AnyObject).cast(), position)
        };
        let es = unsafe {
            AXUIElementSetAttributeValue(window, (&*ax_size as *const AnyObject).cast(), size)
        };
        if !position.is_null() {
            unsafe { CFRelease(position) };
        }
        if !size.is_null() {
            unsafe { CFRelease(size) };
        }
        unsafe { CFRelease(window) };
        c_int::from(ep == K_AX_ERROR_SUCCESS && es == K_AX_ERROR_SUCCESS)
    })
}

/// # Safety
/// `folder` must be null or a valid NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn finder_close_window(folder: *const c_char) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { finder_window(folder) };
        if window.is_null() {
            return 0;
        }
        let ax_close = unsafe { nsstring("AXCloseButton") };
        let ax_press = unsafe { nsstring("AXPress") };
        let mut button: *const c_void = ptr::null();
        let found = unsafe {
            AXUIElementCopyAttributeValue(
                window,
                (&*ax_close as *const AnyObject).cast(),
                &mut button,
            )
        };
        let pressed = if found == K_AX_ERROR_SUCCESS
            && !button.is_null()
            && unsafe { CFGetTypeID(button) == AXUIElementGetTypeID() }
        {
            unsafe { AXUIElementPerformAction(button, (&*ax_press as *const AnyObject).cast()) }
        } else {
            found
        };
        if !button.is_null() {
            unsafe { CFRelease(button) };
        }
        unsafe { CFRelease(window) };
        c_int::from(pressed == K_AX_ERROR_SUCCESS)
    })
}
