//! macOS AppKit main menu bar transport.
//!
//! Replaces `sdk/platform/native/macos/menu-bar.{h,mm}`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::sync::LazyLock;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use serde::Serialize;
use serde_json::Value;

use super::{
    clear_last_error, ffi_guard, ns_app, nsstring, nsstring_from_unichar, nsstring_to_string,
    set_last_error, write_nul_buffer,
};

const K_LEAF: i32 = 0;
const K_SEPARATOR: i32 = 1;
const K_SUBMENU: i32 = 2;
const K_CYCLE: i32 = 3;

const NS_EVENT_TYPE_KEY_DOWN: usize = 10;
const NS_EVENT_MODIFIER_FLAG_SHIFT: usize = 1 << 17;
const NS_EVENT_MODIFIER_FLAG_CONTROL: usize = 1 << 18;
const NS_EVENT_MODIFIER_FLAG_OPTION: usize = 1 << 19;
const NS_EVENT_MODIFIER_FLAG_COMMAND: usize = 1 << 20;
const NS_EVENT_MODIFIER_FLAG_FUNCTION: usize = 1 << 23;

const NS_CONTROL_STATE_VALUE_OFF: isize = 0;
const NS_CONTROL_STATE_VALUE_ON: isize = 1;

const NS_UP_ARROW_FUNCTION_KEY: u16 = 0xf700;
const NS_DOWN_ARROW_FUNCTION_KEY: u16 = 0xf701;
const NS_LEFT_ARROW_FUNCTION_KEY: u16 = 0xf702;
const NS_RIGHT_ARROW_FUNCTION_KEY: u16 = 0xf703;
const NS_F1_FUNCTION_KEY: u16 = 0xf704;
const NS_INSERT_FUNCTION_KEY: u16 = 0xf727;
const NS_DELETE_FUNCTION_KEY: u16 = 0xf728;
const NS_HOME_FUNCTION_KEY: u16 = 0xf729;
const NS_END_FUNCTION_KEY: u16 = 0xf72b;
const NS_PAGE_UP_FUNCTION_KEY: u16 = 0xf72c;
const NS_PAGE_DOWN_FUNCTION_KEY: u16 = 0xf72d;
const NS_BACKSPACE_CHARACTER: u16 = 0x0008;

pub type MenuCommandCallback = Option<extern "C" fn(*const u8, usize, *mut c_void)>;
pub type MenuKeyTakenCallback = Option<extern "C" fn(u16, u64, *mut c_void)>;

/// Parses a Yore chord (`"mod+shift+z"`) into an AppKit key-equivalent UTF-16
/// code unit and `NSEventModifierFlags` bitmask.
pub fn parse_key_equivalent(chord: &str) -> Option<(u16, usize)> {
    let lower = chord.to_lowercase();
    let plus_key = lower.len() > 2 && lower.ends_with("++");
    let head = if plus_key {
        &lower[..lower.len() - 2]
    } else {
        lower.as_str()
    };
    let mut parts: Vec<&str> = head.split('+').collect();
    if plus_key {
        parts.push("+");
    }
    let mut flags: usize = 0;
    let mut name: &str = parts.last().copied().unwrap_or("");
    if parts.len() > 1 {
        for part in &parts[..parts.len() - 1] {
            match *part {
                "mod" | "meta" => flags |= NS_EVENT_MODIFIER_FLAG_COMMAND,
                "ctrl" => flags |= NS_EVENT_MODIFIER_FLAG_CONTROL,
                "alt" => flags |= NS_EVENT_MODIFIER_FLAG_OPTION,
                "shift" => flags |= NS_EVENT_MODIFIER_FLAG_SHIFT,
                _ => {
                    name = lower.as_str();
                    flags = 0;
                    break;
                }
            }
        }
    }
    if name.is_empty() {
        name = "+";
    }
    let ch: u16 = match name {
        "arrowup" => NS_UP_ARROW_FUNCTION_KEY,
        "arrowdown" => NS_DOWN_ARROW_FUNCTION_KEY,
        "arrowleft" => NS_LEFT_ARROW_FUNCTION_KEY,
        "arrowright" => NS_RIGHT_ARROW_FUNCTION_KEY,
        "enter" => b'\r' as u16,
        "escape" => 0x1b,
        "backspace" => NS_BACKSPACE_CHARACTER,
        "delete" => NS_DELETE_FUNCTION_KEY,
        "tab" => b'\t' as u16,
        "space" => b' ' as u16,
        "home" => NS_HOME_FUNCTION_KEY,
        "end" => NS_END_FUNCTION_KEY,
        "pageup" => NS_PAGE_UP_FUNCTION_KEY,
        "pagedown" => NS_PAGE_DOWN_FUNCTION_KEY,
        "insert" => NS_INSERT_FUNCTION_KEY,
        other => {
            let mut utf16 = other.encode_utf16();
            match (utf16.next(), utf16.next()) {
                (Some(unit), None) if unit != 0 => unit,
                _ => {
                    if let Some(rest) = other.strip_prefix('f')
                        && let Ok(n) = rest.parse::<u16>()
                        && (1..=24).contains(&n)
                        && format!("f{n}") == other
                    {
                        NS_F1_FUNCTION_KEY + n - 1
                    } else {
                        return None;
                    }
                }
            }
        }
    };
    if ch == 0 {
        return None;
    }
    Some((ch, flags))
}

