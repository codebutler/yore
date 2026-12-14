//! macOS AppKit focused text-editing accessibility peer (`YoreEditingAccessibilityElement`).
//!
//! Replaces `sdk/platform/native/skia/text-accessibility.{h,mm}` and the JSON
//! snapshot validation previously in `sdk/platform/native/skia/metal.mm`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::rc::Rc;
use std::sync::LazyLock;

use objc2::rc::{Retained, Weak, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use serde::Serialize;
use serde_json::Value;

use super::{
    NSAccessibilityFocusedUIElementChangedNotification, NSAccessibilityPostNotification,
    NSAccessibilitySecureTextFieldSubrole, NSAccessibilitySelectedTextChangedNotification,
    NSAccessibilityTextAreaRole, NSAccessibilityTextFieldRole,
    NSAccessibilityValueChangedNotification, NSPoint, NSRange, NSRect, clear_last_error, ffi_guard,
    is_main_thread, nsstring, nsstring_to_string, set_last_error,
};

const MAX_SAFE_INT: f64 = 9_007_199_254_740_991.0;

pub type TextAxActionCallback =
    Option<extern "C" fn(u64, u64, i32, usize, usize, *const u8, usize, *mut c_void)>;
pub type TextAxGeometryCallback =
    Option<extern "C" fn(f64, f64, f64, f64, f64, *mut f64, *mut c_void) -> i32>;

struct EditingElementState {
    view: Option<Weak<AnyObject>>,
    token: u64,
    revision: u64,
    text_utf16_len: usize,
    text_ns: Retained<AnyObject>,
    selection: NSRange,
    selections: Vec<NSRange>,
    selections_ns: Retained<AnyObject>,
    lines: Option<Vec<NSRange>>,
    read_only: bool,
    multiline: bool,
    protected_text: bool,
    composing: bool,
    action: TextAxActionCallback,
    action_ctx: *mut c_void,
    geometry: TextAxGeometryCallback,
    geometry_ctx: *mut c_void,
    /// The field's frame in its view, from the published accessibility tree
    /// (`set_field_frame`): text geometry while JavaScript may not run (the
    /// loop's idle wait). Field-level only: a range anywhere in the field
    /// answers the whole field, and a point a one-line field's line. Exact
    /// geometry needs the editor's layout, which is JavaScript's.
    field_frame: Option<[f64; 4]>,
}

impl EditingElementState {
    /// The range at (x, y) in the view while JavaScript may not run: a
    /// one-line field's line when the point is in the field. A field of
    /// several lines may be scrolled, so where its lines are is the
    /// editor's to say: not found.
    fn field_range_at(&self, x: f64, y: f64) -> NSRange {
        let (Some(frame), Some(lines)) = (self.field_frame, self.lines.as_ref()) else {
            return NSRange::NOT_FOUND;
        };
        let inside =
            x >= frame[0] && x <= frame[0] + frame[2] && y >= frame[1] && y <= frame[1] + frame[3];
        match lines.as_slice() {
            [line] if inside => *line,
            _ => NSRange::NOT_FOUND,
        }
    }

    fn emit_action(&self, kind: i32, start: usize, length: usize, text: Option<&str>) {
        let Some(cb) = self.action else {
            return;
        };
        let (ptr, len) = match text {
            Some(s) => (s.as_ptr(), s.len()),
            None => (ptr::null(), 0),
        };
        cb(
            self.token,
            self.revision,
            kind,
            start,
            length,
            ptr,
            len,
            self.action_ctx,
        );
    }

    fn line_for_index(&self, index: isize) -> isize {
        let Some(lines) = &self.lines else {
            return super::NS_NOT_FOUND as isize;
        };
        if index < 0 || (index as usize) > self.text_utf16_len {
            return super::NS_NOT_FOUND as isize;
        }
        let target = index as usize;
        let mut low = 0usize;
        let mut high = lines.len();
        while low < high {
            let middle = low + (high - low) / 2;
            if lines[middle].location <= target {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        if low > 0 {
            (low - 1) as isize
        } else {
            super::NS_NOT_FOUND as isize
        }
    }
}

static EDITING_ELEMENT_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(
        c"YoreEditingAccessibilityElement",
        class!(NSAccessibilityElement),
    )
    .expect("YoreEditingAccessibilityElement class registration");
    builder.add_ivar::<*mut c_void>(c"_yore_state");
    unsafe {
        builder.add_method(
            sel!(accessibilityRole),
            ed_role as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(accessibilitySubrole),
            ed_subrole as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(isAccessibilityFocused),
            ed_is_focused as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(isAccessibilityEnabled),
            ed_is_enabled as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(accessibilityValue),
            ed_value as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(accessibilityNumberOfCharacters),
            ed_num_chars as extern "C" fn(*const AnyObject, Sel) -> isize,
        );
        builder.add_method(
            sel!(accessibilitySelectedTextRange),
            ed_selected_range as extern "C" fn(*const AnyObject, Sel) -> NSRange,
        );
        builder.add_method(
            sel!(accessibilitySelectedTextRanges),
            ed_selected_ranges as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(accessibilitySelectedText),
            ed_selected_text as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(setAccessibilitySelectedTextRange:),
            ed_set_selected_range as extern "C" fn(*const AnyObject, Sel, NSRange),
        );
        builder.add_method(
            sel!(setAccessibilitySelectedTextRanges:),
            ed_set_selected_ranges as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(setAccessibilitySelectedText:),
            ed_set_selected_text as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(isAccessibilitySelectorAllowed:),
            ed_selector_allowed as extern "C" fn(*const AnyObject, Sel, Sel) -> Bool,
        );
        builder.add_method(
            sel!(accessibilityStringForRange:),
            ed_string_for_range as extern "C" fn(*const AnyObject, Sel, NSRange) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(accessibilityRangeForIndex:),
            ed_range_for_index as extern "C" fn(*const AnyObject, Sel, isize) -> NSRange,
        );
        builder.add_method(
            sel!(accessibilityLineForIndex:),
            ed_line_for_index as extern "C" fn(*const AnyObject, Sel, isize) -> isize,
        );
        builder.add_method(
            sel!(accessibilityRangeForLine:),
            ed_range_for_line as extern "C" fn(*const AnyObject, Sel, isize) -> NSRange,
        );
        builder.add_method(
            sel!(accessibilityInsertionPointLineNumber),
            ed_insertion_line as extern "C" fn(*const AnyObject, Sel) -> isize,
        );
        builder.add_method(
            sel!(accessibilityFrameForRange:),
            ed_frame_for_range as extern "C" fn(*const AnyObject, Sel, NSRange) -> NSRect,
        );
        builder.add_method(
            sel!(accessibilityRangeForPosition:),
            ed_range_for_position as extern "C" fn(*const AnyObject, Sel, NSPoint) -> NSRange,
        );
        builder.add_method(
            sel!(dealloc),
            ed_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

unsafe fn ed_state_cell(obj: *const AnyObject) -> Option<&'static RefCell<EditingElementState>> {
    if obj.is_null() {
        return None;
    }
    let ivar = (*EDITING_ELEMENT_CLASS).instance_variable(c"_yore_state")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr.cast::<RefCell<EditingElementState>>() })
    }
}

extern "C" fn ed_role(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return NSAccessibilityTextFieldRole;
        };
        if cell.borrow().multiline {
            NSAccessibilityTextAreaRole
        } else {
            NSAccessibilityTextFieldRole
        }
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_subrole(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return ptr::null_mut();
        };
        if cell.borrow().protected_text {
            NSAccessibilitySecureTextFieldSubrole
        } else {
            ptr::null_mut()
        }
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_is_focused(this: *const AnyObject, _cmd: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ed_state_cell(this).map_or(Bool::NO, |c| Bool::new(c.borrow().action.is_some()))
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ed_is_enabled(this: *const AnyObject, _cmd: Sel) -> Bool {
    ed_is_focused(this, _cmd)
}

extern "C" fn ed_value(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return ptr::null_mut();
        };
        Retained::autorelease_return(cell.borrow().text_ns.clone())
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_num_chars(this: *const AnyObject, _cmd: Sel) -> isize {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ed_state_cell(this).map_or(0, |c| c.borrow().text_utf16_len as isize)
    }))
    .unwrap_or(0)
}

