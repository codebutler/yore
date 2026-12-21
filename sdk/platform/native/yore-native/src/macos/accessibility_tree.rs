//! macOS AppKit full desktop accessibility tree (`YoreAccessibleElement`).
//!
//! Replaces `sdk/platform/native/skia/accessibility-tree.{h,mm}` and the JSON
//! tree validation previously in `sdk/platform/native/skia/metal.mm`.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::rc::Rc;
use std::sync::LazyLock;

use objc2::rc::{Retained, Weak, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use serde_json::Value;

use super::text_accessibility;
use super::{
    NSAccessibilityButtonRole, NSAccessibilityCellRole, NSAccessibilityCheckBoxRole,
    NSAccessibilityFocusedUIElementChangedNotification, NSAccessibilityGroupRole,
    NSAccessibilityImageRole, NSAccessibilityLayoutChangedNotification, NSAccessibilityLinkRole,
    NSAccessibilityListRole, NSAccessibilityMenuItemRole, NSAccessibilityMenuRole,
    NSAccessibilityOutlineRole, NSAccessibilityPostNotification,
    NSAccessibilityProgressIndicatorRole, NSAccessibilityRadioButtonRole,
    NSAccessibilityRadioGroupRole, NSAccessibilityRowRole, NSAccessibilitySecureTextFieldSubrole,
    NSAccessibilitySliderRole, NSAccessibilitySplitterRole, NSAccessibilityStaticTextRole,
    NSAccessibilityTabButtonSubrole, NSAccessibilityTabGroupRole, NSAccessibilityTableRole,
    NSAccessibilityTextAreaRole, NSAccessibilityTextFieldRole, NSAccessibilityToolbarRole,
    NSAccessibilityUIElementDestroyedNotification, NSAccessibilityValueChangedNotification, NSRect,
    clear_last_error, ffi_guard, is_main_thread, ns_app, nsstring, set_last_error,
};

const MAX_SAFE_INT: f64 = 9_007_199_254_740_991.0;

pub type AxTreeActionCallback = Option<extern "C" fn(i32, u64, u64, *mut c_void)>;
pub type AxTreeFrameCallback = Option<extern "C" fn(f64, f64, *mut f64, *mut c_void) -> i32>;

pub fn is_pressable_role(role: &str) -> bool {
    matches!(
        role,
        "button" | "link" | "checkbox" | "radio" | "tab" | "menuitem" | "option" | "treeitem"
    )
}

unsafe fn ax_role_ns(role: &str) -> Retained<AnyObject> {
    let raw: *mut AnyObject = match role {
        "button" => unsafe { NSAccessibilityButtonRole },
        "link" => unsafe { NSAccessibilityLinkRole },
        "checkbox" => unsafe { NSAccessibilityCheckBoxRole },
        "radio" | "tab" => unsafe { NSAccessibilityRadioButtonRole },
        "radiogroup" => unsafe { NSAccessibilityRadioGroupRole },
        "textbox" => unsafe { NSAccessibilityTextFieldRole },
        "textarea" => unsafe { NSAccessibilityTextAreaRole },
        "slider" => unsafe { NSAccessibilitySliderRole },
        "progressbar" => unsafe { NSAccessibilityProgressIndicatorRole },
        "image" => unsafe { NSAccessibilityImageRole },
        "separator" => unsafe { NSAccessibilitySplitterRole },
        "statictext" | "option" => unsafe { NSAccessibilityStaticTextRole },
        "heading" => return unsafe { nsstring("AXHeading") },
        "list" | "listbox" => unsafe { NSAccessibilityListRole },
        "tree" => unsafe { NSAccessibilityOutlineRole },
        "treeitem" | "row" => unsafe { NSAccessibilityRowRole },
        "table" | "grid" => unsafe { NSAccessibilityTableRole },
        "cell" | "gridcell" | "columnheader" => unsafe { NSAccessibilityCellRole },
        "menu" => unsafe { NSAccessibilityMenuRole },
        "menuitem" => unsafe { NSAccessibilityMenuItemRole },
        "tablist" => unsafe { NSAccessibilityTabGroupRole },
        "toolbar" => unsafe { NSAccessibilityToolbarRole },
        // window, dialog, group, listitem, rowgroup, tabpanel, navigation, search, status, tooltip, unknown
        _ => unsafe { NSAccessibilityGroupRole },
    };
    unsafe { Retained::retain(raw).expect("non-null AX role string") }
}

#[derive(Clone, Debug, PartialEq)]
enum AxValue {
    Bool(bool),
    Str(String),
    Num(f64),
}

struct AccessibleElementState {
    root: u64,
    widget: u64,
    tree_role: String,
    disabled: bool,
    focused_now: bool,
    value: Option<AxValue>,
    action: AxTreeActionCallback,
    action_ctx: *mut c_void,
    tree_handle: u32,
    /// Where the widget is in its view (x, y, width, height, points from the
    /// top left): published with the tree, refreshed by every answer from
    /// JavaScript. What VoiceOver gets while JavaScript may not run (the
    /// loop's idle wait), when most of its queries arrive.
    frame: Option<[f64; 4]>,
}

static ACCESSIBLE_ELEMENT_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreAccessibleElement", class!(NSAccessibilityElement))
        .expect("YoreAccessibleElement class registration");
    builder.add_ivar::<*mut c_void>(c"_yore_state");
    unsafe {
        builder.add_method(
            sel!(accessibilityFrame),
            ax_frame as extern "C" fn(*const AnyObject, Sel) -> NSRect,
        );
        builder.add_method(
            sel!(isAccessibilityEnabled),
            ax_is_enabled as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(isAccessibilityFocused),
            ax_is_focused as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(setAccessibilityFocused:),
            ax_set_focused as extern "C" fn(*const AnyObject, Sel, Bool),
        );
        builder.add_method(
            sel!(accessibilityPerformPress),
            ax_perform_press as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(isAccessibilitySelectorAllowed:),
            ax_selector_allowed as extern "C" fn(*const AnyObject, Sel, Sel) -> Bool,
        );
        builder.add_method(
            sel!(dealloc),
            ax_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

unsafe fn ax_state_cell(obj: *const AnyObject) -> Option<&'static RefCell<AccessibleElementState>> {
    if obj.is_null() {
        return None;
    }
    let ivar = (*ACCESSIBLE_ELEMENT_CLASS).instance_variable(c"_yore_state")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr.cast::<RefCell<AccessibleElementState>>() })
    }
}

