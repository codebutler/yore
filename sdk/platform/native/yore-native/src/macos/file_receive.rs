//! macOS AppKit inbound file drop destination (file URLs and NSFilePromiseReceiver).
//!
//! Replaces `sdk/platform/native/skia/file-receive.{h,mm}`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char, c_void};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::LazyLock;

use block2::RcBlock;
use objc2::exception;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use serde::Serialize;

use super::{
    NSPasteboardTypeFileURL, NSPasteboardURLReadingFileURLsOnlyKey, NSPoint, NSRect,
    NSTemporaryDirectory, NSURLIsAliasFileKey, SendRetained, dispatch_main, ffi_guard,
    nserror_description, nsstring, nsstring_to_string, nsurl_file_path,
};

const NS_VIEW_WIDTH_SIZABLE: usize = 2;
const NS_VIEW_HEIGHT_SIZABLE: usize = 16;
const NS_WINDOW_ABOVE: isize = 1;
const NS_DRAG_OPERATION_NONE: usize = 0;
const NS_DRAG_OPERATION_COPY: usize = 1;
const NS_DRAG_OPERATION_GENERIC: usize = 4;
const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_UI: usize = 1 << 8;
const NS_URL_BOOKMARK_RESOLUTION_WITHOUT_MOUNTING: usize = 1 << 9;

pub type DropEmitCallback =
    Option<extern "C" fn(i32, f64, f64, u64, *const u8, usize, *mut c_void)>;

fn trace_receive() -> bool {
    std::env::var_os("YORE_NATIVE_FILE_DRAG_TRACE").is_some()
}

pub fn valid_copied_name(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }
    !name
        .chars()
        .any(|c| c == '/' || c == ':' || c == '\\' || c == '\0')
}

unsafe fn resolved_url(url: &AnyObject) -> Result<Retained<AnyObject>, String> {
    let mut alias_val: *mut AnyObject = ptr::null_mut();
    let _: Bool = unsafe {
        msg_send![
            url,
            getResourceValue: &mut alias_val,
            forKey: NSURLIsAliasFileKey,
            error: ptr::null_mut::<*mut AnyObject>()
        ]
    };
    let is_alias = if alias_val.is_null() {
        false
    } else {
        let b: Bool = unsafe { msg_send![alias_val, boolValue] };
        b.as_bool()
    };
    if !is_alias {
        return Ok(
            unsafe { Retained::retain(url as *const AnyObject as *mut AnyObject) }
                .expect("valid NSURL"),
        );
    }

    let mut error: *mut AnyObject = ptr::null_mut();
    let bookmark: *mut AnyObject =
        unsafe { msg_send![class!(NSURL), bookmarkDataWithContentsOfURL: url, error: &mut error] };
    if bookmark.is_null() {
        return Err(unsafe { nserror_description(error) }
            .unwrap_or_else(|| "the dropped alias could not be resolved".to_string()));
    }
    let options =
        NS_URL_BOOKMARK_RESOLUTION_WITHOUT_MOUNTING | NS_URL_BOOKMARK_RESOLUTION_WITHOUT_UI;
    let target: *mut AnyObject = unsafe {
        msg_send![
            class!(NSURL),
            URLByResolvingBookmarkData: bookmark,
            options: options,
            relativeToURL: ptr::null_mut::<AnyObject>(),
            bookmarkDataIsStale: ptr::null_mut::<Bool>(),
            error: &mut error
        ]
    };
    if target.is_null() {
        return Err(unsafe { nserror_description(error) }
            .unwrap_or_else(|| "the dropped alias could not be resolved".to_string()));
    }
    Ok(unsafe { Retained::retain(target) }.expect("valid resolved NSURL"))
}

struct PromiseBatch {
    token: u64,
    root: String,
    remaining: usize,
    paths: Vec<Vec<String>>,
    errors: Vec<String>,
}

struct FileReceiveState {
    view: Retained<AnyObject>,
    queue: Retained<AnyObject>,
    emit: DropEmitCallback,
    ctx: *mut c_void,
    roots: Vec<String>,
    batches: HashMap<u64, PromiseBatch>,
    next_token: u64,
    retired: bool,
    x: f64,
    y: f64,
}