struct MenuEntryData {
    kind: i32,
    command: Option<String>,
    enabled: bool,
}

static MENU_ENTRY_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreMenuEntry", class!(NSObject))
        .expect("YoreMenuEntry class registration");
    builder.add_ivar::<*mut c_void>(c"_yore_entry");
    unsafe {
        builder.add_method(
            sel!(dealloc),
            menu_entry_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

extern "C" fn menu_entry_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*MENU_ENTRY_CLASS).instance_variable(c"_yore_entry") {
            let slot = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Box::from_raw(ptr.cast::<MenuEntryData>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSObject)), dealloc];
    }));
}

unsafe fn create_menu_entry(kind: i32) -> Retained<AnyObject> {
    let raw: *mut AnyObject = unsafe { msg_send![*MENU_ENTRY_CLASS, new] };
    assert!(!raw.is_null(), "YoreMenuEntry allocation failed");
    let obj = unsafe { Retained::from_raw(raw).expect("non-null YoreMenuEntry") };
    let data = Box::into_raw(Box::new(MenuEntryData {
        kind,
        command: None,
        enabled: false,
    }))
    .cast::<c_void>();
    if let Some(ivar) = (*MENU_ENTRY_CLASS).instance_variable(c"_yore_entry") {
        unsafe { *ivar.load_ptr::<*mut c_void>(&obj) = data };
    }
    obj
}

unsafe fn entry_data_mut(item: *mut AnyObject) -> Option<&'static mut MenuEntryData> {
    if item.is_null() {
        return None;
    }
    let rep: *mut AnyObject = unsafe { msg_send![item, representedObject] };
    if rep.is_null() {
        return None;
    }
    let is_entry: Bool = unsafe { msg_send![rep, isKindOfClass: *MENU_ENTRY_CLASS] };
    if !is_entry.as_bool() {
        return None;
    }
    let ivar = (*MENU_ENTRY_CLASS).instance_variable(c"_yore_entry")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*rep) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &mut *ptr.cast::<MenuEntryData>() })
    }
}

static MENU_BAR_MENU_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreMenuBarMenu", class!(NSMenu))
        .expect("YoreMenuBarMenu class registration");
    unsafe {
        builder.add_method(
            sel!(performKeyEquivalent:),
            menu_bar_perform_key_equivalent
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
        );
    }
    builder.register()
});

extern "C" fn menu_bar_perform_key_equivalent(
    this: *const AnyObject,
    _cmd: Sel,
    event: *mut AnyObject,
) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let taken: Bool = msg_send![super(&*this, class!(NSMenu)), performKeyEquivalent: event];
        if taken.as_bool() && !event.is_null() {
            let ev_type: usize = msg_send![event, type];
            if ev_type == NS_EVENT_TYPE_KEY_DOWN {
                let key_code: u16 = msg_send![event, keyCode];
                let flags: usize = msg_send![event, modifierFlags];
                let cb = MENU_BAR.with(|slot| {
                    let s = slot.borrow();
                    (s.on_key_taken, s.key_ctx)
                });
                if let (Some(f), ctx) = cb {
                    f(key_code, flags as u64, ctx);
                }
            }
        }
        taken
    }))
    .unwrap_or(Bool::NO)
}

unsafe fn cycle_candidates() -> Vec<Retained<AnyObject>> {
    let app = unsafe { ns_app() };
    let ordered: *mut AnyObject = unsafe { msg_send![app, orderedWindows] };
    if ordered.is_null() {
        return Vec::new();
    }
    let count: usize = unsafe { msg_send![ordered, count] };
    let mut out = Vec::new();
    for i in 0..count {
        let win: *mut AnyObject = unsafe { msg_send![ordered, objectAtIndex: i] };
        if win.is_null() {
            continue;
        }
        let visible: Bool = unsafe { msg_send![win, isVisible] };
        let mini: Bool = unsafe { msg_send![win, isMiniaturized] };
        let parent: *mut AnyObject = unsafe { msg_send![win, parentWindow] };
        let can_key: Bool = unsafe { msg_send![win, canBecomeKeyWindow] };
        if visible.as_bool()
            && !mini.as_bool()
            && parent.is_null()
            && can_key.as_bool()
            && let Some(retained) = unsafe { Retained::retain(win) }
        {
            out.push(retained);
        }
    }
    out
}