extern "C" fn ed_selected_range(this: *const AnyObject, _cmd: Sel) -> NSRange {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ed_state_cell(this).map_or(NSRange::new(0, 0), |c| c.borrow().selection)
    }))
    .unwrap_or(NSRange::new(0, 0))
}

extern "C" fn ed_selected_ranges(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return ptr::null_mut();
        };
        Retained::autorelease_return(cell.borrow().selections_ns.clone())
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_selected_text(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return ptr::null_mut();
        };
        let state = cell.borrow();
        let sub: *mut AnyObject = msg_send![&*state.text_ns, substringWithRange: state.selection];
        sub
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_set_selected_range(this: *const AnyObject, _cmd: Sel, range: NSRange) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return;
        };
        let state = cell.borrow();
        if state.action.is_none()
            || state.composing
            || range.location > state.text_utf16_len
            || range.length > state.text_utf16_len - range.location
        {
            return;
        }
        state.emit_action(1, range.location, range.length, None);
    }));
}

extern "C" fn ed_set_selected_ranges(this: *const AnyObject, _cmd: Sel, ranges: *mut AnyObject) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if ranges.is_null() {
            return;
        }
        let Some(cell) = ed_state_cell(this) else {
            return;
        };
        let state = cell.borrow();
        if state.action.is_none() || state.composing {
            return;
        }
        let count: usize = msg_send![ranges, count];
        if count == 0 {
            return;
        }
        #[derive(Serialize)]
        struct RangeEntry {
            anchor: usize,
            focus: usize,
        }
        let mut payload = Vec::with_capacity(count);
        for i in 0..count {
            let val: *mut AnyObject = msg_send![ranges, objectAtIndex: i];
            if val.is_null() {
                return;
            }
            let is_val: Bool = msg_send![val, isKindOfClass: class!(NSValue)];
            if !is_val.as_bool() {
                return;
            }
            let objc_type: *const std::ffi::c_char = msg_send![val, objCType];
            if objc_type.is_null() || CStr::from_ptr(objc_type).to_bytes() != b"{_NSRange=QQ}" {
                return;
            }
            let range: NSRange = msg_send![val, rangeValue];
            if range.location > state.text_utf16_len
                || range.length > state.text_utf16_len - range.location
            {
                return;
            }
            payload.push(RangeEntry {
                anchor: range.location,
                focus: range.max_range(),
            });
        }
        if let Ok(json) = serde_json::to_string(&payload) {
            state.emit_action(3, 0, 0, Some(&json));
        }
    }));
}