extern "C" fn ax_frame(this: *const AnyObject, _cmd: Sel) -> NSRect {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        if !is_main_thread() {
            return NSRect::ZERO;
        }
        let Some(cell) = ax_state_cell(this) else {
            return NSRect::ZERO;
        };
        let (tree_handle, root, widget, cached) = {
            let s = cell.borrow();
            (s.tree_handle, s.root, s.widget, s.frame)
        };
        let query_info = AX_TREES.with(|map| {
            let borrow = map.borrow();
            let tree = borrow.get(&tree_handle)?;
            let view = tree.view.as_ref()?.load()?;
            Some((view, tree.frame, tree.frame_ctx))
        });
        let Some((view, frame_cb, frame_ctx)) = query_info else {
            return NSRect::ZERO;
        };
        let window: *mut AnyObject = msg_send![&*view, window];
        if window.is_null() {
            return NSRect::ZERO;
        }
        // The live frame comes from JavaScript, which may not run inside the
        // loop's idle wait (script_guard.rs); there the frame the tree
        // published (or the last answer) stands in.
        let rect = match frame_cb {
            Some(frame_cb) if super::script_guard::may_call_script() => {
                let mut rect = [0.0f64; 4];
                if frame_cb(root as f64, widget as f64, rect.as_mut_ptr(), frame_ctx) != 1
                    || !valid_frame(&rect)
                {
                    return NSRect::ZERO;
                }
                cell.borrow_mut().frame = Some(rect);
                rect
            }
            _ => match cached {
                Some(rect) => rect,
                None => return NSRect::ZERO,
            },
        };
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

/// A frame a tree or JavaScript gave: finite, with no negative size.
fn valid_frame(rect: &[f64; 4]) -> bool {
    rect.iter().all(|v| v.is_finite()) && rect[2] >= 0.0 && rect[3] >= 0.0
}

extern "C" fn ax_is_enabled(this: *const AnyObject, _cmd: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ax_state_cell(this).map_or(Bool::NO, |c| Bool::new(!c.borrow().disabled))
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ax_is_focused(this: *const AnyObject, _cmd: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        ax_state_cell(this).map_or(Bool::NO, |c| Bool::new(c.borrow().focused_now))
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ax_set_focused(this: *const AnyObject, _cmd: Sel, focused: Bool) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if !focused.as_bool() {
            return;
        }
        let Some(cell) = ax_state_cell(this) else {
            return;
        };
        let (cb, ctx, root, widget) = {
            let s = cell.borrow();
            if s.disabled {
                return;
            }
            (s.action, s.action_ctx, s.root, s.widget)
        };
        if let Some(f) = cb {
            f(1, root, widget, ctx);
        }
    }));
}

