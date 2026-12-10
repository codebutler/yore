//! macOS AppKit NSOpenPanel / NSSavePanel and Move to Trash peer.
//!
//! Replaces `sdk/platform/native/macos/file-panels.{h,mm}`.

use std::cell::RefCell;
use std::ffi::{CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use serde::Serialize;
use serde_json::Value;

use super::{
    clear_last_error, ffi_guard, nserror_description, nsstring, nsstring_to_string,
    nsurl_file_path, set_last_error, utf8_from_raw, write_nul_buffer,
};

const K_SHOWING: i32 = 0;
const K_PICKED: i32 = 1;
const K_CANCELLED: i32 = 2;
const K_IDLE: i32 = -2;

const NS_MODAL_RESPONSE_OK: isize = 1;
const NS_MODAL_RESPONSE_CANCEL: isize = 0;

#[link(name = "UniformTypeIdentifiers", kind = "framework")]
unsafe extern "C" {}

struct FilePanelsState {
    panel: Option<Retained<AnyObject>>,
    generation: u64,
    state: i32,
    paths: Vec<String>,
    failure: Option<CString>,
}

impl FilePanelsState {
    const fn new() -> Self {
        Self {
            panel: None,
            generation: 0,
            state: K_IDLE,
            paths: Vec::new(),
            failure: None,
        }
    }

    fn set_failure(&mut self, msg: &str) {
        self.failure = CString::new(msg.replace('\0', " ")).ok();
    }
}

thread_local! {
    static PANELS: RefCell<FilePanelsState> = const { RefCell::new(FilePanelsState::new()) };
}

fn non_empty_string_field<'a>(
    obj: &'a serde_json::Map<String, Value>,
    key: &str,
) -> Option<&'a str> {
    obj.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn non_empty_strings_field<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Vec<&'a str> {
    let Some(items) = obj.get(key).and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| !s.is_empty())
        .collect()
}

unsafe fn content_types(obj: &serde_json::Map<String, Value>) -> Retained<AnyObject> {
    let array_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
    let array = unsafe { Retained::retain(array_raw).expect("non-null NSMutableArray") };
    let ut_class = class!(UTType);

    for ext in non_empty_strings_field(obj, "extensions") {
        let s = unsafe { nsstring(ext) };
        let ut: *mut AnyObject = unsafe { msg_send![ut_class, typeWithFilenameExtension: &*s] };
        if !ut.is_null() {
            let _: () = unsafe { msg_send![&*array, addObject: ut] };
        }
    }
    for mime in non_empty_strings_field(obj, "mimeTypes") {
        let s = unsafe { nsstring(mime) };
        let ut: *mut AnyObject = unsafe { msg_send![ut_class, typeWithMIMEType: &*s] };
        if !ut.is_null() {
            let _: () = unsafe { msg_send![&*array, addObject: ut] };
        }
    }
    for ident in non_empty_strings_field(obj, "typeIdentifiers") {
        let s = unsafe { nsstring(ident) };
        let ut: *mut AnyObject = unsafe { msg_send![ut_class, typeWithIdentifier: &*s] };
        if !ut.is_null() {
            let _: () = unsafe { msg_send![&*array, addObject: ut] };
        }
    }
    array
}

unsafe fn panel_closed(generation: u64, response: isize) {
    let panel = PANELS.with(|slot| {
        let mut s = slot.borrow_mut();
        if s.generation != generation || s.state != K_SHOWING {
            return None;
        }
        s.panel.take()
    });
    let Some(panel) = panel else {
        return;
    };
    if response != NS_MODAL_RESPONSE_OK {
        PANELS.with(|slot| {
            let mut s = slot.borrow_mut();
            if s.generation == generation {
                s.state = K_CANCELLED;
            }
        });
        return;
    }

    let mut paths = Vec::new();
    let is_open: Bool = unsafe { msg_send![&*panel, isKindOfClass: class!(NSOpenPanel)] };
    if is_open.as_bool() {
        let urls: *mut AnyObject = unsafe { msg_send![&*panel, URLs] };
        if !urls.is_null() {
            let count: usize = unsafe { msg_send![urls, count] };
            for i in 0..count {
                let url: *mut AnyObject = unsafe { msg_send![urls, objectAtIndex: i] };
                if !url.is_null() {
                    let path_ns: *mut AnyObject = unsafe { msg_send![url, path] };
                    if let Some(p) = unsafe { nsstring_to_string(path_ns) } {
                        paths.push(p);
                    }
                }
            }
        }
    } else {
        let url: *mut AnyObject = unsafe { msg_send![&*panel, URL] };
        if !url.is_null() {
            let path_ns: *mut AnyObject = unsafe { msg_send![url, path] };
            if let Some(p) = unsafe { nsstring_to_string(path_ns) } {
                paths.push(p);
            }
        }
    }

    PANELS.with(|slot| {
        let mut s = slot.borrow_mut();
        if s.generation == generation {
            let picked = !paths.is_empty();
            s.paths = paths;
            s.state = if picked { K_PICKED } else { K_CANCELLED };
        }
    });
}

