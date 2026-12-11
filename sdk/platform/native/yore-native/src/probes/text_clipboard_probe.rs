//! macOS general pasteboard save/restore probe (`scripts/native/text-clipboard-probe.mm`).

use std::ffi::c_int;
use std::sync::Mutex;

use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::SendRetained;

struct ClipboardState {
    saved: Option<SendRetained>,
    owned_change: isize,
}

static STATE: Mutex<ClipboardState> = Mutex::new(ClipboardState {
    saved: None,
    owned_change: 0,
});

#[unsafe(no_mangle)]
pub extern "C" fn clipboard_save() -> c_int {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            return 0;
        }
        let before: isize = msg_send![board, changeCount];
        let items_raw: *mut AnyObject = msg_send![class!(NSMutableArray), new];
        let Some(items) = Retained::from_raw(items_raw) else {
            return 0;
        };
        let sources: *mut AnyObject = msg_send![board, pasteboardItems];
        if !sources.is_null() {
            let source_count: usize = msg_send![sources, count];
            for i in 0..source_count {
                let source: *mut AnyObject = msg_send![sources, objectAtIndex: i];
                let copy_raw: *mut AnyObject = msg_send![class!(NSPasteboardItem), new];
                let Some(copy) = Retained::from_raw(copy_raw) else {
                    return 0;
                };
                let types: *mut AnyObject = msg_send![source, types];
                if !types.is_null() {
                    let type_count: usize = msg_send![types, count];
                    for j in 0..type_count {
                        let ty: *mut AnyObject = msg_send![types, objectAtIndex: j];
                        let data: *mut AnyObject = msg_send![source, dataForType: ty];
                        if data.is_null() {
                            return 0;
                        }
                        let ok: Bool = msg_send![&*copy, setData: data, forType: ty];
                        if !ok.as_bool() {
                            return 0;
                        }
                    }
                }
                let _: () = msg_send![&*items, addObject: &*copy];
            }
        }
        let after: isize = msg_send![board, changeCount];
        if before != after {
            return 0;
        }
        let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
        state.saved = Some(SendRetained(items));
        state.owned_change = before;
        1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn clipboard_owned() {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if !board.is_null() {
            let count: isize = msg_send![board, changeCount];
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            state.owned_change = count;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn clipboard_restore() -> c_int {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        let (saved, owned_change) = {
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            (state.saved.take(), state.owned_change)
        };
        let Some(SendRetained(items)) = saved else {
            return 0;
        };
        if board.is_null() {
            return 0;
        }
        let current: isize = msg_send![board, changeCount];
        if current != owned_change {
            return 2;
        }
        let _: isize = msg_send![board, clearContents];
        let count: usize = msg_send![&*items, count];
        let result = if count == 0 {
            true
        } else {
            let ok: Bool = msg_send![board, writeObjects: &*items];
            ok.as_bool()
        };
        c_int::from(result)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn clipboard_count() -> c_int {
    autoreleasepool(|_| unsafe {
        let board: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if board.is_null() {
            return 0;
        }
        let count: isize = msg_send![board, changeCount];
        count as c_int
    })
}