extern "C" fn ed_set_selected_text(this: *const AnyObject, _cmd: Sel, text: *mut AnyObject) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if text.is_null() {
            return;
        }
        let Some(cell) = ed_state_cell(this) else {
            return;
        };
        let state = cell.borrow();
        if state.action.is_none() || state.composing || state.read_only {
            return;
        }
        let Some(text_str) = nsstring_to_string(text) else {
            return;
        };
        state.emit_action(
            2,
            state.selection.location,
            state.selection.length,
            Some(&text_str),
        );
    }));
}

extern "C" fn ed_selector_allowed(this: *const AnyObject, _cmd: Sel, selector: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return Bool::NO;
        };
        let state = cell.borrow();
        let has_action = state.action.is_some();
        let has_lines = state.lines.is_some();
        let has_geo = state.geometry.is_some();
        if selector == sel!(accessibilityRangeForPosition:) {
            return Bool::new(has_action && has_lines && has_geo);
        }
        if selector == sel!(accessibilityFrameForRange:) {
            return Bool::new(has_action && has_lines && has_geo);
        }
        if selector == sel!(accessibilityLineForIndex:)
            || selector == sel!(accessibilityRangeForLine:)
            || selector == sel!(accessibilityInsertionPointLineNumber)
        {
            return Bool::new(has_action && has_lines);
        }
        if selector == sel!(setAccessibilitySelectedTextRange:)
            || selector == sel!(setAccessibilitySelectedTextRanges:)
        {
            return Bool::new(has_action && !state.composing);
        }
        if selector == sel!(setAccessibilitySelectedText:) {
            return Bool::new(has_action && !state.composing && !state.read_only);
        }
        if selector == sel!(setAccessibilityValue:) {
            return Bool::NO;
        }
        drop(state);
        msg_send![
            super(&*this, class!(NSAccessibilityElement)),
            isAccessibilitySelectorAllowed: selector
        ]
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ed_string_for_range(
    this: *const AnyObject,
    _cmd: Sel,
    range: NSRange,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return ptr::null_mut();
        };
        let state = cell.borrow();
        if range.location > state.text_utf16_len
            || range.length > state.text_utf16_len - range.location
        {
            return ptr::null_mut();
        }
        msg_send![&*state.text_ns, substringWithRange: range]
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn ed_range_for_index(this: *const AnyObject, _cmd: Sel, index: isize) -> NSRange {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return NSRange::NOT_FOUND;
        };
        let state = cell.borrow();
        if index < 0 || (index as usize) >= state.text_utf16_len {
            return NSRange::NOT_FOUND;
        }
        msg_send![
            &*state.text_ns,
            rangeOfComposedCharacterSequenceAtIndex: (index as usize)
        ]
    }))
    .unwrap_or(NSRange::NOT_FOUND)
}

extern "C" fn ed_line_for_index(this: *const AnyObject, _cmd: Sel, index: isize) -> isize {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ed_state_cell(this).map_or(super::NS_NOT_FOUND as isize, |c| {
            c.borrow().line_for_index(index)
        })
    }))
    .unwrap_or(super::NS_NOT_FOUND as isize)
}

extern "C" fn ed_range_for_line(this: *const AnyObject, _cmd: Sel, line: isize) -> NSRange {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ed_state_cell(this) else {
            return NSRange::NOT_FOUND;
        };
        let state = cell.borrow();
        let Some(lines) = &state.lines else {
            return NSRange::NOT_FOUND;
        };
        if line < 0 || (line as usize) >= lines.len() {
            return NSRange::NOT_FOUND;
        }
        lines[line as usize]
    }))
    .unwrap_or(NSRange::NOT_FOUND)
}