/// # Safety
/// `json` must be valid for `json_len` bytes (or null if `json_len == 0`), and `ns_window` must be null or a valid `NSWindow*`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_file_panels_open(
    json: *const u8,
    json_len: usize,
    ns_window: *mut c_void,
) -> i32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let already_showing = PANELS.with(|slot| {
                let mut s = slot.borrow_mut();
                if s.state == K_SHOWING {
                    s.set_failure("a file panel is already showing");
                    return true;
                }
                s.state = K_IDLE;
                s.paths.clear();
                s.failure = None;
                false
            });
            if already_showing {
                return 0;
            }

            let raw = if json.is_null() || json_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(json, json_len)
            };
            let parsed: Value = match serde_json::from_slice(raw) {
                Ok(v) => v,
                Err(_) => {
                    PANELS.with(|slot| {
                        slot.borrow_mut()
                            .set_failure("the file panel request is not a JSON object");
                    });
                    return 0;
                }
            };
            let Some(request) = parsed.as_object() else {
                PANELS.with(|slot| {
                    slot.borrow_mut()
                        .set_failure("the file panel request is not a JSON object");
                });
                return 0;
            };

            let mode = non_empty_string_field(request, "mode").unwrap_or("");
            let is_save = mode == "save";
            if !is_save && mode != "file" && mode != "directory" && mode != "any" {
                PANELS.with(|slot| {
                    slot.borrow_mut()
                        .set_failure("the file panel request has no known mode");
                });
                return 0;
            }

            let panel: Retained<AnyObject> = if is_save {
                let p_raw: *mut AnyObject = msg_send![class!(NSSavePanel), savePanel];
                let p = Retained::retain(p_raw).expect("non-null NSSavePanel");
                let _: () = msg_send![&*p, setCanCreateDirectories: Bool::YES];
                if let Some(name) = non_empty_string_field(request, "defaultName") {
                    let s = nsstring(name);
                    let _: () = msg_send![&*p, setNameFieldStringValue: &*s];
                }
                p
            } else {
                let p_raw: *mut AnyObject = msg_send![class!(NSOpenPanel), openPanel];
                let p = Retained::retain(p_raw).expect("non-null NSOpenPanel");
                let _: () = msg_send![&*p, setCanChooseFiles: Bool::new(mode != "directory")];
                let _: () = msg_send![&*p, setCanChooseDirectories: Bool::new(mode != "file")];
                let multiple = request.get("multiple").and_then(Value::as_bool) == Some(true);
                let _: () = msg_send![&*p, setAllowsMultipleSelection: Bool::new(multiple)];
                let _: () = msg_send![&*p, setResolvesAliases: Bool::YES];
                p
            };

            if let Some(title) = non_empty_string_field(request, "title") {
                let s = nsstring(title);
                let _: () = msg_send![&*panel, setTitle: &*s];
            }
            if let Some(message) = non_empty_string_field(request, "message") {
                let s = nsstring(message);
                let _: () = msg_send![&*panel, setMessage: &*s];
            }
            if let Some(prompt) = non_empty_string_field(request, "okLabel") {
                let s = nsstring(prompt);
                let _: () = msg_send![&*panel, setPrompt: &*s];
            }
            if let Some(start) = non_empty_string_field(request, "startPath") {
                let url = nsurl_file_path(start, true);
                let _: () = msg_send![&*panel, setDirectoryURL: &*url];
            }
            let types = content_types(request);
            let types_count: usize = msg_send![&*types, count];
            if types_count > 0 && mode != "directory" {
                let _: () = msg_send![&*panel, setAllowedContentTypes: &*types];
            }

            let generation = PANELS.with(|slot| {
                let mut s = slot.borrow_mut();
                s.generation = s.generation.wrapping_add(1);
                s.panel = Some(panel.clone());
                s.state = K_SHOWING;
                s.generation
            });

            let done = RcBlock::new(move |response: isize| {
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    panel_closed(generation, response);
                }));
            });

            if !ns_window.is_null() {
                let window = ns_window.cast::<AnyObject>();
                let _: () = msg_send![
                    &*panel,
                    beginSheetModalForWindow: window,
                    completionHandler: &*done
                ];
            } else {
                let _: () = msg_send![&*panel, beginWithCompletionHandler: &*done];
            }
            1
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_panels_state() -> i32 {
    ffi_guard(K_IDLE, || PANELS.with(|slot| slot.borrow().state))
}