impl FileReceiveState {
    fn emit_event(&self, kind: i32, token: u64, text: Option<&str>) {
        if self.retired {
            return;
        }
        let Some(cb) = self.emit else {
            return;
        };
        let (ptr, len) = match text {
            Some(s) => (s.as_ptr(), s.len()),
            None => (ptr::null(), 0),
        };
        cb(kind, self.x, self.y, token, ptr, len, self.ctx);
    }

    fn make_root(&mut self) -> Option<String> {
        let tmp_dir = unsafe {
            let ns = NSTemporaryDirectory();
            nsstring_to_string(ns)?
        };
        let pattern = Path::new(&tmp_dir).join("yore-promise-XXXXXX");
        let mut buf: Vec<u8> = pattern.as_os_str().as_bytes().to_vec();
        buf.push(0);
        if buf.len() >= libc::PATH_MAX as usize {
            return None;
        }
        let res = unsafe { libc::mkdtemp(buf.as_mut_ptr().cast::<c_char>()) };
        if res.is_null() {
            return None;
        }
        let mut real = vec![0u8; libc::PATH_MAX as usize];
        let resolved = unsafe {
            libc::realpath(
                buf.as_ptr().cast::<c_char>(),
                real.as_mut_ptr().cast::<c_char>(),
            )
        };
        let chosen = if !resolved.is_null() {
            unsafe { CStr::from_ptr(resolved) }
        } else {
            unsafe { CStr::from_ptr(buf.as_ptr().cast::<c_char>()) }
        };
        let root = chosen.to_string_lossy().into_owned();
        self.roots.push(root.clone());
        Some(root)
    }

    fn landed(&mut self, token: u64, index: usize, path: Option<String>, error: Option<String>) {
        if self.retired {
            if let Some(batch) = self.batches.get(&token) {
                let _ = fs::remove_dir_all(&batch.root);
            }
            return;
        }
        let Some(batch) = self.batches.get_mut(&token) else {
            return;
        };
        if batch.remaining == 0 {
            return;
        }
        if let Some(p) = path {
            if trace_receive() {
                eprintln!("[native-file-drag] receive landed {p}");
            }
            if let Some(slot) = batch.paths.get_mut(index) {
                slot.push(p);
            }
        } else {
            let err_msg = error.unwrap_or_else(|| "the promised file did not arrive".to_string());
            if trace_receive() {
                eprintln!("[native-file-drag] receive landed {err_msg}");
            }
            batch.errors.push(err_msg);
        }
        self.finish_batch(token);
    }

    fn finish_batch(&mut self, token: u64) {
        let finished = {
            let Some(batch) = self.batches.get_mut(&token) else {
                return;
            };
            batch.remaining = batch.remaining.saturating_sub(1);
            batch.remaining == 0
        };
        if !finished {
            return;
        }
        let Some(batch) = self.batches.remove(&token) else {
            return;
        };

        #[derive(Serialize)]
        struct DropResult<'a> {
            root: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            paths: Option<Vec<String>>,
            #[serde(skip_serializing_if = "Option::is_none")]
            error: Option<String>,
        }

        let payload = if !batch.errors.is_empty() {
            DropResult {
                root: &batch.root,
                paths: None,
                error: Some(batch.errors.join("; ")),
            }
        } else {
            let mut paths = Vec::new();
            for group in batch.paths {
                paths.extend(group);
            }
            DropResult {
                root: &batch.root,
                paths: Some(paths),
                error: None,
            }
        };
        let json = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
        self.emit_event(27, batch.token, Some(&json));
    }

    unsafe fn detach_inner(&mut self) {
        if self.retired {
            return;
        }
        self.retired = true;
        self.emit = None;
        self.batches.clear();
        let _: () = unsafe { msg_send![&*self.view, unregisterDraggedTypes] };
        let _: () = unsafe { msg_send![&*self.view, removeFromSuperview] };
        for root in self.roots.drain(..) {
            let _ = fs::remove_dir_all(&root);
        }
    }
}

thread_local! {
    static NEXT_RECEIVE_HANDLE: RefCell<u32> = const { RefCell::new(1) };
    static RECEIVERS: RefCell<HashMap<u32, FileReceiveState>> = RefCell::new(HashMap::new());
}