static MENU_BAR_TARGET_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreMenuBarTarget", class!(NSObject))
        .expect("YoreMenuBarTarget class registration");
    if let Some(proto) = AnyProtocol::get(c"NSMenuItemValidation") {
        builder.add_protocol(proto);
    }
    unsafe {
        builder.add_method(
            sel!(choose:),
            menu_target_choose as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(cycleWindows:),
            menu_target_cycle_windows as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(validateMenuItem:),
            menu_target_validate as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
        );
    }
    builder.register()
});

extern "C" fn menu_target_choose(_this: *const AnyObject, _cmd: Sel, sender: *mut AnyObject) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(entry) = entry_data_mut(sender) else {
            return;
        };
        if !entry.enabled {
            return;
        }
        let Some(command) = entry.command.as_ref().filter(|c| !c.is_empty()) else {
            return;
        };
        let cb = MENU_BAR.with(|slot| {
            let s = slot.borrow();
            (s.on_command, s.command_ctx)
        });
        if let (Some(f), ctx) = cb {
            f(command.as_ptr(), command.len(), ctx);
        }
    }));
}

extern "C" fn menu_target_cycle_windows(
    _this: *const AnyObject,
    _cmd: Sel,
    _sender: *mut AnyObject,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let windows = cycle_candidates();
        if windows.len() < 2 {
            return;
        }
        if let Some(last) = windows.last() {
            let _: () = msg_send![&**last, makeKeyAndOrderFront: ptr::null_mut::<AnyObject>()];
        }
    }));
}

extern "C" fn menu_target_validate(
    _this: *const AnyObject,
    _cmd: Sel,
    item: *mut AnyObject,
) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(entry) = entry_data_mut(item) else {
            return Bool::YES;
        };
        if entry.kind == K_CYCLE {
            return Bool::new(cycle_candidates().len() > 1);
        }
        Bool::new(entry.enabled)
    }))
    .unwrap_or(Bool::NO)
}

struct MenuBarState {
    bar: Option<Retained<AnyObject>>,
    target: Option<Retained<AnyObject>>,
    app_item: Option<Retained<AnyObject>>,
    tops: HashMap<String, Retained<AnyObject>>,
    on_command: MenuCommandCallback,
    command_ctx: *mut c_void,
    on_key_taken: MenuKeyTakenCallback,
    key_ctx: *mut c_void,
}

impl MenuBarState {
    fn new() -> Self {
        Self {
            bar: None,
            target: None,
            app_item: None,
            tops: HashMap::new(),
            on_command: None,
            command_ctx: ptr::null_mut(),
            on_key_taken: None,
            key_ctx: ptr::null_mut(),
        }
    }

    unsafe fn ensure_initialized(&mut self) {
        if self.bar.is_none() {
            let alloc: *mut AnyObject = unsafe { msg_send![*MENU_BAR_MENU_CLASS, alloc] };
            let title = unsafe { nsstring("Main Menu") };
            let raw: *mut AnyObject = unsafe { msg_send![alloc, initWithTitle: &*title] };
            self.bar = unsafe { Retained::from_raw(raw) };
        }
        if self.target.is_none() {
            let raw: *mut AnyObject = unsafe { msg_send![*MENU_BAR_TARGET_CLASS, new] };
            self.target = unsafe { Retained::from_raw(raw) };
        }
    }

