//! In-process AppKit NSAccessibility tree reader & actor (`scripts/native/ax-inprocess.test.mm`).
//!
//! Reads AppKit's accessibility objects via the same NSAccessibility property
//! and attribute protocols that AppKit's AX server uses to answer VoiceOver,
//! and performs AXPress, AXFocused, AXSelectedTextRange, and AXSelectedText.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::panic::AssertUnwindSafe;
use std::ptr;

use objc2::exception;
use objc2::rc::autoreleasepool;
use objc2::runtime::{AnyObject, Bool, Sel};
use objc2::{class, msg_send, sel};
use serde_json::{Map, Number, Value};

use super::{NS_NOT_FOUND, NSApp, NSPoint, NSRange, NSRect, NSSize, nsstring, nsstring_to_string};

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    static NSAccessibilityRoleAttribute: *mut AnyObject;
    static NSAccessibilitySubroleAttribute: *mut AnyObject;
    static NSAccessibilityRoleDescriptionAttribute: *mut AnyObject;
    static NSAccessibilityDescriptionAttribute: *mut AnyObject;
    static NSAccessibilityTitleAttribute: *mut AnyObject;
    static NSAccessibilityValueAttribute: *mut AnyObject;
    static NSAccessibilityChildrenAttribute: *mut AnyObject;
    static NSAccessibilityFocusedUIElementAttribute: *mut AnyObject;
    static NSAccessibilityEnabledAttribute: *mut AnyObject;
    static NSAccessibilityFocusedAttribute: *mut AnyObject;
    static NSAccessibilityPositionAttribute: *mut AnyObject;
    static NSAccessibilitySizeAttribute: *mut AnyObject;
    static NSAccessibilityPressAction: *mut AnyObject;

    fn NSAccessibilityUnignoredChildren(original_children: *mut AnyObject) -> *mut AnyObject;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFGetTypeID(cf: *const c_void) -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFBooleanGetValue(boolean: *const c_void) -> u8;
}

unsafe fn ns_str_eq(a: *mut AnyObject, b: *mut AnyObject) -> bool {
    if a.is_null() || b.is_null() {
        return false;
    }
    let eq: Bool = unsafe { msg_send![a, isEqualToString: b] };
    eq.as_bool()
}