fn operation_for(sender: *mut AnyObject) -> usize {
    if sender.is_null() {
        return NS_DRAG_OPERATION_NONE;
    }
    let mask: usize = unsafe { msg_send![sender, draggingSourceOperationMask] };
    if (mask & NS_DRAG_OPERATION_GENERIC) == NS_DRAG_OPERATION_GENERIC {
        NS_DRAG_OPERATION_GENERIC
    } else if (mask & NS_DRAG_OPERATION_COPY) == NS_DRAG_OPERATION_COPY {
        NS_DRAG_OPERATION_COPY
    } else {
        NS_DRAG_OPERATION_NONE
    }
}

unsafe fn locate_sender(view: &AnyObject, sender: *mut AnyObject) -> (f64, f64) {
    let point: NSPoint = unsafe { msg_send![sender, draggingLocation] };
    let superview: *mut AnyObject = unsafe { msg_send![view, superview] };
    let height = if superview.is_null() {
        0.0
    } else {
        let bounds: NSRect = unsafe { msg_send![superview, bounds] };
        bounds.size.height
    };
    (point.x, height - point.y)
}

unsafe fn items_for_sender(sender: *mut AnyObject) -> Vec<Retained<AnyObject>> {
    let pasteboard: *mut AnyObject = unsafe { msg_send![sender, draggingPasteboard] };
    if pasteboard.is_null() {
        return Vec::new();
    }
    let classes_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
    let classes = unsafe { Retained::retain(classes_raw).expect("NSMutableArray") };
    let _: () = unsafe {
        msg_send![&*classes, addObject: class!(NSFilePromiseReceiver) as *const AnyClass as *mut AnyObject]
    };
    let _: () = unsafe {
        msg_send![&*classes, addObject: class!(NSURL) as *const AnyClass as *mut AnyObject]
    };
    let yes_num: *mut AnyObject = unsafe { msg_send![class!(NSNumber), numberWithBool: Bool::YES] };
    let options: *mut AnyObject = unsafe {
        msg_send![
            class!(NSDictionary),
            dictionaryWithObject: yes_num,
            forKey: NSPasteboardURLReadingFileURLsOnlyKey
        ]
    };
    let objects: *mut AnyObject =
        unsafe { msg_send![pasteboard, readObjectsForClasses: &*classes, options: options] };
    if objects.is_null() {
        return Vec::new();
    }
    let count: usize = unsafe { msg_send![objects, count] };
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let obj: *mut AnyObject = unsafe { msg_send![objects, objectAtIndex: i] };
        if let Some(r) = unsafe { Retained::retain(obj) } {
            out.push(r);
        }
    }
    out
}