extern "C" fn ax_perform_press(this: *const AnyObject, _cmd: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ax_state_cell(this) else {
            return Bool::NO;
        };
        let (cb, ctx, root, widget) = {
            let s = cell.borrow();
            if s.action.is_none() || s.disabled || !is_pressable_role(&s.tree_role) {
                return Bool::NO;
            }
            (s.action.expect("checked"), s.action_ctx, s.root, s.widget)
        };
        cb(0, root, widget, ctx);
        Bool::YES
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ax_selector_allowed(this: *const AnyObject, _cmd: Sel, selector: Sel) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(cell) = ax_state_cell(this) else {
            return Bool::NO;
        };
        {
            let s = cell.borrow();
            if selector == sel!(accessibilityPerformPress) {
                return Bool::new(is_pressable_role(&s.tree_role) && !s.disabled);
            }
            if selector == sel!(setAccessibilityFocused:) {
                return Bool::new(s.action.is_some() && !s.disabled);
            }
        }
        msg_send![
            super(&*this, class!(NSAccessibilityElement)),
            isAccessibilitySelectorAllowed: selector
        ]
    }))
    .unwrap_or(Bool::NO)
}

extern "C" fn ax_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*ACCESSIBLE_ELEMENT_CLASS).instance_variable(c"_yore_state") {
            let slot = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Rc::from_raw(ptr.cast::<RefCell<AccessibleElementState>>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSAccessibilityElement)), dealloc];
    }));
}

#[derive(Clone, Debug)]
struct ParsedNode {
    id: u64,
    role: String,
    name: String,
    description: Option<String>,
    value: Option<String>,
    value_min: Option<f64>,
    value_max: Option<f64>,
    level: Option<isize>,
    disabled: bool,
    focused: bool,
    editor: bool,
    protected_text: bool,
    checked: bool,
    selected: bool,
    expanded: Option<bool>,
    /// `frame: [x, y, width, height]` in the view's points, when published.
    frame: Option<[f64; 4]>,
    children: Vec<ParsedNode>,
}

#[derive(Clone, Debug)]
struct ParsedRoot {
    root: u64,
    nodes: Vec<ParsedNode>,
}