    unsafe fn update_app_menu(&mut self, label_opt: Option<&str>) {
        let label_owned = match label_opt.filter(|s| !s.is_empty()) {
            Some(s) => s.to_string(),
            None => {
                let current: *mut AnyObject =
                    unsafe { msg_send![class!(NSRunningApplication), currentApplication] };
                let loc: *mut AnyObject = if current.is_null() {
                    ptr::null_mut()
                } else {
                    unsafe { msg_send![current, localizedName] }
                };
                unsafe { nsstring_to_string(loc) }.unwrap_or_default()
            }
        };
        let label_ns = unsafe { nsstring(&label_owned) };
        let empty = unsafe { nsstring("") };
        if self.app_item.is_none() {
            let alloc: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), alloc] };
            let item_raw: *mut AnyObject = unsafe {
                msg_send![
                    alloc,
                    initWithTitle: &*label_ns,
                    action: Option::<Sel>::None,
                    keyEquivalent: &*empty
                ]
            };
            let item = unsafe { Retained::from_raw(item_raw).expect("non-null app NSMenuItem") };
            let menu_alloc: *mut AnyObject = unsafe { msg_send![class!(NSMenu), alloc] };
            let menu_raw: *mut AnyObject =
                unsafe { msg_send![menu_alloc, initWithTitle: &*label_ns] };
            let menu = unsafe { Retained::from_raw(menu_raw).expect("non-null app NSMenu") };
            let _: () = unsafe { msg_send![&*item, setSubmenu: &*menu] };

            let _: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*empty,
                    action: sel!(orderFrontStandardAboutPanel:),
                    keyEquivalent: &*empty
                ]
            };
            let sep1: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), separatorItem] };
            let _: () = unsafe { msg_send![&*menu, addItem: sep1] };

            let services_title = unsafe { nsstring("Services") };
            let services_item: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*services_title,
                    action: Option::<Sel>::None,
                    keyEquivalent: &*empty
                ]
            };
            let srv_alloc: *mut AnyObject = unsafe { msg_send![class!(NSMenu), alloc] };
            let srv_menu_raw: *mut AnyObject =
                unsafe { msg_send![srv_alloc, initWithTitle: &*services_title] };
            let srv_menu = unsafe { Retained::from_raw(srv_menu_raw).expect("services menu") };
            let _: () = unsafe { msg_send![services_item, setSubmenu: &*srv_menu] };
            let app = unsafe { ns_app() };
            let _: () = unsafe { msg_send![app, setServicesMenu: &*srv_menu] };

            let sep2: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), separatorItem] };
            let _: () = unsafe { msg_send![&*menu, addItem: sep2] };

            let h_key = unsafe { nsstring("h") };
            let _: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*empty,
                    action: sel!(hide:),
                    keyEquivalent: &*h_key
                ]
            };

            let hide_others_title = unsafe { nsstring("Hide Others") };
            let others: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*hide_others_title,
                    action: sel!(hideOtherApplications:),
                    keyEquivalent: &*h_key
                ]
            };
            let mask = NS_EVENT_MODIFIER_FLAG_COMMAND | NS_EVENT_MODIFIER_FLAG_OPTION;
            let _: () = unsafe { msg_send![others, setKeyEquivalentModifierMask: mask] };

            let show_all_title = unsafe { nsstring("Show All") };
            let _: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*show_all_title,
                    action: sel!(unhideAllApplications:),
                    keyEquivalent: &*empty
                ]
            };

            let sep3: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), separatorItem] };
            let _: () = unsafe { msg_send![&*menu, addItem: sep3] };

            let q_key = unsafe { nsstring("q") };
            let _: *mut AnyObject = unsafe {
                msg_send![
                    &*menu,
                    addItemWithTitle: &*empty,
                    action: sel!(terminate:),
                    keyEquivalent: &*q_key
                ]
            };

            self.app_item = Some(item);
        }

        let app_item = self.app_item.as_ref().expect("app_item initialized");
        let _: () = unsafe { msg_send![&**app_item, setTitle: &*label_ns] };
        let menu: *mut AnyObject = unsafe { msg_send![&**app_item, submenu] };
        let _: () = unsafe { msg_send![menu, setTitle: &*label_ns] };

        let about = unsafe { nsstring(&format!("About {label_owned}")) };
        let hide = unsafe { nsstring(&format!("Hide {label_owned}")) };
        let quit = unsafe { nsstring(&format!("Quit {label_owned}")) };

        let item0: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: 0isize] };
        let item4: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: 4isize] };
        let item8: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: 8isize] };
        let _: () = unsafe { msg_send![item0, setTitle: &*about] };
        let _: () = unsafe { msg_send![item4, setTitle: &*hide] };
        let _: () = unsafe { msg_send![item8, setTitle: &*quit] };
    }
}

thread_local! {
    static MENU_BAR: RefCell<MenuBarState> = RefCell::new(MenuBarState::new());
}

fn json_bool(obj: &serde_json::Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn json_str<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}

fn json_array<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a [Value]> {
    obj.get(key).and_then(Value::as_array).map(Vec::as_slice)
}

fn kind_of(item: &serde_json::Map<String, Value>) -> i32 {
    if json_bool(item, "cycle") {
        K_CYCLE
    } else if json_bool(item, "separator") {
        K_SEPARATOR
    } else if json_array(item, "children").is_some() {
        K_SUBMENU
    } else {
        K_LEAF
    }
}

unsafe fn items_match_menu(items: &[Value], menu: *mut AnyObject) -> bool {
    let total: isize = unsafe { msg_send![menu, numberOfItems] };
    let mut ours: usize = 0;
    while (ours as isize) < total {
        let native: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: ours as isize] };
        if unsafe { entry_data_mut(native) }.is_none() {
            break;
        }
        ours += 1;
    }
    if ours != items.len() {
        return false;
    }
    for (i, item_val) in items.iter().enumerate() {
        let Some(item) = item_val.as_object() else {
            return false;
        };
        let native: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: i as isize] };
        let Some(entry) = (unsafe { entry_data_mut(native) }) else {
            return false;
        };
        let kind = kind_of(item);
        if entry.kind != kind {
            return false;
        }
        if kind == K_SUBMENU {
            let sub: *mut AnyObject = unsafe { msg_send![native, submenu] };
            let children = json_array(item, "children").unwrap_or(&[]);
            if sub.is_null() || !unsafe { items_match_menu(children, sub) } {
                return false;
            }
        }
    }
    true
}