unsafe fn attr(element: *mut AnyObject, name: *mut AnyObject) -> *mut AnyObject {
    if element.is_null() || name.is_null() {
        return ptr::null_mut();
    }
    let res = unsafe {
        exception::catch(AssertUnwindSafe(|| {
            let mappings: [(*mut AnyObject, Sel, &str); 8] = [
                (
                    NSAccessibilityRoleAttribute,
                    sel!(accessibilityRole),
                    "accessibilityRole",
                ),
                (
                    NSAccessibilitySubroleAttribute,
                    sel!(accessibilitySubrole),
                    "accessibilitySubrole",
                ),
                (
                    NSAccessibilityRoleDescriptionAttribute,
                    sel!(accessibilityRoleDescription),
                    "accessibilityRoleDescription",
                ),
                (
                    NSAccessibilityDescriptionAttribute,
                    sel!(accessibilityLabel),
                    "accessibilityLabel",
                ),
                (
                    NSAccessibilityTitleAttribute,
                    sel!(accessibilityTitle),
                    "accessibilityTitle",
                ),
                (
                    NSAccessibilityValueAttribute,
                    sel!(accessibilityValue),
                    "accessibilityValue",
                ),
                (
                    NSAccessibilityChildrenAttribute,
                    sel!(accessibilityChildren),
                    "accessibilityChildren",
                ),
                (
                    NSAccessibilityFocusedUIElementAttribute,
                    sel!(accessibilityFocusedUIElement),
                    "accessibilityFocusedUIElement",
                ),
            ];
            for (attr_name, selector, key) in mappings {
                if ns_str_eq(name, attr_name) {
                    let responds: Bool = msg_send![element, respondsToSelector: selector];
                    if responds.as_bool() {
                        let key_ns = nsstring(key);
                        let val: *mut AnyObject = msg_send![element, valueForKey: &*key_ns];
                        return val;
                    }
                    break;
                }
            }
            if ns_str_eq(name, NSAccessibilityEnabledAttribute) {
                let responds: Bool =
                    msg_send![element, respondsToSelector: sel!(isAccessibilityEnabled)];
                if responds.as_bool() {
                    let b: Bool = msg_send![element, isAccessibilityEnabled];
                    let num: *mut AnyObject = msg_send![class!(NSNumber), numberWithBool: b];
                    return num;
                }
            }
            if ns_str_eq(name, NSAccessibilityFocusedAttribute) {
                let responds: Bool =
                    msg_send![element, respondsToSelector: sel!(isAccessibilityFocused)];
                if responds.as_bool() {
                    let b: Bool = msg_send![element, isAccessibilityFocused];
                    let num: *mut AnyObject = msg_send![class!(NSNumber), numberWithBool: b];
                    return num;
                }
            }
            let is_pos = ns_str_eq(name, NSAccessibilityPositionAttribute);
            let is_size = !is_pos && ns_str_eq(name, NSAccessibilitySizeAttribute);
            if is_pos || is_size {
                let responds: Bool =
                    msg_send![element, respondsToSelector: sel!(accessibilityFrame)];
                if responds.as_bool() {
                    let frame: NSRect = msg_send![element, accessibilityFrame];
                    let val: *mut AnyObject = if is_pos {
                        msg_send![class!(NSValue), valueWithPoint: frame.origin]
                    } else {
                        msg_send![class!(NSValue), valueWithSize: frame.size]
                    };
                    return val;
                }
            }
            let responds: Bool =
                msg_send![element, respondsToSelector: sel!(accessibilityAttributeValue:)];
            if responds.as_bool() {
                let val: *mut AnyObject = msg_send![element, accessibilityAttributeValue: name];
                return val;
            }
            ptr::null_mut()
        }))
    };
    res.unwrap_or(ptr::null_mut())
}

unsafe fn children_of(element: *mut AnyObject) -> *mut AnyObject {
    let raw = unsafe { attr(element, NSAccessibilityChildrenAttribute) };
    let list = if raw.is_null() {
        unsafe { msg_send![class!(NSArray), array] }
    } else {
        raw
    };
    unsafe { NSAccessibilityUnignoredChildren(list) }
}

unsafe fn is_kind_of(obj: *mut AnyObject, cls: &objc2::runtime::AnyClass) -> bool {
    if obj.is_null() {
        return false;
    }
    let ok: Bool = unsafe { msg_send![obj, isKindOfClass: cls] };
    ok.as_bool()
}

unsafe fn name_of(element: *mut AnyObject) -> String {
    let label = unsafe { attr(element, NSAccessibilityDescriptionAttribute) };
    if unsafe { is_kind_of(label, class!(NSString)) }
        && let Some(s) = unsafe { nsstring_to_string(label) }
        && !s.is_empty()
    {
        return s;
    }
    let title = unsafe { attr(element, NSAccessibilityTitleAttribute) };
    if unsafe { is_kind_of(title, class!(NSString)) } {
        return unsafe { nsstring_to_string(title) }.unwrap_or_default();
    }
    String::new()
}

unsafe fn nsnumber_to_json(num: *mut AnyObject) -> Option<Value> {
    if unsafe { CFGetTypeID(num.cast::<c_void>()) == CFBooleanGetTypeID() } {
        let b = unsafe { CFBooleanGetValue(num.cast::<c_void>()) != 0 };
        return Some(Value::Bool(b));
    }
    let objc_type_ptr: *const c_char = unsafe { msg_send![num, objCType] };
    let is_float = if objc_type_ptr.is_null() {
        false
    } else {
        let ch = unsafe { *objc_type_ptr } as u8 as char;
        matches!(ch, 'f' | 'd')
    };
    if !is_float {
        let i: i64 = unsafe { msg_send![num, longLongValue] };
        return Some(Value::Number(Number::from(i)));
    }
    let f: f64 = unsafe { msg_send![num, doubleValue] };
    Number::from_f64(f).map(Value::Number)
}