fn parse_node(val: &Value, depth: u32) -> Result<ParsedNode, &'static str> {
    if depth > 256 {
        return Err("invalid accessibility node");
    }
    let obj = val.as_object().ok_or("invalid accessibility node")?;
    let id_f = obj
        .get("id")
        .and_then(Value::as_f64)
        .ok_or("invalid accessibility node")?;
    if !(0.0..=MAX_SAFE_INT).contains(&id_f) || id_f.floor() != id_f {
        return Err("invalid accessibility node");
    }
    let role = obj
        .get("role")
        .and_then(Value::as_str)
        .ok_or("invalid accessibility node")?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .ok_or("invalid accessibility node")?;
    let children_arr = obj
        .get("children")
        .and_then(Value::as_array)
        .ok_or("invalid accessibility node")?;

    let description = match obj.get("description") {
        None => None,
        Some(Value::String(s)) => Some(s.clone()),
        _ => return Err("invalid accessibility node"),
    };
    let value = match obj.get("value") {
        None => None,
        Some(Value::String(s)) => Some(s.clone()),
        _ => return Err("invalid accessibility node"),
    };
    let value_min = obj.get("valueMin").and_then(Value::as_f64);
    let value_max = obj.get("valueMax").and_then(Value::as_f64);
    let level = obj.get("level").and_then(Value::as_i64).map(|n| n as isize);
    let disabled = obj
        .get("disabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let focused = obj.get("focused").and_then(Value::as_bool).unwrap_or(false);
    let editor = obj.get("editor").and_then(Value::as_bool).unwrap_or(false);
    let protected_text = obj
        .get("protected")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let checked = obj.get("checked").and_then(Value::as_bool).unwrap_or(false);
    let selected = obj
        .get("selected")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let expanded = obj.get("expanded").and_then(Value::as_bool);
    let frame = match obj.get("frame") {
        None | Some(Value::Null) => None,
        Some(Value::Array(values)) if values.len() == 4 => {
            let mut rect = [0.0f64; 4];
            for (slot, value) in rect.iter_mut().zip(values) {
                *slot = value.as_f64().ok_or("invalid accessibility node")?;
            }
            if !valid_frame(&rect) {
                return Err("invalid accessibility node");
            }
            Some(rect)
        }
        _ => return Err("invalid accessibility node"),
    };

    let mut children = Vec::with_capacity(children_arr.len());
    for child in children_arr {
        children.push(parse_node(child, depth + 1)?);
    }

    Ok(ParsedNode {
        id: id_f as u64,
        role: role.to_string(),
        name: name.to_string(),
        description,
        value,
        value_min,
        value_max,
        level,
        disabled,
        focused,
        editor,
        protected_text,
        checked,
        selected,
        expanded,
        frame,
        children,
    })
}

fn parse_roots(raw: &[u8]) -> Result<Vec<ParsedRoot>, &'static str> {
    let parsed: Value = serde_json::from_slice(raw).map_err(|_| "invalid accessibility tree")?;
    let arr = parsed.as_array().ok_or("invalid accessibility tree")?;
    let mut roots = Vec::with_capacity(arr.len());
    for root_val in arr {
        let obj = root_val.as_object().ok_or("invalid accessibility root")?;
        let root_id = obj
            .get("root")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .ok_or("invalid accessibility root")? as u64;
        let nodes_arr = obj
            .get("nodes")
            .and_then(Value::as_array)
            .ok_or("invalid accessibility root")?;
        let mut nodes = Vec::with_capacity(nodes_arr.len());
        for node_val in nodes_arr {
            nodes.push(parse_node(node_val, 0)?);
        }
        roots.push(ParsedRoot {
            root: root_id,
            nodes,
        });
    }
    Ok(roots)
}

struct StoredElement {
    obj: Retained<AnyObject>,
    state: Rc<RefCell<AccessibleElementState>>,
}

struct AxTreeState {
    handle: u32,
    view: Option<Weak<AnyObject>>,
    text_ax_handle: u32,
    action: AxTreeActionCallback,
    action_ctx: *mut c_void,
    frame: AxTreeFrameCallback,
    frame_ctx: *mut c_void,
    elements: HashMap<(u64, u64), StoredElement>,
    roots: Vec<ParsedRoot>,
    focused_ptr: usize,
}