unsafe fn update_menu_item(
    target: &AnyObject,
    native: *mut AnyObject,
    item: &serde_json::Map<String, Value>,
) {
    let Some(entry) = (unsafe { entry_data_mut(native) }) else {
        return;
    };
    let kind = entry.kind;
    if kind == K_SEPARATOR {
        return;
    }
    entry.enabled = kind == K_CYCLE || json_bool(item, "enabled");
    entry.command = json_str(item, "id").map(ToOwned::to_owned);

    let label = if kind == K_CYCLE {
        "Cycle Through Windows"
    } else {
        json_str(item, "label").unwrap_or("")
    };
    let current_title: *mut AnyObject = unsafe { msg_send![native, title] };
    if unsafe { nsstring_to_string(current_title) }.as_deref() != Some(label) {
        let label_ns = unsafe { nsstring(label) };
        let _: () = unsafe { msg_send![native, setTitle: &*label_ns] };
    }

    let mut key_ns = unsafe { nsstring("") };
    let mut mask = NS_EVENT_MODIFIER_FLAG_COMMAND;
    let chord = if kind == K_CYCLE {
        Some("mod+`")
    } else {
        json_str(item, "shortcut")
    };
    if kind != K_SUBMENU
        && let Some(c) = chord
        && let Some((ch, parsed_mask)) = parse_key_equivalent(c)
    {
        key_ns = unsafe { nsstring_from_unichar(ch) };
        mask = parsed_mask;
    }
    let current_key: *mut AnyObject = unsafe { msg_send![native, keyEquivalent] };
    let equal: Bool = unsafe { msg_send![current_key, isEqualToString: &*key_ns] };
    if !equal.as_bool() {
        let _: () = unsafe { msg_send![native, setKeyEquivalent: &*key_ns] };
    }
    let current_mask: usize = unsafe { msg_send![native, keyEquivalentModifierMask] };
    if current_mask != mask {
        let _: () = unsafe { msg_send![native, setKeyEquivalentModifierMask: mask] };
    }

    let checked = item
        .get("checked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let state = if checked {
        NS_CONTROL_STATE_VALUE_ON
    } else {
        NS_CONTROL_STATE_VALUE_OFF
    };
    let _: () = unsafe { msg_send![native, setState: state] };

    if kind == K_SUBMENU {
        let _: () = unsafe { msg_send![native, setEnabled: Bool::new(entry.enabled)] };
        let sub: *mut AnyObject = unsafe { msg_send![native, submenu] };
        if !sub.is_null() {
            let label_ns = unsafe { nsstring(label) };
            let _: () = unsafe { msg_send![sub, setTitle: &*label_ns] };
            let children = json_array(item, "children").unwrap_or(&[]);
            unsafe { sync_menu(target, children, sub) };
        }
    }
}

unsafe fn make_menu_item(
    target: &AnyObject,
    item: &serde_json::Map<String, Value>,
) -> Retained<AnyObject> {
    let kind = kind_of(item);
    let entry = unsafe { create_menu_entry(kind) };
    let native: Retained<AnyObject> = if kind == K_SEPARATOR {
        let raw: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), separatorItem] };
        unsafe { Retained::retain(raw).expect("non-null separator NSMenuItem") }
    } else {
        let raw: *mut AnyObject = unsafe { msg_send![class!(NSMenuItem), new] };
        unsafe { Retained::from_raw(raw).expect("non-null NSMenuItem") }
    };
    let _: () = unsafe { msg_send![&*native, setRepresentedObject: &*entry] };
    if kind == K_LEAF || kind == K_CYCLE {
        let _: () = unsafe { msg_send![&*native, setTarget: target] };
        let action = if kind == K_CYCLE {
            sel!(cycleWindows:)
        } else {
            sel!(choose:)
        };
        let _: () = unsafe { msg_send![&*native, setAction: action] };
    } else if kind == K_SUBMENU {
        let alloc: *mut AnyObject = unsafe { msg_send![class!(NSMenu), alloc] };
        let empty = unsafe { nsstring("") };
        let sub_raw: *mut AnyObject = unsafe { msg_send![alloc, initWithTitle: &*empty] };
        let sub = unsafe { Retained::from_raw(sub_raw).expect("non-null submenu") };
        let _: () = unsafe { msg_send![&*native, setSubmenu: &*sub] };
    }
    unsafe {
        update_menu_item(
            target,
            (&*native) as *const AnyObject as *mut AnyObject,
            item,
        )
    };
    native
}