#[derive(Serialize)]
struct PathsPayload<'a> {
    paths: &'a [String],
}

/// # Safety
/// `out` must be writable for `cap` bytes when non-null, and `needed` must be valid or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_file_panels_paths_json(
    out: *mut u8,
    cap: usize,
    needed: *mut u32,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        let json = PANELS.with(|slot| {
            let s = slot.borrow();
            serde_json::to_vec(&PathsPayload { paths: &s.paths })
        });
        match json {
            Ok(bytes) => unsafe { write_nul_buffer(&bytes, out, cap, needed) },
            Err(_) => {
                set_last_error("file panel paths are not encodable");
                -1
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_panels_cancel() {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            let active = PANELS.with(|slot| {
                let s = slot.borrow();
                if s.state != K_SHOWING {
                    return None;
                }
                s.panel.clone().map(|p| (s.generation, p))
            });
            let Some((generation, panel)) = active else {
                return;
            };
            let sheet_parent: *mut AnyObject = msg_send![&*panel, sheetParent];
            if !sheet_parent.is_null() {
                let _: () = msg_send![
                    sheet_parent,
                    endSheet: &*panel,
                    returnCode: NS_MODAL_RESPONSE_CANCEL
                ];
            } else {
                let _: () = msg_send![&*panel, cancel: ptr::null_mut::<AnyObject>()];
            }
            let visible: Bool = msg_send![&*panel, isVisible];
            if !visible.as_bool() {
                panel_closed(generation, NS_MODAL_RESPONSE_CANCEL);
            }
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_panels_finish() {
    ffi_guard((), || {
        PANELS.with(|slot| {
            let mut s = slot.borrow_mut();
            if s.state == K_SHOWING {
                return;
            }
            s.state = K_IDLE;
            s.paths.clear();
            s.failure = None;
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_panels_failure() -> *const c_char {
    ffi_guard(ptr::null(), || {
        PANELS.with(|slot| {
            slot.borrow()
                .failure
                .as_ref()
                .map_or(ptr::null(), |s| s.as_ptr())
        })
    })
}

/// # Safety
/// `path` must be readable for `path_len` bytes and `out` writable for `cap` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_file_panels_trash(
    path: *const u8,
    path_len: usize,
    out: *mut u8,
    cap: usize,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let Some(path_str) = utf8_from_raw(path, path_len).filter(|s| !s.is_empty()) else {
                set_last_error("invalid path to trash");
                return -1;
            };
            let url = nsurl_file_path(path_str, false);
            let fm: *mut AnyObject = msg_send![class!(NSFileManager), defaultManager];
            let mut trashed: *mut AnyObject = ptr::null_mut();
            let mut error: *mut AnyObject = ptr::null_mut();
            let moved: Bool = msg_send![
                fm,
                trashItemAtURL: &*url,
                resultingItemURL: &mut trashed,
                error: &mut error
            ];
            let trashed_path = if moved.as_bool() && !trashed.is_null() {
                let p_ns: *mut AnyObject = msg_send![trashed, path];
                nsstring_to_string(p_ns)
            } else {
                None
            };
            let Some(trashed_str) = trashed_path else {
                let msg = nserror_description(error)
                    .unwrap_or_else(|| "the item could not be moved to the Trash".to_string());
                set_last_error(msg);
                return -1;
            };
            let bytes = trashed_str.as_bytes();
            let Ok(len) = i32::try_from(bytes.len()) else {
                set_last_error("trash result buffer too small");
                return -1;
            };
            if out.is_null() || cap < bytes.len() {
                set_last_error("trash result buffer too small");
                return -1;
            }
            if !bytes.is_empty() {
                ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len());
            }
            len
        })
    })
}