unsafe fn describe(element: *mut AnyObject, depth: i32) -> Value {
    let mut out = Map::new();
    let role_obj = unsafe { attr(element, NSAccessibilityRoleAttribute) };
    let role = if unsafe { is_kind_of(role_obj, class!(NSString)) } {
        unsafe { nsstring_to_string(role_obj) }.unwrap_or_default()
    } else {
        String::new()
    };
    out.insert("role".to_string(), Value::String(role));

    let subrole = unsafe { attr(element, NSAccessibilitySubroleAttribute) };
    if unsafe { is_kind_of(subrole, class!(NSString)) }
        && let Some(s) = unsafe { nsstring_to_string(subrole) }
    {
        out.insert("subrole".to_string(), Value::String(s));
    }

    let role_desc = unsafe { attr(element, NSAccessibilityRoleDescriptionAttribute) };
    if unsafe { is_kind_of(role_desc, class!(NSString)) }
        && let Some(s) = unsafe { nsstring_to_string(role_desc) }
    {
        out.insert("roleDescription".to_string(), Value::String(s));
    }

    out.insert(
        "name".to_string(),
        Value::String(unsafe { name_of(element) }),
    );

    let value = unsafe { attr(element, NSAccessibilityValueAttribute) };
    if unsafe { is_kind_of(value, class!(NSString)) } {
        if let Some(s) = unsafe { nsstring_to_string(value) } {
            out.insert("value".to_string(), Value::String(s));
        }
    } else if unsafe { is_kind_of(value, class!(NSNumber)) }
        && let Some(v) = unsafe { nsnumber_to_json(value) }
    {
        out.insert("value".to_string(), v);
    }

    let enabled = unsafe { attr(element, NSAccessibilityEnabledAttribute) };
    if unsafe { is_kind_of(enabled, class!(NSNumber)) } {
        let b: Bool = unsafe { msg_send![enabled, boolValue] };
        if !b.as_bool() {
            out.insert("disabled".to_string(), Value::Bool(true));
        }
    }

    let focused = unsafe { attr(element, NSAccessibilityFocusedAttribute) };
    if unsafe { is_kind_of(focused, class!(NSNumber)) } {
        let b: Bool = unsafe { msg_send![focused, boolValue] };
        if b.as_bool() {
            out.insert("focused".to_string(), Value::Bool(true));
        }
    }

    let position = unsafe { attr(element, NSAccessibilityPositionAttribute) };
    let size = unsafe { attr(element, NSAccessibilitySizeAttribute) };
    if unsafe { is_kind_of(position, class!(NSValue)) && is_kind_of(size, class!(NSValue)) } {
        let point: NSPoint = unsafe { msg_send![position, pointValue] };
        let extent: NSSize = unsafe { msg_send![size, sizeValue] };
        if point.x.is_finite()
            && point.y.is_finite()
            && extent.width.is_finite()
            && extent.height.is_finite()
        {
            out.insert(
                "frame".to_string(),
                Value::Array(vec![
                    Value::from(point.x),
                    Value::from(point.y),
                    Value::from(extent.width),
                    Value::from(extent.height),
                ]),
            );
        }
    }

    let has_sel_range: Bool =
        unsafe { msg_send![element, respondsToSelector: sel!(accessibilitySelectedTextRange)] };
    if has_sel_range.as_bool() {
        let range: NSRange = unsafe { msg_send![element, accessibilitySelectedTextRange] };
        if range.location != NS_NOT_FOUND {
            out.insert(
                "selectedRange".to_string(),
                Value::Array(vec![
                    Value::from(range.location as u64),
                    Value::from(range.length as u64),
                ]),
            );
        }
    }

    if depth < 64 {
        let kids = unsafe { children_of(element) };
        if !kids.is_null() {
            let count: usize = unsafe { msg_send![kids, count] };
            if count > 0 {
                let mut arr = Vec::with_capacity(count);
                for i in 0..count {
                    let child: *mut AnyObject = unsafe { msg_send![kids, objectAtIndex: i] };
                    if !child.is_null() {
                        arr.push(unsafe { describe(child, depth + 1) });
                    }
                }
                if !arr.is_empty() {
                    out.insert("children".to_string(), Value::Array(arr));
                }
            }
        }
    }

    Value::Object(out)
}