unsafe fn sync_menu(target: &AnyObject, items: &[Value], menu: *mut AnyObject) {
    if unsafe { items_match_menu(items, menu) } {
        for (i, item_val) in items.iter().enumerate() {
            if let Some(item) = item_val.as_object() {
                let native: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: i as isize] };
                unsafe { update_menu_item(target, native, item) };
            }
        }
        return;
    }
    loop {
        let count: isize = unsafe { msg_send![menu, numberOfItems] };
        if count <= 0 {
            break;
        }
        let first: *mut AnyObject = unsafe { msg_send![menu, itemAtIndex: 0isize] };
        if unsafe { entry_data_mut(first) }.is_none() {
            break;
        }
        let _: () = unsafe { msg_send![menu, removeItemAtIndex: 0isize] };
    }
    let mut at: isize = 0;
    for item_val in items {
        if let Some(item) = item_val.as_object() {
            let native = unsafe { make_menu_item(target, item) };
            let _: () = unsafe { msg_send![menu, insertItem: &*native, atIndex: at] };
            at += 1;
        }
    }
}

fn modifier_names(mask: usize) -> Vec<&'static str> {
    let mut names = Vec::new();
    if mask & NS_EVENT_MODIFIER_FLAG_CONTROL != 0 {
        names.push("ctrl");
    }
    if mask & NS_EVENT_MODIFIER_FLAG_OPTION != 0 {
        names.push("alt");
    }
    if mask & NS_EVENT_MODIFIER_FLAG_SHIFT != 0 {
        names.push("shift");
    }
    if mask & NS_EVENT_MODIFIER_FLAG_COMMAND != 0 {
        names.push("cmd");
    }
    if mask & NS_EVENT_MODIFIER_FLAG_FUNCTION != 0 {
        names.push("fn");
    }
    names
}