impl AxTreeState {
    #[allow(clippy::too_many_arguments)]
    unsafe fn element_for(
        &mut self,
        node: &ParsedNode,
        root: u64,
        parent: *mut AnyObject,
        text_element: &Option<Retained<AnyObject>>,
        seen: &mut HashSet<(u64, u64)>,
        changed: &mut bool,
        focused: &mut Option<Retained<AnyObject>>,
    ) -> Retained<AnyObject> {
        let key = (root, node.id);
        seen.insert(key);
        if node.focused
            && node.editor
            && let Some(text_el) = text_element
        {
            let _: () = unsafe { msg_send![&**text_el, setAccessibilityParent: parent] };
            text_accessibility::set_field_frame(text_el, node.frame);
            *focused = Some(text_el.clone());
            return text_el.clone();
        }

        let (elem_obj, elem_state) = if let Some(existing) = self.elements.get(&key) {
            (existing.obj.clone(), existing.state.clone())
        } else {
            let raw: *mut AnyObject = unsafe { msg_send![*ACCESSIBLE_ELEMENT_CLASS, new] };
            let obj = unsafe { Retained::from_raw(raw).expect("YoreAccessibleElement") };
            let state = Rc::new(RefCell::new(AccessibleElementState {
                root,
                widget: node.id,
                tree_role: String::new(),
                disabled: false,
                focused_now: false,
                value: None,
                action: self.action,
                action_ctx: self.action_ctx,
                tree_handle: self.handle,
                frame: None,
            }));
            let st_raw = Rc::into_raw(state.clone()) as *mut c_void;
            if let Some(ivar) = (*ACCESSIBLE_ELEMENT_CLASS).instance_variable(c"_yore_state") {
                unsafe { *ivar.load_ptr::<*mut c_void>(&obj) = st_raw };
            }
            self.elements.insert(
                key,
                StoredElement {
                    obj: obj.clone(),
                    state: state.clone(),
                },
            );
            *changed = true;
            (obj, state)
        };

        let mut value_changed = false;
        let new_val: Option<AxValue> = if matches!(node.role.as_str(), "checkbox" | "radio" | "tab")
        {
            Some(AxValue::Bool(node.checked || node.selected))
        } else if matches!(node.role.as_str(), "statictext" | "heading") {
            Some(AxValue::Str(node.name.clone()))
        } else if let Some(v) = &node.value {
            if matches!(node.role.as_str(), "slider" | "progressbar") {
                Some(AxValue::Num(v.parse::<f64>().unwrap_or(0.0)))
            } else {
                Some(AxValue::Str(v.clone()))
            }
        } else {
            None
        };

        {
            let mut st = elem_state.borrow_mut();
            if st.tree_role != node.role {
                *changed = true;
                st.tree_role.clone_from(&node.role);
            }
            st.disabled = node.disabled;
            st.focused_now = node.focused;
            st.frame = node.frame;
            if st.value != new_val {
                st.value = new_val.clone();
                value_changed = true;
            }
        }
        if node.focused {
            *focused = Some(elem_obj.clone());
        }

        let role_ns = unsafe { ax_role_ns(&node.role) };
        let name_ns = unsafe { nsstring(&node.name) };
        let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityParent: parent] };
        let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityRole: &*role_ns] };

        if node.protected_text {
            let _: () = unsafe {
                msg_send![&*elem_obj, setAccessibilitySubrole: NSAccessibilitySecureTextFieldSubrole]
            };
        } else if node.role == "tab" {
            let _: () = unsafe {
                msg_send![&*elem_obj, setAccessibilitySubrole: NSAccessibilityTabButtonSubrole]
            };
        }
        if node.role == "window" {
            let d = unsafe { nsstring("window") };
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityRoleDescription: &*d] };
        } else if node.role == "dialog" {
            let d = unsafe { nsstring("dialog") };
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityRoleDescription: &*d] };
        }
        let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityLabel: &*name_ns] };
        if let Some(desc) = &node.description {
            let d = unsafe { nsstring(desc) };
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityHelp: &*d] };
        } else {
            let _: () = unsafe {
                msg_send![&*elem_obj, setAccessibilityHelp: ptr::null_mut::<AnyObject>()]
            };
        }

        if value_changed {
            match &new_val {
                None => {
                    let _: () = unsafe {
                        msg_send![&*elem_obj, setAccessibilityValue: ptr::null_mut::<AnyObject>()]
                    };
                }
                Some(AxValue::Bool(b)) => {
                    let num: *mut AnyObject =
                        unsafe { msg_send![class!(NSNumber), numberWithBool: Bool::new(*b)] };
                    let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityValue: num] };
                }
                Some(AxValue::Num(n)) => {
                    let num: *mut AnyObject =
                        unsafe { msg_send![class!(NSNumber), numberWithDouble: *n] };
                    let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityValue: num] };
                }
                Some(AxValue::Str(s)) => {
                    let ns = unsafe { nsstring(s) };
                    let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityValue: &*ns] };
                }
            }
            unsafe {
                NSAccessibilityPostNotification(
                    (&*elem_obj) as *const AnyObject as *mut AnyObject,
                    NSAccessibilityValueChangedNotification,
                );
            }
        }

        if let Some(min_v) = node.value_min {
            let num: *mut AnyObject =
                unsafe { msg_send![class!(NSNumber), numberWithDouble: min_v] };
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityMinValue: num] };
        }
        if let Some(max_v) = node.value_max {
            let num: *mut AnyObject =
                unsafe { msg_send![class!(NSNumber), numberWithDouble: max_v] };
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityMaxValue: num] };
        }
        if let Some(level) = node.level {
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityDisclosureLevel: level] };
        }
        let _: () =
            unsafe { msg_send![&*elem_obj, setAccessibilitySelected: Bool::new(node.selected)] };
        if let Some(expanded) = node.expanded {
            let _: () =
                unsafe { msg_send![&*elem_obj, setAccessibilityExpanded: Bool::new(expanded)] };
        }

        let children_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
        let children_ns = unsafe { Retained::retain(children_raw).expect("NSMutableArray") };
        let elem_ptr = (&*elem_obj) as *const AnyObject as *mut AnyObject;
        for child in &node.children {
            let child_el = unsafe {
                self.element_for(child, root, elem_ptr, text_element, seen, changed, focused)
            };
            let _: () = unsafe { msg_send![&*children_ns, addObject: &*child_el] };
        }
        let current_children: *mut AnyObject =
            unsafe { msg_send![&*elem_obj, accessibilityChildren] };
        let same_children = if current_children.is_null() {
            let new_count: usize = unsafe { msg_send![&*children_ns, count] };
            new_count == 0
        } else {
            let eq: Bool = unsafe { msg_send![current_children, isEqualToArray: &*children_ns] };
            eq.as_bool()
        };
        if !same_children {
            let _: () = unsafe { msg_send![&*elem_obj, setAccessibilityChildren: &*children_ns] };
            *changed = true;
        }
        elem_obj
    }

    unsafe fn apply_roots_inner(&mut self, roots: Vec<ParsedRoot>) {
        let Some(view) = self.view.as_ref().and_then(|w| w.load()) else {
            return;
        };
        if self.action.is_none() {
            return;
        }
        self.roots = roots;
        let text_element = text_accessibility::current_element(self.text_ax_handle);

        let mut seen = HashSet::new();
        let mut changed = false;
        let mut focused: Option<Retained<AnyObject>> = None;
        let top_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
        let top = unsafe { Retained::retain(top_raw).expect("NSMutableArray") };
        let view_ptr = (&*view) as *const AnyObject as *mut AnyObject;

        let roots_clone = self.roots.clone();
        for r in &roots_clone {
            for node in &r.nodes {
                let el = unsafe {
                    self.element_for(
                        node,
                        r.root,
                        view_ptr,
                        &text_element,
                        &mut seen,
                        &mut changed,
                        &mut focused,
                    )
                };
                let _: () = unsafe { msg_send![&*top, addObject: &*el] };
            }
        }

        if let Some(text_el) = &text_element {
            let already_focused = focused.as_ref().is_some_and(|f| ptr::eq(&**f, &**text_el));
            if !already_focused {
                let _: () = unsafe { msg_send![&**text_el, setAccessibilityParent: view_ptr] };
                let _: () = unsafe { msg_send![&*top, addObject: &**text_el] };
                focused = Some(text_el.clone());
            }
        }

        let gone_keys: Vec<(u64, u64)> = self
            .elements
            .keys()
            .copied()
            .filter(|k| !seen.contains(k))
            .collect();
        for key in gone_keys {
            if let Some(gone) = self.elements.remove(&key) {
                gone.state.borrow_mut().action = None;
                let _: () = unsafe {
                    msg_send![&*gone.obj, setAccessibilityParent: ptr::null_mut::<AnyObject>()]
                };
                unsafe {
                    NSAccessibilityPostNotification(
                        (&*gone.obj) as *const AnyObject as *mut AnyObject,
                        NSAccessibilityUIElementDestroyedNotification,
                    );
                }
                changed = true;
            }
        }

        let existing_top: *mut AnyObject = unsafe { msg_send![&*view, accessibilityChildren] };
        let same_top = if existing_top.is_null() {
            let new_count: usize = unsafe { msg_send![&*top, count] };
            new_count == 0
        } else {
            let eq: Bool = unsafe { msg_send![existing_top, isEqualToArray: &*top] };
            eq.as_bool()
        };
        if !same_top {
            let _: () = unsafe { msg_send![&*view, setAccessibilityChildren: &*top] };
            changed = true;
        }
        if changed {
            unsafe {
                NSAccessibilityPostNotification(view_ptr, NSAccessibilityLayoutChangedNotification);
            }
        }

        let focused_ptr = focused
            .as_ref()
            .map_or(0usize, |f| (&**f) as *const AnyObject as usize);
        if focused_ptr != self.focused_ptr {
            let app = unsafe { ns_app() };
            let target = focused
                .as_deref()
                .map_or(ptr::null_mut(), |f| f as *const AnyObject as *mut AnyObject);
            let _: () =
                unsafe { msg_send![app, setAccessibilityApplicationFocusedUIElement: target] };
            if !target.is_null() {
                unsafe {
                    NSAccessibilityPostNotification(
                        target,
                        NSAccessibilityFocusedUIElementChangedNotification,
                    );
                }
            }
            self.focused_ptr = focused_ptr;
        }
    }

    unsafe fn clear_inner(&mut self) {
        unsafe { self.apply_roots_inner(Vec::new()) };
        self.roots.clear();
        if self.focused_ptr != 0 {
            let app = unsafe { ns_app() };
            let _: () = unsafe {
                msg_send![
                    app,
                    setAccessibilityApplicationFocusedUIElement: ptr::null_mut::<AnyObject>()
                ]
            };
            self.focused_ptr = 0;
        }
    }
}