/// Core batch materialization entrypoint (used by `performDragOperation:` and by tests).
///
/// # Safety
/// Must be called on the main thread; each element in `items` must be either an `NSURL`
/// or an Objective-C object responding to `fileTypes` and
/// `receivePromisedFilesAtDestination:options:operationQueue:reader:`.
pub unsafe fn receive_items(handle: u32, items: &[Retained<AnyObject>], x: f64, y: f64) -> bool {
    if items.is_empty() {
        return false;
    }

    // Prepare root, batch, per-item destinations, and total remaining count.
    let setup = RECEIVERS.with(|map| {
        let mut borrow = map.borrow_mut();
        let state = borrow.get_mut(&handle)?;
        if state.retired {
            return None;
        }
        let root = state.make_root()?;
        state.x = x;
        state.y = y;
        state.next_token += 1;
        let token = state.next_token;

        let mut destinations = Vec::with_capacity(items.len());
        let mut expected_counts = Vec::with_capacity(items.len());
        let mut total_remaining: usize = 1; // +1 guard while queuing

        for (index, item) in items.iter().enumerate() {
            let dest_path = PathBuf::from(&root).join(index.to_string());
            let dest_str = match CString::new(dest_path.as_os_str().as_bytes()) {
                Ok(c) if unsafe { libc::mkdir(c.as_ptr(), 0o700) } == 0 => {
                    Some(dest_path.to_string_lossy().into_owned())
                }
                _ => None,
            };
            destinations.push(dest_str);

            let is_url: Bool = unsafe { msg_send![&**item, isKindOfClass: class!(NSURL)] };
            let count = if is_url.as_bool() {
                1usize
            } else {
                let types: *mut AnyObject = unsafe { msg_send![&**item, fileTypes] };
                let c: usize = if types.is_null() {
                    0
                } else {
                    unsafe { msg_send![types, count] }
                };
                c.max(1)
            };
            expected_counts.push((is_url.as_bool(), count));
            total_remaining += count;
        }

        state.batches.insert(
            token,
            PromiseBatch {
                token,
                root: root.clone(),
                remaining: total_remaining,
                paths: vec![Vec::new(); items.len()],
                errors: Vec::new(),
            },
        );
        state.emit_event(26, token, None);
        Some((
            token,
            root,
            destinations,
            expected_counts,
            state.queue.clone(),
        ))
    });

    let Some((token, root, destinations, expected_counts, queue)) = setup else {
        return false;
    };

    for (index, item) in items.iter().enumerate() {
        let (is_url, expected) = expected_counts[index];
        let dest_opt = &destinations[index];

        if is_url {
            let Some(destination) = dest_opt.clone() else {
                RECEIVERS.with(|map| {
                    if let Some(state) = map.borrow_mut().get_mut(&handle) {
                        state.landed(
                            token,
                            index,
                            None,
                            Some("could not create the file destination".to_string()),
                        );
                    }
                });
                continue;
            };
            let url_send = SendRetained(item.clone());
            let root_for_cleanup = root.clone();
            let op_block = RcBlock::new(move || {
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    autoreleasepool(|_| unsafe {
                        let url = &url_send.0;
                        let mut copied_path: Option<String> = None;
                        let mut failure: Option<String> = None;

                        let source_scope: Bool =
                            msg_send![&**url, startAccessingSecurityScopedResource];
                        let mut target_scope = false;
                        let mut resolved_opt: Option<Retained<AnyObject>> = None;

                        let caught =
                            exception::catch(AssertUnwindSafe(|| match resolved_url(url) {
                                Err(msg) => {
                                    failure = Some(msg);
                                }
                                Ok(source) => {
                                    if !ptr::eq(&*source, &**url) {
                                        let ts: Bool = msg_send![
                                            &*source,
                                            startAccessingSecurityScopedResource
                                        ];
                                        target_scope = ts.as_bool();
                                    }
                                    let is_file: Bool = msg_send![&*source, isFileURL];
                                    if !is_file.as_bool() {
                                        failure = Some("the dropped URL is not a file".to_string());
                                    } else {
                                        let last_ns: *mut AnyObject =
                                            msg_send![&*source, lastPathComponent];
                                        let name = nsstring_to_string(last_ns).unwrap_or_default();
                                        if !valid_copied_name(&name) {
                                            failure = Some(
                                                "the dropped file has an invalid name".to_string(),
                                            );
                                        } else {
                                            let dest_url = nsurl_file_path(&destination, true);
                                            let name_ns = nsstring(&name);
                                            let target_raw: *mut AnyObject = msg_send![
                                                &*dest_url,
                                                URLByAppendingPathComponent: &*name_ns
                                            ];
                                            let fm: *mut AnyObject =
                                                msg_send![class!(NSFileManager), defaultManager];
                                            let mut err: *mut AnyObject = ptr::null_mut();
                                            let ok: Bool = msg_send![
                                                fm,
                                                copyItemAtURL: &*source,
                                                toURL: target_raw,
                                                error: &mut err
                                            ];
                                            if ok.as_bool() {
                                                let p_ns: *mut AnyObject =
                                                    msg_send![target_raw, path];
                                                copied_path = nsstring_to_string(p_ns);
                                            } else {
                                                failure = nserror_description(err);
                                            }
                                        }
                                    }
                                    resolved_opt = Some(source);
                                }
                            }));
                        if let Err(exc_opt) = caught {
                            let exc_ptr = exc_opt
                                .as_deref()
                                .map_or(ptr::null_mut(), |e| e as *const _ as *mut AnyObject);
                            failure = Some(super::nsexception_message(exc_ptr));
                        }
                        if target_scope && let Some(src) = &resolved_opt {
                            let _: () = msg_send![&**src, stopAccessingSecurityScopedResource];
                        }
                        if source_scope.as_bool() {
                            let _: () = msg_send![&**url, stopAccessingSecurityScopedResource];
                        }

                        let root_fallback = root_for_cleanup.clone();
                        dispatch_main(move || {
                            let handled = RECEIVERS.with(|map| {
                                if let Some(state) = map.borrow_mut().get_mut(&handle) {
                                    state.landed(token, index, copied_path, failure);
                                    true
                                } else {
                                    false
                                }
                            });
                            if !handled {
                                let _ = fs::remove_dir_all(&root_fallback);
                            }
                        });
                    });
                }));
            });
            let _: () = unsafe { msg_send![&*queue, addOperationWithBlock: &*op_block] };
            continue;
        }

        // Promise receiver item
        let Some(destination) = dest_opt.clone() else {
            RECEIVERS.with(|map| {
                if let Some(state) = map.borrow_mut().get_mut(&handle) {
                    for _ in 0..expected {
                        state.landed(
                            token,
                            index,
                            None,
                            Some("could not create the promise destination".to_string()),
                        );
                    }
                }
            });
            continue;
        };

        let dest_for_reader = destination.clone();
        let reader_block = RcBlock::new(move |url: *mut AnyObject, error: *mut AnyObject| {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                autoreleasepool(|_| unsafe {
                    let mut path: Option<String> = None;
                    let mut failure = nserror_description(error);
                    if failure.is_none() {
                        let is_file = if url.is_null() {
                            false
                        } else {
                            let b: Bool = msg_send![url, isFileURL];
                            b.as_bool()
                        };
                        let parent_ok = if is_file {
                            let parent_url: *mut AnyObject =
                                msg_send![url, URLByDeletingLastPathComponent];
                            let fs_rep: *const c_char = if parent_url.is_null() {
                                ptr::null()
                            } else {
                                msg_send![parent_url, fileSystemRepresentation]
                            };
                            if !fs_rep.is_null() {
                                let mut real = vec![0u8; libc::PATH_MAX as usize];
                                let resolved =
                                    libc::realpath(fs_rep, real.as_mut_ptr().cast::<c_char>());
                                if !resolved.is_null() {
                                    let resolved_str = CStr::from_ptr(resolved).to_string_lossy();
                                    resolved_str.as_ref() == dest_for_reader.as_str()
                                } else {
                                    false
                                }
                            } else {
                                false
                            }
                        } else {
                            false
                        };
                        if parent_ok {
                            let last_ns: *mut AnyObject = msg_send![url, lastPathComponent];
                            if let Some(last) = nsstring_to_string(last_ns) {
                                path = Some(
                                    Path::new(&dest_for_reader)
                                        .join(last)
                                        .to_string_lossy()
                                        .into_owned(),
                                );
                            } else {
                                failure = Some(
                                    "the promised file landed outside its destination".to_string(),
                                );
                            }
                        } else {
                            failure = Some(
                                "the promised file landed outside its destination".to_string(),
                            );
                        }
                    }
                    dispatch_main(move || {
                        RECEIVERS.with(|map| {
                            if let Some(state) = map.borrow_mut().get_mut(&handle) {
                                state.landed(token, index, path, failure);
                            }
                        });
                    });
                });
            }));
        });

        let dest_url = unsafe { nsurl_file_path(&destination, true) };
        let empty_dict: *mut AnyObject = unsafe { msg_send![class!(NSDictionary), dictionary] };
        let caught = exception::catch(AssertUnwindSafe(|| unsafe {
            let _: () = msg_send![
                &**item,
                receivePromisedFilesAtDestination: &*dest_url,
                options: empty_dict,
                operationQueue: &*queue,
                reader: &*reader_block
            ];
        }));
        if let Err(exc_opt) = caught {
            let msg = unsafe {
                let exc_ptr = exc_opt
                    .as_deref()
                    .map_or(ptr::null_mut(), |e| e as *const _ as *mut AnyObject);
                super::nsexception_message(exc_ptr)
            };
            RECEIVERS.with(|map| {
                if let Some(state) = map.borrow_mut().get_mut(&handle) {
                    for _ in 0..expected {
                        state.landed(token, index, None, Some(msg.clone()));
                    }
                }
            });
        }
    }

    RECEIVERS.with(|map| {
        if let Some(state) = map.borrow_mut().get_mut(&handle) {
            state.finish_batch(token);
        }
    });
    true
}