#[derive(Serialize)]
#[serde(untagged)]
enum SnapshotItem {
    Separator {
        separator: bool,
        own: bool,
    },
    Normal {
        title: String,
        key: String,
        modifiers: Vec<&'static str>,
        enabled: bool,
        checked: bool,
        action: String,
        own: bool,
        alternate: bool,
        hidden: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        items: Option<Vec<SnapshotItem>>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MenuBarSnapshot {
    menus: Vec<SnapshotItem>,
    windows_menu: Option<String>,
    help_menu: Option<String>,
    services: bool,
}

unsafe fn describe_menu(menu: *mut AnyObject) -> Vec<SnapshotItem> {
    let item_array: *mut AnyObject = unsafe { msg_send![menu, itemArray] };
    if item_array.is_null() {
        return Vec::new();
    }
    let count: usize = unsafe { msg_send![item_array, count] };
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let item: *mut AnyObject = unsafe { msg_send![item_array, objectAtIndex: i] };
        if item.is_null() {
            continue;
        }
        let is_sep: Bool = unsafe { msg_send![item, isSeparatorItem] };
        let entry = unsafe { entry_data_mut(item) };
        if is_sep.as_bool() {
            out.push(SnapshotItem::Separator {
                separator: true,
                own: entry.is_some(),
            });
            continue;
        }
        let title_ns: *mut AnyObject = unsafe { msg_send![item, title] };
        let title = unsafe { nsstring_to_string(title_ns) }.unwrap_or_default();
        let key_ns: *mut AnyObject = unsafe { msg_send![item, keyEquivalent] };
        let key = unsafe { nsstring_to_string(key_ns) }.unwrap_or_default();
        let modifiers = if key.is_empty() {
            Vec::new()
        } else {
            let mask: usize = unsafe { msg_send![item, keyEquivalentModifierMask] };
            modifier_names(mask)
        };
        let is_enabled_native: Bool = unsafe { msg_send![item, isEnabled] };
        let enabled = match entry.as_deref() {
            Some(e) => e.kind == K_CYCLE || e.enabled,
            None => is_enabled_native.as_bool(),
        };
        let state: isize = unsafe { msg_send![item, state] };
        let action_sel: Option<Sel> = unsafe { msg_send![item, action] };
        let action = action_sel
            .map(|s| s.name().to_string_lossy().into_owned())
            .unwrap_or_default();
        let is_alt: Bool = unsafe { msg_send![item, isAlternate] };
        let is_hidden: Bool = unsafe { msg_send![item, isHidden] };
        let command = entry.as_deref().and_then(|e| e.command.clone());
        let sub: *mut AnyObject = unsafe { msg_send![item, submenu] };
        let items = if sub.is_null() {
            None
        } else {
            Some(unsafe { describe_menu(sub) })
        };
        out.push(SnapshotItem::Normal {
            title,
            key,
            modifiers,
            enabled,
            checked: state == NS_CONTROL_STATE_VALUE_ON,
            action,
            own: entry.is_some(),
            alternate: is_alt.as_bool(),
            hidden: is_hidden.as_bool(),
            command,
            items,
        });
    }
    out
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_menu_bar_set_callbacks(
    on_command: MenuCommandCallback,
    command_ctx: *mut c_void,
    on_key_taken: MenuKeyTakenCallback,
    key_ctx: *mut c_void,
) {
    ffi_guard((), || {
        MENU_BAR.with(|slot| {
            let mut s = slot.borrow_mut();
            s.on_command = on_command;
            s.command_ctx = command_ctx;
            s.on_key_taken = on_key_taken;
            s.key_ctx = key_ctx;
        });
    });
}

/// # Safety
/// `json` must be readable for `json_len` bytes when `json_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_menu_bar_apply(json: *const u8, json_len: usize) -> i32 {
    ffi_guard(0, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let raw = if json.is_null() || json_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(json, json_len)
            };
            let parsed: Value = match serde_json::from_slice(raw) {
                Ok(v) => v,
                Err(e) => {
                    set_last_error(e.to_string());
                    return 0;
                }
            };
            let Some(obj) = parsed.as_object() else {
                set_last_error("menu bar description is not an object");
                return 0;
            };
            let Some(menus) = json_array(obj, "menus") else {
                set_last_error("menu bar description has no menus");
                return 0;
            };

            let _: () = msg_send![class!(NSWindow), setAllowsAutomaticWindowTabbing: Bool::NO];

            MENU_BAR.with(|slot| {
                let mut state = slot.borrow_mut();
                state.ensure_initialized();
                state.update_app_menu(json_str(obj, "appLabel"));
                let target = state.target.clone().expect("target");
                let bar = state.bar.clone().expect("bar");
                let app_item = state.app_item.clone().expect("app_item");

                let mut wanted: Vec<Retained<AnyObject>> = vec![app_item];
                let mut wanted_titles: Vec<String> = Vec::new();
                let mut windows_menu: Option<Retained<AnyObject>> = None;
                let mut help_menu: Option<Retained<AnyObject>> = None;

                for menu_val in menus {
                    let Some(menu_obj) = menu_val.as_object() else {
                        continue;
                    };
                    let Some(title) = json_str(menu_obj, "title").filter(|t| !t.is_empty()) else {
                        continue;
                    };
                    let top = state
                        .tops
                        .entry(title.to_string())
                        .or_insert_with(|| {
                            let title_ns = nsstring(title);
                            let empty = nsstring("");
                            let alloc: *mut AnyObject = msg_send![class!(NSMenuItem), alloc];
                            let top_raw: *mut AnyObject = msg_send![
                                alloc,
                                initWithTitle: &*title_ns,
                                action: Option::<Sel>::None,
                                keyEquivalent: &*empty
                            ];
                            let top_item = Retained::from_raw(top_raw).expect("top NSMenuItem");
                            let sub_alloc: *mut AnyObject = msg_send![class!(NSMenu), alloc];
                            let sub_raw: *mut AnyObject =
                                msg_send![sub_alloc, initWithTitle: &*title_ns];
                            let sub = Retained::from_raw(sub_raw).expect("top NSMenu");
                            let _: () = msg_send![&*top_item, setSubmenu: &*sub];
                            top_item
                        })
                        .clone();
                    wanted_titles.push(title.to_string());

                    let role = json_str(menu_obj, "role");
                    let raw_items = json_array(menu_obj, "items").unwrap_or(&[]);
                    let sub: *mut AnyObject = msg_send![&*top, submenu];
                    let mut owned_items: Vec<Value>;
                    let items: &[Value] = if role == Some("window") {
                        windows_menu = Retained::retain(sub);
                        owned_items = raw_items.to_vec();
                        if !raw_items.is_empty() {
                            owned_items.push(serde_json::json!({ "separator": true }));
                        }
                        owned_items.push(serde_json::json!({ "cycle": true }));
                        &owned_items
                    } else {
                        if role == Some("help") {
                            help_menu = Retained::retain(sub);
                        }
                        raw_items
                    };
                    sync_menu(&target, items, sub);
                    wanted.push(top);
                }

                state
                    .tops
                    .retain(|k, _| wanted_titles.iter().any(|w| w == k));

                // Update _bar items only if the sequence changed.
                let current_items: *mut AnyObject = msg_send![&*bar, itemArray];
                let current_count: usize = if current_items.is_null() {
                    0
                } else {
                    msg_send![current_items, count]
                };
                let same = current_count == wanted.len()
                    && (0..current_count).all(|i| {
                        let cur: *mut AnyObject = msg_send![current_items, objectAtIndex: i];
                        ptr::eq(cur, &*wanted[i])
                    });
                if !same {
                    let _: () = msg_send![&*bar, removeAllItems];
                    for top in &wanted {
                        let _: () = msg_send![&*bar, addItem: &**top];
                    }
                }

                let app = ns_app();
                let current_main: *mut AnyObject = msg_send![app, mainMenu];
                if !ptr::eq(current_main, &*bar) {
                    let _: () = msg_send![app, setMainMenu: &*bar];
                }
                if let Some(wm) = windows_menu {
                    let current_wm: *mut AnyObject = msg_send![app, windowsMenu];
                    if !ptr::eq(current_wm, &*wm) {
                        let _: () = msg_send![app, setWindowsMenu: &*wm];
                    }
                }
                if let Some(hm) = help_menu {
                    let current_hm: *mut AnyObject = msg_send![app, helpMenu];
                    if !ptr::eq(current_hm, &*hm) {
                        let _: () = msg_send![app, setHelpMenu: &*hm];
                    }
                }
            });
            1
        })
    })
}