extern "C" fn ed_insertion_line(this: *const AnyObject, _cmd: Sel) -> isize {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ed_state_cell(this).map_or(super::NS_NOT_FOUND as isize, |c| {
            let s = c.borrow();
            s.line_for_index(s.selection.location as isize)
        })
    }))
    .unwrap_or(super::NS_NOT_FOUND as isize)
}

extern "C" fn ed_frame_for_range(this: *const AnyObject, _cmd: Sel, range: NSRange) -> NSRect {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        if !is_main_thread() {
            return NSRect::ZERO;
        }
        let Some(cell) = ed_state_cell(this) else {
            return NSRect::ZERO;
        };
        let (view_opt, token, revision, query, ctx, field) = {
            let state = cell.borrow();
            if state.action.is_none()
                || state.lines.is_none()
                || state.geometry.is_none()
                || range.location > state.text_utf16_len
                || range.length > state.text_utf16_len - range.location
            {
                return NSRect::ZERO;
            }
            (
                state.view.as_ref().and_then(|w| w.load()),
                state.token,
                state.revision,
                state.geometry.expect("checked"),
                state.geometry_ctx,
                state.field_frame,
            )
        };
        let Some(view) = view_opt else {
            return NSRect::ZERO;
        };
        let window: *mut AnyObject = msg_send![&*view, window];
        if window.is_null() {
            return NSRect::ZERO;
        }
        // Geometry comes from JavaScript, which may not run inside the loop's
        // idle wait (script_guard.rs): there the field's frame stands in.
        let rect = if super::script_guard::may_call_script() {
            let mut rect = [0.0f64; 4];
            if query(
                0.0,
                token as f64,
                revision as f64,
                range.location as f64,
                range.max_range() as f64,
                rect.as_mut_ptr(),
                ctx,
            ) != 1
            {
                return NSRect::ZERO;
            }
            rect
        } else {
            match field {
                Some(rect) => rect,
                None => return NSRect::ZERO,
            }
        };
        if !rect.iter().all(|v| v.is_finite()) || rect[2] < 0.0 || rect[3] < 0.0 {
            return NSRect::ZERO;
        }
        let mut local = NSRect::new(rect[0], rect[1], rect[2], rect[3]);
        let flipped: Bool = msg_send![&*view, isFlipped];
        if !flipped.as_bool() {
            let bounds: NSRect = msg_send![&*view, bounds];
            local.origin.y = bounds.size.height - local.max_y();
        }
        let in_window: NSRect =
            msg_send![&*view, convertRect: local, toView: ptr::null_mut::<AnyObject>()];
        msg_send![window, convertRectToScreen: in_window]
    }))
    .unwrap_or(NSRect::ZERO)
}

extern "C" fn ed_range_for_position(this: *const AnyObject, _cmd: Sel, point: NSPoint) -> NSRange {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        if !is_main_thread() {
            return NSRange::NOT_FOUND;
        }
        let Some(cell) = ed_state_cell(this) else {
            return NSRange::NOT_FOUND;
        };
        let (view_opt, token, revision, text_len, query, ctx) = {
            let state = cell.borrow();
            if state.action.is_none() || state.lines.is_none() || state.geometry.is_none() {
                return NSRange::NOT_FOUND;
            }
            (
                state.view.as_ref().and_then(|w| w.load()),
                state.token,
                state.revision,
                state.text_utf16_len,
                state.geometry.expect("checked"),
                state.geometry_ctx,
            )
        };
        let Some(view) = view_opt else {
            return NSRange::NOT_FOUND;
        };
        let window: *mut AnyObject = msg_send![&*view, window];
        if window.is_null() {
            return NSRange::NOT_FOUND;
        }
        let in_win: NSPoint = msg_send![window, convertPointFromScreen: point];
        let mut local: NSPoint =
            msg_send![&*view, convertPoint: in_win, fromView: ptr::null_mut::<AnyObject>()];
        let flipped: Bool = msg_send![&*view, isFlipped];
        if !flipped.as_bool() {
            let bounds: NSRect = msg_send![&*view, bounds];
            local.y = bounds.size.height - local.y;
        }
        if !super::script_guard::may_call_script() {
            return cell.borrow().field_range_at(local.x, local.y);
        }
        let mut result = [0.0f64; 4];
        if query(
            1.0,
            token as f64,
            revision as f64,
            local.x,
            local.y,
            result.as_mut_ptr(),
            ctx,
        ) != 1
        {
            return NSRange::NOT_FOUND;
        }
        let start = result[0];
        let end = result[1];
        if !start.is_finite()
            || !end.is_finite()
            || start < 0.0
            || end < start
            || end > MAX_SAFE_INT
            || start.floor() != start
            || end.floor() != end
        {
            return NSRange::NOT_FOUND;
        }
        let s = start as usize;
        let e = end as usize;
        if s > text_len || e > text_len {
            return NSRange::NOT_FOUND;
        }
        NSRange::new(s, e - s)
    }))
    .unwrap_or(NSRange::NOT_FOUND)
}