thread_local! {
    static NEXT_AX_TREE_HANDLE: RefCell<u32> = const { RefCell::new(1) };
    static AX_TREES: RefCell<HashMap<u32, AxTreeState>> = RefCell::new(HashMap::new());
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_ax_tree_create(
    ns_view: *mut c_void,
    text_ax_handle: u32,
    action: AxTreeActionCallback,
    ctx: *mut c_void,
) -> u32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let view = if ns_view.is_null() {
                None
            } else {
                Some(Weak::new(&*ns_view.cast::<AnyObject>()))
            };
            let handle = NEXT_AX_TREE_HANDLE.with(|next| {
                let mut g = next.borrow_mut();
                let h = *g;
                *g = g.wrapping_add(1).max(1);
                h
            });
            AX_TREES.with(|map| {
                map.borrow_mut().insert(
                    handle,
                    AxTreeState {
                        handle,
                        view,
                        text_ax_handle,
                        action,
                        action_ctx: ctx,
                        frame: None,
                        frame_ctx: ptr::null_mut(),
                        elements: HashMap::new(),
                        roots: Vec::new(),
                        focused_ptr: 0,
                    },
                );
            });
            text_accessibility::set_placement(
                text_ax_handle,
                Some(Rc::new(move || {
                    AX_TREES.with(|map| {
                        if let Some(tree) = map.borrow_mut().get_mut(&handle) {
                            let existing = tree.roots.clone();
                            tree.apply_roots_inner(existing);
                        }
                    });
                })),
            );
            handle
        })
    })
}