static DESTINATION_VIEW_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreFilePromiseDestination", class!(NSView))
        .expect("YoreFilePromiseDestination class registration");
    if let Some(proto) = AnyProtocol::get(c"NSDraggingDestination") {
        builder.add_protocol(proto);
    }
    builder.add_ivar::<u32>(c"_yore_handle");
    unsafe {
        builder.add_method(
            sel!(hitTest:),
            dest_hit_test as extern "C" fn(*const AnyObject, Sel, NSPoint) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(isOpaque),
            dest_is_opaque as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(isAccessibilityElement),
            dest_is_ax_element as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(wantsPeriodicDraggingUpdates),
            dest_wants_periodic as extern "C" fn(*const AnyObject, Sel) -> Bool,
        );
        builder.add_method(
            sel!(draggingEntered:),
            dest_dragging_entered as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> usize,
        );
        builder.add_method(
            sel!(draggingUpdated:),
            dest_dragging_updated as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> usize,
        );
        builder.add_method(
            sel!(draggingExited:),
            dest_dragging_exited as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
        );
        builder.add_method(
            sel!(performDragOperation:),
            dest_perform_drag as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
        );
    }
    builder.register()
});

unsafe fn view_handle(this: *const AnyObject) -> Option<u32> {
    if this.is_null() {
        return None;
    }
    let ivar = (*DESTINATION_VIEW_CLASS).instance_variable(c"_yore_handle")?;
    Some(unsafe { *ivar.load::<u32>(&*this) })
}