extern "C" fn ed_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*EDITING_ELEMENT_CLASS).instance_variable(c"_yore_state") {
            let slot = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Rc::from_raw(ptr.cast::<RefCell<EditingElementState>>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSAccessibilityElement)), dealloc];
    }));
}

unsafe fn ns_range_array(ranges: &[NSRange]) -> Retained<AnyObject> {
    let arr_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
    let arr = unsafe { Retained::retain(arr_raw).expect("NSMutableArray") };
    for &r in ranges {
        let val: *mut AnyObject = unsafe { msg_send![class!(NSValue), valueWithRange: r] };
        let _: () = unsafe { msg_send![&*arr, addObject: val] };
    }
    arr
}

struct TextAxPeer {
    view: Option<Weak<AnyObject>>,
    element: Option<Retained<AnyObject>>,
    element_state: Option<Rc<RefCell<EditingElementState>>>,
    action: TextAxActionCallback,
    action_ctx: *mut c_void,
    geometry: TextAxGeometryCallback,
    geometry_ctx: *mut c_void,
    placement: Option<Rc<dyn Fn()>>,
}

thread_local! {
    static NEXT_TEXT_AX_HANDLE: RefCell<u32> = const { RefCell::new(1) };
    static TEXT_AX_PEERS: RefCell<HashMap<u32, TextAxPeer>> = RefCell::new(HashMap::new());
}

/// Returns the currently focused `YoreEditingAccessibilityElement`, if any.
pub(crate) fn current_element(handle: u32) -> Option<Retained<AnyObject>> {
    TEXT_AX_PEERS.with(|map| map.borrow().get(&handle).and_then(|p| p.element.clone()))
}

/// The editing element's field frame (x, y, width, height in its view), from
/// the accessibility tree the element sits in.
pub(crate) fn set_field_frame(element: &AnyObject, frame: Option<[f64; 4]>) {
    if let Some(cell) = unsafe { ed_state_cell(element) } {
        cell.borrow_mut().field_frame = frame;
    }
}

/// Installs or clears the tree placement callback invoked when the editing element is replaced or removed.
pub(crate) fn set_placement(handle: u32, placement: Option<Rc<dyn Fn()>>) {
    TEXT_AX_PEERS.with(|map| {
        if let Some(peer) = map.borrow_mut().get_mut(&handle) {
            peer.placement = placement;
        }
    });
}

#[derive(Debug)]
struct ParsedSnapshot {
    token: u64,
    revision: u64,
    label: String,
    text: String,
    text_utf16_len: usize,
    selection: NSRange,
    selections: Vec<NSRange>,
    lines: Option<Vec<NSRange>>,
    local_frame: NSRect,
    multiline: bool,
    read_only: bool,
    protected_text: bool,
    composing: bool,
}

fn require_finite_number(
    obj: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<f64, &'static str> {
    let v = obj.get(key).ok_or("invalid accessibility number")?;
    match v {
        Value::Number(n) => n
            .as_f64()
            .filter(|f| f.is_finite())
            .ok_or("invalid accessibility number"),
        Value::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        _ => Err("invalid accessibility number"),
    }
}