unsafe fn find(element: *mut AnyObject, name: &str, depth: i32) -> *mut AnyObject {
    if element.is_null() {
        return ptr::null_mut();
    }
    if unsafe { name_of(element) } == name {
        return element;
    }
    if depth > 64 {
        return ptr::null_mut();
    }
    let kids = unsafe { children_of(element) };
    if kids.is_null() {
        return ptr::null_mut();
    }
    let count: usize = unsafe { msg_send![kids, count] };
    for i in 0..count {
        let child: *mut AnyObject = unsafe { msg_send![kids, objectAtIndex: i] };
        let found = unsafe { find(child, name, depth + 1) };
        if !found.is_null() {
            return found;
        }
    }
    ptr::null_mut()
}

unsafe fn write_json(value: &Value, out: *mut c_char, capacity: c_int) -> c_int {
    let Ok(bytes) = serde_json::to_vec(value) else {
        return 0;
    };
    let len = bytes.len() as c_int;
    if capacity < len || out.is_null() {
        return -len;
    }
    unsafe {
        ptr::copy_nonoverlapping(bytes.as_ptr(), out.cast::<u8>(), bytes.len());
    }
    len
}

unsafe fn desktop_window() -> *mut AnyObject {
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
        let visible: Bool = unsafe { msg_send![window, isVisible] };
        if visible.as_bool() {
            return window;
        }
    }
    ptr::null_mut()
}

unsafe fn exception_description(exc: Option<objc2::rc::Retained<exception::Exception>>) -> String {
    let Some(exc) = exc else {
        return "Objective-C exception".to_string();
    };
    let obj: *const AnyObject = (&*exc as *const exception::Exception).cast();
    let desc: *mut AnyObject = unsafe { msg_send![obj, description] };
    unsafe { nsstring_to_string(desc) }.unwrap_or_else(|| "Objective-C exception".to_string())
}

/// The desktop window's accessibility tree as JSON; negative: the size needed.
///
/// # Safety
/// `out` must be null or valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_dump(out: *mut c_char, capacity: c_int) -> c_int {
    autoreleasepool(|_| {
        let window = unsafe { desktop_window() };
        if window.is_null() {
            return 0;
        }
        match unsafe { exception::catch(AssertUnwindSafe(|| describe(window, 0))) } {
            Ok(tree) => unsafe { write_json(&tree, out, capacity) },
            Err(exc) => {
                eprintln!("ax-inprocess dump: {}", unsafe {
                    exception_description(exc)
                });
                0
            }
        }
    })
}

/// The element the application reports focused, as JSON ("null" for none).
///
/// # Safety
/// `out` must be null or valid for writes of `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_focused(out: *mut c_char, capacity: c_int) -> c_int {
    autoreleasepool(|_| {
        let app = unsafe { NSApp };
        if app.is_null() {
            return unsafe { write_json(&Value::Null, out, capacity) };
        }
        let res = unsafe {
            exception::catch(AssertUnwindSafe(|| {
                let mut focused: *mut AnyObject =
                    msg_send![app, accessibilityApplicationFocusedUIElement];
                if focused.is_null() {
                    focused = attr(app, NSAccessibilityFocusedUIElementAttribute);
                }
                if focused.is_null() {
                    Value::Null
                } else {
                    describe(focused, 64)
                }
            }))
        };
        match res {
            Ok(val) => unsafe { write_json(&val, out, capacity) },
            Err(exc) => {
                eprintln!("ax-inprocess focused: {}", unsafe {
                    exception_description(exc)
                });
                0
            }
        }
    })
}