/// # Safety
/// `json` must be readable for `json_len` bytes when `json_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_ax_tree_apply_json(
    handle: u32,
    json: *const u8,
    json_len: usize,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            if json_len == 0 {
                AX_TREES.with(|map| {
                    if let Some(tree) = map.borrow_mut().get_mut(&handle) {
                        tree.clear_inner();
                    }
                });
                return 1;
            }
            if json.is_null() {
                set_last_error("missing accessibility tree");
                return -1;
            }
            let raw = std::slice::from_raw_parts(json, json_len);
            let roots = match parse_roots(raw) {
                Ok(r) => r,
                Err(msg) => {
                    set_last_error(msg);
                    return -1;
                }
            };
            AX_TREES.with(|map| {
                if let Some(tree) = map.borrow_mut().get_mut(&handle) {
                    tree.apply_roots_inner(roots);
                }
            });
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_ax_tree_set_frame(
    handle: u32,
    query: AxTreeFrameCallback,
    ctx: *mut c_void,
) {
    ffi_guard((), || {
        AX_TREES.with(|map| {
            if let Some(tree) = map.borrow_mut().get_mut(&handle) {
                tree.frame = query;
                tree.frame_ctx = ctx;
            }
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_ax_tree_clear(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            AX_TREES.with(|map| {
                if let Some(tree) = map.borrow_mut().get_mut(&handle) {
                    tree.clear_inner();
                }
            });
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_ax_tree_detach(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            let removed = AX_TREES.with(|map| map.borrow_mut().remove(&handle));
            if let Some(mut tree) = removed {
                tree.frame = None;
                tree.clear_inner();
                text_accessibility::set_placement(tree.text_ax_handle, None);
                tree.action = None;
                tree.view = None;
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_validates_accessibility_tree_json() {
        let valid = br#"[{
            "root": 1,
            "nodes": [{
                "id": 10,
                "role": "window",
                "name": "Calc",
                "children": [{
                    "id": 11,
                    "role": "button",
                    "name": "7",
                    "children": []
                }]
            }]
        }]"#;
        let roots = parse_roots(valid).expect("valid tree");
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].root, 1);
        assert_eq!(roots[0].nodes[0].children[0].name, "7");
        assert!(is_pressable_role("button"));
        assert!(!is_pressable_role("window"));

        // A published frame is kept; a malformed one is refused.
        let framed = br#"[{"root":1,"nodes":[{"id":1,"role":"button","name":"x","frame":[4,5,60,20],"children":[]}]}]"#;
        assert_eq!(
            parse_roots(framed).expect("framed tree")[0].nodes[0].frame,
            Some([4.0, 5.0, 60.0, 20.0])
        );
        assert_eq!(roots[0].nodes[0].frame, None);
        for bad in [
            br#"[{"root":1,"nodes":[{"id":1,"role":"button","name":"x","frame":[4,5,-1,20],"children":[]}]}]"#.as_slice(),
            br#"[{"root":1,"nodes":[{"id":1,"role":"button","name":"x","frame":[4,5,60],"children":[]}]}]"#.as_slice(),
            br#"[{"root":1,"nodes":[{"id":1,"role":"button","name":"x","frame":"4 5 60 20","children":[]}]}]"#.as_slice(),
        ] {
            assert_eq!(parse_roots(bad).unwrap_err(), "invalid accessibility node");
        }

        // Non-string value rejected
        let bad_val = br#"[{"root":1,"nodes":[{"id":1,"role":"button","name":"x","value":42,"children":[]}]}]"#;
        assert_eq!(
            parse_roots(bad_val).unwrap_err(),
            "invalid accessibility node"
        );

        // Negative id rejected
        let bad_id =
            br#"[{"root":1,"nodes":[{"id":-1,"role":"button","name":"x","children":[]}]}]"#;
        assert_eq!(
            parse_roots(bad_id).unwrap_err(),
            "invalid accessibility node"
        );
    }
}