fn parse_text_ax_snapshot(raw: &[u8]) -> Result<ParsedSnapshot, &'static str> {
    let parsed: Value =
        serde_json::from_slice(raw).map_err(|_| "invalid accessibility snapshot")?;
    let state = parsed.as_object().ok_or("invalid accessibility snapshot")?;
    let text = state
        .get("text")
        .and_then(Value::as_str)
        .ok_or("invalid accessibility text")?;
    let label = state
        .get("label")
        .and_then(Value::as_str)
        .ok_or("invalid accessibility text")?;

    let token_f = require_finite_number(state, "token")?;
    let revision_f = require_finite_number(state, "revision")?;
    let anchor = require_finite_number(state, "anchor")?;
    let focus = require_finite_number(state, "focus")?;
    let left = require_finite_number(state, "left")?;
    let top = require_finite_number(state, "top")?;
    let width = require_finite_number(state, "width")?;
    let height = require_finite_number(state, "height")?;
    let read_only = require_finite_number(state, "readOnly")? != 0.0;
    let protected_text = require_finite_number(state, "protected")? != 0.0;
    let composing = require_finite_number(state, "composing")? != 0.0;
    let multiline = require_finite_number(state, "multiline")? != 0.0;

    for v in [token_f, revision_f] {
        if !(0.0..=MAX_SAFE_INT).contains(&v) || v.floor() != v {
            return Err("invalid accessibility identity");
        }
    }

    let text_utf16_len = text.encode_utf16().count();
    let max_len_f = text_utf16_len as f64;
    if anchor < 0.0
        || focus < 0.0
        || anchor > max_len_f
        || focus > max_len_f
        || anchor.floor() != anchor
        || focus.floor() != focus
    {
        return Err("invalid accessibility selection");
    }

    let sel_arr = state
        .get("selections")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or("invalid accessibility selections")?;
    let mut selections = Vec::with_capacity(sel_arr.len());
    for pair_val in sel_arr {
        let pair = pair_val
            .as_array()
            .filter(|a| a.len() == 2)
            .ok_or("invalid accessibility range")?;
        let a = pair[0].as_f64().ok_or("invalid accessibility range")?;
        let b = pair[1].as_f64().ok_or("invalid accessibility range")?;
        if !a.is_finite()
            || !b.is_finite()
            || a < 0.0
            || b < 0.0
            || a > max_len_f
            || b > max_len_f
            || a.floor() != a
            || b.floor() != b
        {
            return Err("invalid accessibility range bounds");
        }
        let lo = a.min(b) as usize;
        let hi = a.max(b) as usize;
        selections.push(NSRange::new(lo, hi - lo));
    }

    let primary = NSRange::new(anchor.min(focus) as usize, (focus - anchor).abs() as usize);
    if selections[0] != primary {
        return Err("accessibility primary range mismatch");
    }

    let lines_val = state.get("lines").ok_or("invalid accessibility lines")?;
    let lines = if lines_val.is_null() {
        None
    } else if let Some(lines_arr) = lines_val.as_array() {
        let mut parsed_lines = Vec::with_capacity(lines_arr.len());
        let mut previous = 0.0f64;
        for pair_val in lines_arr {
            let pair = pair_val
                .as_array()
                .filter(|a| a.len() == 2)
                .ok_or("invalid accessibility line")?;
            let a = pair[0].as_f64().ok_or("invalid accessibility line")?;
            let b = pair[1].as_f64().ok_or("invalid accessibility line")?;
            if !a.is_finite()
                || !b.is_finite()
                || a != previous
                || b < a
                || b > max_len_f
                || a.floor() != a
                || b.floor() != b
            {
                return Err("invalid accessibility line bounds");
            }
            parsed_lines.push(NSRange::new(a as usize, (b - a) as usize));
            previous = b;
        }
        if parsed_lines.is_empty() || previous != max_len_f {
            return Err("incomplete accessibility lines");
        }
        Some(parsed_lines)
    } else {
        return Err("invalid accessibility lines");
    };

    if width < 0.0 || height < 0.0 {
        return Err("invalid accessibility frame");
    }

    Ok(ParsedSnapshot {
        token: token_f as u64,
        revision: revision_f as u64,
        label: label.to_string(),
        text: text.to_string(),
        text_utf16_len,
        selection: primary,
        selections,
        lines,
        local_frame: NSRect::new(left, top, width, height),
        multiline,
        read_only,
        protected_text,
        composing,
    })
}

unsafe fn clear_peer_internal(handle: u32, invoke_placement: bool) {
    let placement = TEXT_AX_PEERS.with(|map| {
        let mut borrow = map.borrow_mut();
        let peer = borrow.get_mut(&handle)?;
        let element = peer.element.take()?;
        if let Some(st) = peer.element_state.take() {
            let mut s = st.borrow_mut();
            s.action = None;
            s.geometry = None;
            s.text_ns = unsafe { nsstring("") };
            s.text_utf16_len = 0;
            s.selection = NSRange::new(0, 0);
            s.selections.clear();
            s.selections_ns = unsafe { ns_range_array(&[]) };
            s.lines = None;
        }
        if peer.placement.is_none()
            && let Some(view) = peer.view.as_ref().and_then(|w| w.load())
        {
            let existing: *mut AnyObject = unsafe { msg_send![&*view, accessibilityChildren] };
            let children: *mut AnyObject = if existing.is_null() {
                unsafe { msg_send![class!(NSMutableArray), array] }
            } else {
                unsafe { msg_send![class!(NSMutableArray), arrayWithArray: existing] }
            };
            let _: () = unsafe { msg_send![children, removeObjectIdenticalTo: &*element] };
            let _: () = unsafe { msg_send![&*view, setAccessibilityChildren: children] };
        }
        let _: () =
            unsafe { msg_send![&*element, setAccessibilityParent: ptr::null_mut::<AnyObject>()] };
        if invoke_placement {
            peer.placement.clone()
        } else {
            None
        }
    });
    if let Some(cb) = placement {
        cb();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_text_ax_create(
    ns_view: *mut c_void,
    action: TextAxActionCallback,
    ctx: *mut c_void,
) -> u32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let view = if ns_view.is_null() {
                None
            } else {
                Some(Weak::new(&*ns_view.cast::<AnyObject>()))
            };
            let handle = NEXT_TEXT_AX_HANDLE.with(|next| {
                let mut g = next.borrow_mut();
                let h = *g;
                *g = g.wrapping_add(1).max(1);
                h
            });
            TEXT_AX_PEERS.with(|map| {
                map.borrow_mut().insert(
                    handle,
                    TextAxPeer {
                        view,
                        element: None,
                        element_state: None,
                        action,
                        action_ctx: ctx,
                        geometry: None,
                        geometry_ctx: ptr::null_mut(),
                        placement: None,
                    },
                );
            });
            handle
        })
    })
}