/// # Safety
/// `out` must be writable for `cap` bytes when non-null, and `needed` must be valid or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_menu_bar_snapshot(out: *mut u8, cap: usize, needed: *mut u32) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let app = ns_app();
            let main: *mut AnyObject = msg_send![app, mainMenu];
            let wm: *mut AnyObject = msg_send![app, windowsMenu];
            let hm: *mut AnyObject = msg_send![app, helpMenu];
            let sm: *mut AnyObject = msg_send![app, servicesMenu];

            let wm_title = if wm.is_null() {
                None
            } else {
                let t: *mut AnyObject = msg_send![wm, title];
                nsstring_to_string(t)
            };
            let hm_title = if hm.is_null() {
                None
            } else {
                let t: *mut AnyObject = msg_send![hm, title];
                nsstring_to_string(t)
            };
            let snapshot = MenuBarSnapshot {
                menus: if main.is_null() {
                    Vec::new()
                } else {
                    describe_menu(main)
                },
                windows_menu: wm_title,
                help_menu: hm_title,
                services: !sm.is_null(),
            };
            let json = serde_json::to_vec(&snapshot).unwrap_or_else(|_| b"{}".to_vec());
            write_nul_buffer(&json, out, cap, needed)
        })
    })
}

/// # Safety
/// `json` must be readable for `json_len` bytes when `json_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_menu_bar_perform_path(json: *const u8, json_len: usize) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let raw = if json.is_null() || json_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(json, json_len)
            };
            let parsed: Value = match serde_json::from_slice(raw) {
                Ok(v) => v,
                Err(_) => {
                    set_last_error("menu path is not an array");
                    return -1;
                }
            };
            let Some(path) = parsed.as_array() else {
                set_last_error("menu path is not an array");
                return -1;
            };
            let app = ns_app();
            let mut menu: *mut AnyObject = msg_send![app, mainMenu];
            for (i, step) in path.iter().enumerate() {
                let Some(idx_i64) = step.as_i64() else {
                    return 0;
                };
                let index = idx_i64 as isize;
                if menu.is_null() {
                    return 0;
                }
                let count: isize = msg_send![menu, numberOfItems];
                if index < 0 || index >= count {
                    return 0;
                }
                if i + 1 == path.len() {
                    let item: *mut AnyObject = msg_send![menu, itemAtIndex: index];
                    let _: () = msg_send![menu, update];
                    let enabled: Bool = msg_send![item, isEnabled];
                    let sub: *mut AnyObject = msg_send![item, submenu];
                    if !enabled.as_bool() || !sub.is_null() {
                        return 0;
                    }
                    let _: () = msg_send![menu, performActionForItemAtIndex: index];
                    return 1;
                }
                let item: *mut AnyObject = msg_send![menu, itemAtIndex: index];
                menu = msg_send![item, submenu];
            }
            0
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_equivalent_parses_chords_modifiers_and_specials() {
        assert_eq!(
            parse_key_equivalent("mod+s"),
            Some((b's' as u16, NS_EVENT_MODIFIER_FLAG_COMMAND))
        );
        assert_eq!(
            parse_key_equivalent("mod+shift+Z"),
            Some((
                b'z' as u16,
                NS_EVENT_MODIFIER_FLAG_COMMAND | NS_EVENT_MODIFIER_FLAG_SHIFT
            ))
        );
        assert_eq!(
            parse_key_equivalent("ctrl+alt+meta+f12"),
            Some((
                NS_F1_FUNCTION_KEY + 11,
                NS_EVENT_MODIFIER_FLAG_CONTROL
                    | NS_EVENT_MODIFIER_FLAG_OPTION
                    | NS_EVENT_MODIFIER_FLAG_COMMAND
            ))
        );
        assert_eq!(
            parse_key_equivalent("mod++"),
            Some((b'+' as u16, NS_EVENT_MODIFIER_FLAG_COMMAND))
        );
        assert_eq!(parse_key_equivalent("+"), Some((b'+' as u16, 0)));
        assert_eq!(
            parse_key_equivalent("mod+ArrowUp"),
            Some((NS_UP_ARROW_FUNCTION_KEY, NS_EVENT_MODIFIER_FLAG_COMMAND))
        );
        assert_eq!(parse_key_equivalent("enter"), Some((b'\r' as u16, 0)));
        assert_eq!(parse_key_equivalent("escape"), Some((0x1b, 0)));
        assert_eq!(parse_key_equivalent("f0"), None);
        assert_eq!(parse_key_equivalent("f25"), None);
        assert_eq!(parse_key_equivalent("f01"), None);
        assert_eq!(parse_key_equivalent("unknownkey"), None);
        assert_eq!(parse_key_equivalent("bogus+x"), None);
    }
}