/// AXPress (0) or AXFocused (1) on the first element named `name`.
/// Returns 1 when performed, 0 when nothing has that name.
///
/// # Safety
/// `name` must be null or a valid NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_act(name: *const c_char, action: c_int) -> c_int {
    autoreleasepool(|_| {
        if name.is_null() {
            return 0;
        }
        let target_name = unsafe { CStr::from_ptr(name) }.to_string_lossy();
        let target = unsafe { find(desktop_window(), &target_name, 0) };
        if target.is_null() {
            return 0;
        }
        let res = unsafe {
            exception::catch(AssertUnwindSafe(|| {
                if action == 0 {
                    let responds: Bool =
                        msg_send![target, respondsToSelector: sel!(accessibilityPerformPress)];
                    if responds.as_bool() {
                        let ok: Bool = msg_send![target, accessibilityPerformPress];
                        return if ok.as_bool() { 1 } else { -1 };
                    }
                    let actions: *mut AnyObject = msg_send![target, accessibilityActionNames];
                    let has_press: Bool = if actions.is_null() {
                        Bool::NO
                    } else {
                        msg_send![actions, containsObject: NSAccessibilityPressAction]
                    };
                    if !has_press.as_bool() {
                        return -1;
                    }
                    let _: () =
                        msg_send![target, accessibilityPerformAction: NSAccessibilityPressAction];
                    return 1;
                }
                let responds: Bool =
                    msg_send![target, respondsToSelector: sel!(setAccessibilityFocused:)];
                if responds.as_bool() {
                    let allowed: Bool = msg_send![
                        target,
                        isAccessibilitySelectorAllowed: sel!(setAccessibilityFocused:)
                    ];
                    if !allowed.as_bool() {
                        return -1;
                    }
                    let _: () = msg_send![target, setAccessibilityFocused: Bool::YES];
                    return 1;
                }
                let settable: Bool = msg_send![
                    target,
                    accessibilityIsAttributeSettable: NSAccessibilityFocusedAttribute
                ];
                if !settable.as_bool() {
                    return -1;
                }
                let yes: *mut AnyObject = msg_send![class!(NSNumber), numberWithBool: Bool::YES];
                let _: () = msg_send![
                    target,
                    accessibilitySetValue: yes,
                    forAttribute: NSAccessibilityFocusedAttribute
                ];
                1
            }))
        };
        match res {
            Ok(code) => code,
            Err(exc) => {
                eprintln!("ax-inprocess act: {}", unsafe {
                    exception_description(exc)
                });
                -2
            }
        }
    })
}

/// On the focused element: select `length` characters at `location`
/// (AXSelectedTextRange), or replace the selection with `text`
/// (AXSelectedText) when `text` is given. 1 when performed.
///
/// # Safety
/// `text` must be null or a valid NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ax_text(location: c_int, length: c_int, text: *const c_char) -> c_int {
    autoreleasepool(|_| {
        let app = unsafe { NSApp };
        if app.is_null() {
            return 0;
        }
        let focused: *mut AnyObject =
            unsafe { msg_send![app, accessibilityApplicationFocusedUIElement] };
        if focused.is_null() {
            return 0;
        }
        if !text.is_null() {
            let allowed: Bool = unsafe {
                msg_send![
                    focused,
                    isAccessibilitySelectorAllowed: sel!(setAccessibilitySelectedText:)
                ]
            };
            if !allowed.as_bool() {
                return -1;
            }
            let s = unsafe { CStr::from_ptr(text) }.to_string_lossy();
            let ns = unsafe { nsstring(&s) };
            let _: () = unsafe { msg_send![focused, setAccessibilitySelectedText: &*ns] };
            return 1;
        }
        let allowed: Bool = unsafe {
            msg_send![
                focused,
                isAccessibilitySelectorAllowed: sel!(setAccessibilitySelectedTextRange:)
            ]
        };
        if !allowed.as_bool() {
            return -1;
        }
        let _: () = unsafe {
            msg_send![
                focused,
                setAccessibilitySelectedTextRange: NSRange::new(location as usize, length as usize)
            ]
        };
        1
    })
}