/// # Safety
/// `json` must be readable for `json_len` bytes when `json_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_text_ax_update_json(
    handle: u32,
    json: *const u8,
    json_len: usize,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            if json_len == 0 {
                clear_peer_internal(handle, true);
                return 1;
            }
            if json.is_null() {
                set_last_error("missing accessibility snapshot");
                return -1;
            }
            let raw = std::slice::from_raw_parts(json, json_len);
            let snap = match parse_text_ax_snapshot(raw) {
                Ok(s) => s,
                Err(msg) => {
                    set_last_error(msg);
                    return -1;
                }
            };

            let (view_opt, has_action, changed_focus) = TEXT_AX_PEERS.with(|map| {
                let borrow = map.borrow();
                let Some(peer) = borrow.get(&handle) else {
                    return (None, false, false);
                };
                let view = peer.view.as_ref().and_then(|w| w.load());
                let changed = match &peer.element_state {
                    Some(st) => st.borrow().token != snap.token,
                    None => true,
                };
                (view, peer.action.is_some(), changed)
            });

            let Some(view) = view_opt else {
                set_last_error("native window unavailable");
                return -1;
            };
            let window: *mut AnyObject = msg_send![&*view, window];
            if window.is_null() {
                set_last_error("native window unavailable");
                return -1;
            }
            if !has_action {
                return 1;
            }

            let mut local = snap.local_frame;
            let flipped: Bool = msg_send![&*view, isFlipped];
            if !flipped.as_bool() {
                let bounds: NSRect = msg_send![&*view, bounds];
                local.origin.y = bounds.size.height - local.max_y();
            }
            let in_window: NSRect =
                msg_send![&*view, convertRect: local, toView: ptr::null_mut::<AnyObject>()];
            let screen: NSRect = msg_send![window, convertRectToScreen: in_window];

            if changed_focus {
                clear_peer_internal(handle, false);
            }

            let text_ns = nsstring(&snap.text);
            let label_ns = nsstring(&snap.label);
            let selections_ns = ns_range_array(&snap.selections);

            let (element, changed_text, changed_selection, placement) = TEXT_AX_PEERS.with(|map| {
                let mut borrow = map.borrow_mut();
                let peer = borrow.get_mut(&handle).expect("peer exists");
                if peer.element.is_none() {
                    let elem_raw: *mut AnyObject = msg_send![*EDITING_ELEMENT_CLASS, new];
                    let elem =
                        Retained::from_raw(elem_raw).expect("YoreEditingAccessibilityElement");
                    let st = Rc::new(RefCell::new(EditingElementState {
                        view: peer.view.clone(),
                        token: snap.token,
                        revision: snap.revision,
                        text_utf16_len: 0,
                        text_ns: nsstring(""),
                        selection: NSRange::new(0, 0),
                        selections: Vec::new(),
                        selections_ns: ns_range_array(&[]),
                        lines: None,
                        read_only: false,
                        multiline: false,
                        protected_text: false,
                        composing: false,
                        action: peer.action,
                        action_ctx: peer.action_ctx,
                        geometry: peer.geometry,
                        geometry_ctx: peer.geometry_ctx,
                        field_frame: None,
                    }));
                    let st_raw = Rc::into_raw(st.clone()) as *mut c_void;
                    if let Some(ivar) = (*EDITING_ELEMENT_CLASS).instance_variable(c"_yore_state") {
                        *ivar.load_ptr::<*mut c_void>(&elem) = st_raw;
                    }
                    let _: () = msg_send![&*elem, setAccessibilityParent: &*view];
                    peer.element = Some(elem);
                    peer.element_state = Some(st);
                }

                let elem = peer.element.clone().expect("element");
                let st_cell = peer.element_state.as_ref().expect("element_state");
                let mut st = st_cell.borrow_mut();

                let eq_text: Bool = msg_send![&*st.text_ns, isEqualToString: &*text_ns];
                let changed_text = !eq_text.as_bool();
                let changed_selection =
                    st.selection != snap.selection || st.selections != snap.selections;

                st.revision = snap.revision;
                st.text_utf16_len = snap.text_utf16_len;
                st.text_ns = text_ns;
                st.selection = snap.selection;
                st.selections = snap.selections;
                st.selections_ns = selections_ns;
                st.lines = snap.lines;
                st.multiline = snap.multiline;
                st.read_only = snap.read_only;
                st.protected_text = snap.protected_text;
                st.composing = snap.composing;
                drop(st);

                let _: () = msg_send![&*elem, setAccessibilityLabel: &*label_ns];
                let _: () = msg_send![&*elem, setAccessibilityFrame: screen];

                if changed_focus && peer.placement.is_none() {
                    let existing: *mut AnyObject = msg_send![&*view, accessibilityChildren];
                    let children: *mut AnyObject = if existing.is_null() {
                        msg_send![class!(NSMutableArray), array]
                    } else {
                        msg_send![class!(NSMutableArray), arrayWithArray: existing]
                    };
                    let _: () = msg_send![children, addObject: &*elem];
                    let _: () = msg_send![&*view, setAccessibilityChildren: children];
                }

                (
                    elem,
                    changed_text,
                    changed_selection,
                    peer.placement.clone(),
                )
            });

            if changed_focus {
                if let Some(cb) = placement {
                    cb();
                }
                NSAccessibilityPostNotification(
                    (&*element) as *const AnyObject as *mut AnyObject,
                    NSAccessibilityFocusedUIElementChangedNotification,
                );
            }
            if changed_text {
                NSAccessibilityPostNotification(
                    (&*element) as *const AnyObject as *mut AnyObject,
                    NSAccessibilityValueChangedNotification,
                );
            }
            if changed_selection {
                NSAccessibilityPostNotification(
                    (&*element) as *const AnyObject as *mut AnyObject,
                    NSAccessibilitySelectedTextChangedNotification,
                );
            }
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_text_ax_clear(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            clear_peer_internal(handle, true);
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_text_ax_set_geometry(
    handle: u32,
    query: TextAxGeometryCallback,
    ctx: *mut c_void,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        TEXT_AX_PEERS.with(|map| {
            let mut borrow = map.borrow_mut();
            let Some(peer) = borrow.get_mut(&handle) else {
                set_last_error("invalid text accessibility handle");
                return -1;
            };
            peer.geometry = query;
            peer.geometry_ctx = ctx;
            if let Some(st) = &peer.element_state {
                let mut s = st.borrow_mut();
                s.geometry = query;
                s.geometry_ctx = ctx;
            }
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_text_ax_detach(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            clear_peer_internal(handle, false);
            TEXT_AX_PEERS.with(|map| {
                map.borrow_mut().remove(&handle);
            });
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_text_accessibility_snapshots() {
        let valid = r#"{
            "token": 1,
            "revision": 2,
            "label": "Editor",
            "text": "hi\n😀",
            "anchor": 3,
            "focus": 5,
            "left": 10,
            "top": 20,
            "width": 100,
            "height": 40,
            "readOnly": false,
            "protected": false,
            "composing": false,
            "multiline": true,
            "selections": [[3, 5]],
            "lines": [[0, 3], [3, 5]]
        }"#
        .as_bytes();
        let snap = parse_text_ax_snapshot(valid).expect("valid snapshot with surrogate pair");
        assert_eq!(snap.text_utf16_len, 5); // h, i, \n, high surrogate, low surrogate
        assert_eq!(snap.selection, NSRange::new(3, 2));
        assert_eq!(snap.lines.as_ref().map(Vec::len), Some(2));

        // Non-contiguous lines rejected
        let bad_lines = br#"{
            "token": 1, "revision": 2, "label": "E", "text": "abc",
            "anchor": 0, "focus": 0, "left": 0, "top": 0, "width": 10, "height": 10,
            "readOnly": 0, "protected": 0, "composing": 0, "multiline": 0,
            "selections": [[0, 0]], "lines": [[0, 1], [2, 3]]
        }"#;
        assert_eq!(
            parse_text_ax_snapshot(bad_lines).unwrap_err(),
            "invalid accessibility line bounds"
        );

        // Primary selection mismatch rejected
        let bad_sel = br#"{
            "token": 1, "revision": 2, "label": "E", "text": "abc",
            "anchor": 0, "focus": 1, "left": 0, "top": 0, "width": 10, "height": 10,
            "readOnly": 0, "protected": 0, "composing": 0, "multiline": 0,
            "selections": [[1, 2]], "lines": null
        }"#;
        assert_eq!(
            parse_text_ax_snapshot(bad_sel).unwrap_err(),
            "accessibility primary range mismatch"
        );
    }
}