extern "C" fn dest_hit_test(_this: *const AnyObject, _cmd: Sel, _point: NSPoint) -> *mut AnyObject {
    ptr::null_mut()
}

extern "C" fn dest_is_opaque(_this: *const AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

extern "C" fn dest_is_ax_element(_this: *const AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

extern "C" fn dest_wants_periodic(_this: *const AnyObject, _cmd: Sel) -> Bool {
    Bool::NO
}

extern "C" fn dest_dragging_entered(
    this: *const AnyObject,
    _cmd: Sel,
    sender: *mut AnyObject,
) -> usize {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(handle) = view_handle(this) else {
            return NS_DRAG_OPERATION_NONE;
        };
        if trace_receive() && !sender.is_null() {
            let pb: *mut AnyObject = msg_send![sender, draggingPasteboard];
            let types: *mut AnyObject = msg_send![pb, types];
            let desc: *mut AnyObject = msg_send![types, description];
            let s = nsstring_to_string(desc).unwrap_or_default();
            eprintln!("[native-file-drag] receive entered types={s}");
        }
        let op = operation_for(sender);
        if op == NS_DRAG_OPERATION_NONE {
            return op;
        }
        let (x, y) = locate_sender(&*this, sender);
        RECEIVERS.with(|map| {
            if let Some(state) = map.borrow_mut().get_mut(&handle) {
                state.x = x;
                state.y = y;
                state.emit_event(13, 0, None);
                state.emit_event(14, 0, None);
            }
        });
        op
    }))
    .unwrap_or(NS_DRAG_OPERATION_NONE)
}

extern "C" fn dest_dragging_updated(
    this: *const AnyObject,
    _cmd: Sel,
    sender: *mut AnyObject,
) -> usize {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(handle) = view_handle(this) else {
            return NS_DRAG_OPERATION_NONE;
        };
        let op = operation_for(sender);
        if op == NS_DRAG_OPERATION_NONE {
            return op;
        }
        let (x, y) = locate_sender(&*this, sender);
        RECEIVERS.with(|map| {
            if let Some(state) = map.borrow_mut().get_mut(&handle) {
                state.x = x;
                state.y = y;
                state.emit_event(14, 0, None);
            }
        });
        op
    }))
    .unwrap_or(NS_DRAG_OPERATION_NONE)
}

extern "C" fn dest_dragging_exited(this: *const AnyObject, _cmd: Sel, _sender: *mut AnyObject) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(handle) = view_handle(this) else {
            return;
        };
        RECEIVERS.with(|map| {
            if let Some(state) = map.borrow().get(&handle) {
                state.emit_event(16, 0, None);
            }
        });
    }));
}

extern "C" fn dest_perform_drag(this: *const AnyObject, _cmd: Sel, sender: *mut AnyObject) -> Bool {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(handle) = view_handle(this) else {
            return Bool::NO;
        };
        let (x, y) = locate_sender(&*this, sender);
        let items = items_for_sender(sender);
        if receive_items(handle, &items, x, y) {
            return Bool::YES;
        }
        RECEIVERS.with(|map| {
            if let Some(state) = map.borrow_mut().get_mut(&handle) {
                state.x = x;
                state.y = y;
                state.emit_event(16, 0, None);
            }
        });
        Bool::NO
    }))
    .unwrap_or(Bool::NO)
}

/// Test-only helper returning the underlying `YoreFilePromiseDestination` `NSView*`.
#[doc(hidden)]
pub fn test_view_ptr(handle: u32) -> *mut AnyObject {
    RECEIVERS.with(|map| {
        map.borrow().get(&handle).map_or(ptr::null_mut(), |s| {
            (&*s.view) as *const AnyObject as *mut AnyObject
        })
    })
}

/// Test-only helper returning how many drop batches are currently materializing.
#[doc(hidden)]
pub fn test_materializing_count(handle: u32) -> usize {
    RECEIVERS.with(|map| map.borrow().get(&handle).map_or(0, |s| s.batches.len()))
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_receive_create(
    ns_content_view: *mut c_void,
    emit: DropEmitCallback,
    ctx: *mut c_void,
) -> u32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let handle = NEXT_RECEIVE_HANDLE.with(|next| {
                let mut g = next.borrow_mut();
                let h = *g;
                *g = g.wrapping_add(1).max(1);
                h
            });
            let frame = if ns_content_view.is_null() {
                NSRect::ZERO
            } else {
                msg_send![ns_content_view.cast::<AnyObject>(), bounds]
            };
            let alloc: *mut AnyObject = msg_send![*DESTINATION_VIEW_CLASS, alloc];
            let view_raw: *mut AnyObject = msg_send![alloc, initWithFrame: frame];
            let view = Retained::from_raw(view_raw).expect("YoreFilePromiseDestination");
            if let Some(ivar) = (*DESTINATION_VIEW_CLASS).instance_variable(c"_yore_handle") {
                *ivar.load_ptr::<u32>(&view) = handle;
            }
            let _: () = msg_send![
                &*view,
                setAutoresizingMask: (NS_VIEW_WIDTH_SIZABLE | NS_VIEW_HEIGHT_SIZABLE)
            ];
            if !ns_content_view.is_null() {
                let content = ns_content_view.cast::<AnyObject>();
                let _: () = msg_send![
                    content,
                    addSubview: &*view,
                    positioned: NS_WINDOW_ABOVE,
                    relativeTo: ptr::null_mut::<AnyObject>()
                ];
                let readable: *mut AnyObject =
                    msg_send![class!(NSFilePromiseReceiver), readableDraggedTypes];
                let set: *mut AnyObject =
                    msg_send![class!(NSMutableOrderedSet), orderedSetWithArray: readable];
                let _: () = msg_send![set, addObject: NSPasteboardTypeFileURL];
                let types_arr: *mut AnyObject = msg_send![set, array];
                let _: () = msg_send![&*view, registerForDraggedTypes: types_arr];
            }

            let q_raw: *mut AnyObject = msg_send![class!(NSOperationQueue), new];
            let queue = Retained::from_raw(q_raw).expect("NSOperationQueue");
            let _: () = msg_send![&*queue, setMaxConcurrentOperationCount: 1isize];

            RECEIVERS.with(|map| {
                map.borrow_mut().insert(
                    handle,
                    FileReceiveState {
                        view,
                        queue,
                        emit,
                        ctx,
                        roots: Vec::new(),
                        batches: HashMap::new(),
                        next_token: 0,
                        retired: false,
                        x: 0.0,
                        y: 0.0,
                    },
                );
            });
            handle
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_receive_detach(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| unsafe {
            let removed = RECEIVERS.with(|map| map.borrow_mut().remove(&handle));
            if let Some(mut state) = removed {
                state.detach_inner();
            }
        });
    });
}
