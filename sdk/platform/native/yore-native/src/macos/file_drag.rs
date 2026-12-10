//! macOS AppKit outbound file drag-and-drop (NSFilePromiseProvider / NSDraggingSource).
//!
//! Replaces `sdk/platform/native/skia/file-drag.{h,mm}`.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{CString, c_char, c_void};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use block2::{DynBlock, RcBlock};
use objc2::rc::{Retained, Weak, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use serde_json::Value;

use super::{
    NSPoint, NSRect, NSSize, clear_last_error, ffi_guard, nserror_domain_message, nsstring,
    nsstring_to_string, set_last_error, utf8_from_raw,
};

const NS_EVENT_MASK_LEFT_MOUSE_DOWN: u64 = 1 << 1;
const NS_EVENT_MASK_LEFT_MOUSE_DRAGGED: u64 = 1 << 6;
const NS_DRAG_OPERATION_NONE: usize = 0;
const NS_DRAG_OPERATION_COPY: usize = 1;
const NS_DRAGGING_CONTEXT_OUTSIDE_APPLICATION: isize = 0;
const RENAME_EXCL: libc::c_uint = 4;

unsafe extern "C" {
    fn renamex_np(from: *const c_char, to: *const c_char, flags: libc::c_uint) -> libc::c_int;
}

fn trace_drag() -> bool {
    std::env::var_os("YORE_NATIVE_FILE_DRAG_TRACE").is_some()
}

/// One validated, immutable node in an outbound file/folder drag snapshot.
#[derive(Clone, Debug)]
pub enum DragEntry {
    File {
        name: String,
        data: Vec<u8>,
    },
    Directory {
        name: String,
        children: Vec<DragEntry>,
    },
}

impl DragEntry {
    pub fn name(&self) -> &str {
        match self {
            Self::File { name, .. } | Self::Directory { name, .. } => name,
        }
    }

    pub fn is_directory(&self) -> bool {
        matches!(self, Self::Directory { .. })
    }

    pub fn byte_len(&self) -> usize {
        match self {
            Self::File { data, .. } => data.len(),
            Self::Directory { .. } => 0,
        }
    }
}

/// Validates a single path component name for export.
pub fn valid_name(name: &str) -> bool {
    if name.is_empty() || name == "." || name == ".." {
        return false;
    }
    !name
        .chars()
        .any(|c| c == '/' || c == ':' || c == '\\' || c == '\0')
}

/// Validates a slice of entries recursively (depth < 256, valid names, no duplicate siblings).
pub fn validate_entries(entries: &[DragEntry], depth: u32) -> bool {
    if depth >= 256 {
        return false;
    }
    let mut seen = HashSet::with_capacity(entries.len());
    for entry in entries {
        let name = entry.name();
        if !valid_name(name) || !seen.insert(name) {
            return false;
        }
        if let DragEntry::Directory { children, .. } = entry
            && !validate_entries(children, depth + 1)
        {
            return false;
        }
    }
    true
}

/// Decodes `ys_host_files_export` JSON metadata and slices `bytes` into an immutable snapshot.
pub fn decode_metadata_entries(
    metadata_json: &[u8],
    bytes: &[u8],
) -> Result<Vec<DragEntry>, String> {
    let parsed: Value =
        serde_json::from_slice(metadata_json).map_err(|_| "invalid export metadata".to_string())?;
    let Some(items) = parsed.as_array() else {
        return Err("invalid export metadata".to_string());
    };
    let mut offset: usize = 0;

    fn decode_level(
        items: &[Value],
        bytes: &[u8],
        offset: &mut usize,
        depth: u32,
    ) -> Result<Vec<DragEntry>, String> {
        if depth >= 256 {
            return Err("export tree is too deep".to_string());
        }
        let mut result = Vec::with_capacity(items.len());
        for entry_val in items {
            let Some(entry) = entry_val.as_object() else {
                return Err("invalid export entry".to_string());
            };
            let Some(name) = entry.get("name").and_then(Value::as_str) else {
                return Err("invalid export name".to_string());
            };
            if let Some(children_val) = entry.get("children") {
                let Some(children_arr) = children_val.as_array() else {
                    return Err("invalid export directory".to_string());
                };
                if entry.contains_key("size") {
                    return Err("invalid export directory".to_string());
                }
                let children = decode_level(children_arr, bytes, offset, depth + 1)?;
                result.push(DragEntry::Directory {
                    name: name.to_string(),
                    children,
                });
            } else {
                let Some(size_val) = entry.get("size").and_then(Value::as_f64) else {
                    return Err("invalid export size".to_string());
                };
                if !size_val.is_finite()
                    || size_val < 0.0
                    || size_val.fract() != 0.0
                    || size_val > (bytes.len() - *offset) as f64
                {
                    return Err("invalid export span".to_string());
                }
                let len = size_val as usize;
                let end = *offset + len;
                let data = bytes[*offset..end].to_vec();
                *offset = end;
                result.push(DragEntry::File {
                    name: name.to_string(),
                    data,
                });
            }
        }
        Ok(result)
    }

    let entries = decode_level(items, bytes, &mut offset, 0)?;
    if offset != bytes.len() {
        return Err("unclaimed export bytes".to_string());
    }
    Ok(entries)
}

fn cstring_path(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| "invalid path containing NUL".to_string())
}

fn posix_err(errno: i32) -> Result<(), (bool, i32, String)> {
    let io_err = std::io::Error::from_raw_os_error(errno);
    Err((true, errno, io_err.to_string()))
}

fn write_entry_tree(entry: &DragEntry, dest: &Path) -> Result<(), (bool, i32, String)> {
    match entry {
        DragEntry::File { data, .. } => {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(dest)
                .map_err(|e| (true, e.raw_os_error().unwrap_or(libc::EIO), e.to_string()))?;
            file.write_all(data)
                .map_err(|e| (true, e.raw_os_error().unwrap_or(libc::EIO), e.to_string()))?;
            Ok(())
        }
        DragEntry::Directory { children, .. } => {
            let c_dest = cstring_path(dest).map_err(|m| (false, 1, m))?;
            let rc = unsafe { libc::mkdir(c_dest.as_ptr(), 0o700) };
            if rc != 0 {
                let err = std::io::Error::last_os_error();
                return posix_err(err.raw_os_error().unwrap_or(libc::EIO));
            }
            for child in children {
                write_entry_tree(child, &dest.join(child.name()))?;
            }
            Ok(())
        }
    }
}

fn write_directory_staged(entry: &DragEntry, dest: &Path) -> Result<(), (bool, i32, String)> {
    let parent = dest
        .parent()
        .ok_or_else(|| (false, 1, "destination has no parent directory".to_string()))?;
    let uuid_str = unsafe {
        let uuid: *mut AnyObject = msg_send![class!(NSUUID), UUID];
        let s: *mut AnyObject = msg_send![uuid, UUIDString];
        nsstring_to_string(s).unwrap_or_else(|| format!("{}", std::process::id()))
    };
    let stage = parent.join(format!(".yore-export-{uuid_str}"));
    let c_stage = cstring_path(&stage).map_err(|m| (false, 1, m))?;
    if unsafe { libc::mkdir(c_stage.as_ptr(), 0o700) } != 0 {
        let err = std::io::Error::last_os_error();
        return posix_err(err.raw_os_error().unwrap_or(libc::EIO));
    }

    let write_res: Result<(), (bool, i32, String)> = (|| {
        if let DragEntry::Directory { children, .. } = entry {
            for child in children {
                write_entry_tree(child, &stage.join(child.name()))?;
            }
        }
        let c_dest = cstring_path(dest).map_err(|m| (false, 1, m))?;
        if unsafe { renamex_np(c_stage.as_ptr(), c_dest.as_ptr(), RENAME_EXCL) } == 0 {
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        posix_err(err.raw_os_error().unwrap_or(libc::EIO))
    })();

    if let Err((is_posix, code, desc)) = write_res {
        if let Err(cleanup_err) = fs::remove_dir_all(&stage) {
            return Err((
                false,
                1,
                format!("{desc}; staging cleanup failed: {cleanup_err}"),
            ));
        }
        return Err((is_posix, code, desc));
    }
    Ok(())
}

/// Shared state for a single immutable file/folder promise.
pub struct PromiseState {
    entry: DragEntry,
    queue: super::SendRetained,
    guard: Mutex<PromiseFlags>,
    write_ended: AtomicBool,
}

struct PromiseFlags {
    write_started: bool,
    retired: bool,
    failure: Option<String>,
}

impl PromiseState {
    pub fn new(entry: DragEntry) -> Option<Arc<Self>> {
        if !validate_entries(std::slice::from_ref(&entry), 0) {
            return None;
        }
        let queue = unsafe {
            let raw: *mut AnyObject = msg_send![class!(NSOperationQueue), new];
            let q = Retained::from_raw(raw).expect("non-null NSOperationQueue");
            let _: () = msg_send![&*q, setMaxConcurrentOperationCount: 1isize];
            super::SendRetained(q)
        };
        Some(Arc::new(Self {
            entry,
            queue,
            guard: Mutex::new(PromiseFlags {
                write_started: false,
                retired: false,
                failure: None,
            }),
            write_ended: AtomicBool::new(false),
        }))
    }

    pub fn name(&self) -> &str {
        self.entry.name()
    }

    pub fn is_directory(&self) -> bool {
        self.entry.is_directory()
    }

    pub fn retire(&self) {
        let mut g = self.guard.lock().unwrap_or_else(|e| e.into_inner());
        g.retired = true;
    }

    pub fn writing(&self) -> bool {
        let g = self.guard.lock().unwrap_or_else(|e| e.into_inner());
        g.write_started && !self.write_ended.load(Ordering::Acquire)
    }

    pub fn write_ended(&self) -> bool {
        self.write_ended.load(Ordering::Acquire)
    }

    pub fn failure(&self) -> Option<String> {
        self.guard
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .failure
            .clone()
    }

    pub fn write_to_path(&self, dest: &Path) -> Result<(), (bool, i32, String)> {
        let admitted = {
            let mut g = self.guard.lock().unwrap_or_else(|e| e.into_inner());
            if !g.retired && !g.write_started {
                g.write_started = true;
                true
            } else {
                false
            }
        };
        if !admitted {
            return Err((
                false,
                2,
                "File promise is retired or already consumed".to_string(),
            ));
        }
        if trace_drag() {
            eprintln!(
                "[native-file-drag] write {} bytes={}",
                dest.display(),
                self.entry.byte_len()
            );
        }
        let res = if self.entry.is_directory() {
            write_directory_staged(&self.entry, dest)
        } else {
            write_entry_tree(&self.entry, dest)
        };
        if let Err((_, _, ref msg)) = res {
            let mut g = self.guard.lock().unwrap_or_else(|e| e.into_inner());
            g.failure = Some(msg.clone());
        }
        res
    }

    fn finish_write(&self) {
        self.write_ended.store(true, Ordering::Release);
    }
}

static FILE_PROMISE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreFilePromiseDelegate", class!(NSObject))
        .expect("YoreFilePromiseDelegate class registration");
    if let Some(proto) = AnyProtocol::get(c"NSFilePromiseProviderDelegate") {
        builder.add_protocol(proto);
    }
    builder.add_ivar::<*mut c_void>(c"_yore_promise");
    unsafe {
        builder.add_method(
            sel!(filePromiseProvider:fileNameForType:),
            promise_file_name
                as extern "C" fn(
                    *const AnyObject,
                    Sel,
                    *mut AnyObject,
                    *mut AnyObject,
                ) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(operationQueueForFilePromiseProvider:),
            promise_operation_queue
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> *mut AnyObject,
        );
        builder.add_method(
            sel!(filePromiseProvider:writePromiseToURL:completionHandler:),
            promise_write_to_url
                as extern "C" fn(
                    *const AnyObject,
                    Sel,
                    *mut AnyObject,
                    *mut AnyObject,
                    *mut DynBlock<dyn Fn(*mut AnyObject)>,
                ),
        );
        builder.add_method(
            sel!(dealloc),
            promise_dealloc as extern "C" fn(*mut AnyObject, Sel),
        );
    }
    builder.register()
});

unsafe fn promise_state(obj: *const AnyObject) -> Option<&'static PromiseState> {
    if obj.is_null() {
        return None;
    }
    let ivar = (*FILE_PROMISE_CLASS).instance_variable(c"_yore_promise")?;
    let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr.cast::<PromiseState>() })
    }
}

extern "C" fn promise_file_name(
    this: *const AnyObject,
    _cmd: Sel,
    _provider: *mut AnyObject,
    _file_type: *mut AnyObject,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(state) = promise_state(this) else {
            return ptr::null_mut();
        };
        let s = nsstring(state.name());
        Retained::autorelease_return(s)
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn promise_operation_queue(
    this: *const AnyObject,
    _cmd: Sel,
    _provider: *mut AnyObject,
) -> *mut AnyObject {
    catch_unwind(AssertUnwindSafe(|| unsafe {
        let Some(state) = promise_state(this) else {
            return ptr::null_mut();
        };
        Retained::autorelease_return(state.queue.0.clone())
    }))
    .unwrap_or(ptr::null_mut())
}

extern "C" fn promise_write_to_url(
    this: *const AnyObject,
    _cmd: Sel,
    _provider: *mut AnyObject,
    url: *mut AnyObject,
    completion_handler: *mut DynBlock<dyn Fn(*mut AnyObject)>,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        autoreleasepool(|_| unsafe {
            let Some(state) = promise_state(this) else {
                return;
            };
            let path_ns: *mut AnyObject = if url.is_null() {
                ptr::null_mut()
            } else {
                msg_send![url, path]
            };
            let dest_str = nsstring_to_string(path_ns).unwrap_or_default();
            let result = if dest_str.is_empty() {
                Err((false, 1, "missing promise destination URL".to_string()))
            } else {
                state.write_to_path(&PathBuf::from(dest_str))
            };
            let err_obj: Option<Retained<AnyObject>> = match &result {
                Ok(()) => None,
                Err((is_posix, code, msg)) => {
                    if *is_posix {
                        Some(nserror_domain_message(
                            super::NSPOSIXErrorDomain,
                            *code as isize,
                            None,
                        ))
                    } else {
                        let domain = nsstring("YoreFileExport");
                        Some(nserror_domain_message(
                            (&*domain) as *const AnyObject as *mut AnyObject,
                            *code as isize,
                            Some(msg),
                        ))
                    }
                }
            };
            let err_ptr = err_obj
                .as_deref()
                .map_or(ptr::null_mut(), |e| e as *const AnyObject as *mut AnyObject);
            if !completion_handler.is_null() {
                (*completion_handler).call((err_ptr,));
            }
            if !matches!(result, Err((false, 2, _))) {
                state.finish_write();
            }
        });
    }));
}

extern "C" fn promise_dealloc(this: *mut AnyObject, _cmd: Sel) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if let Some(ivar) = (*FILE_PROMISE_CLASS).instance_variable(c"_yore_promise") {
            let slot = ivar.load_ptr::<*mut c_void>(&*this);
            let ptr = *slot;
            if !ptr.is_null() {
                *slot = ptr::null_mut();
                drop(Arc::from_raw(ptr.cast::<PromiseState>()));
            }
        }
        let _: () = msg_send![super(&*this, class!(NSObject)), dealloc];
    }));
}

/// Creates a retained `YoreFilePromiseDelegate` Objective-C object backed by `state`.
///
/// # Safety
/// Must be called within an Objective-C autorelease pool on macOS.
pub unsafe fn create_promise_delegate(state: Arc<PromiseState>) -> Retained<AnyObject> {
    let raw: *mut AnyObject = unsafe { msg_send![*FILE_PROMISE_CLASS, new] };
    assert!(!raw.is_null(), "YoreFilePromiseDelegate allocation failed");
    let obj = unsafe { Retained::from_raw(raw).expect("non-null YoreFilePromiseDelegate") };
    let ptr = Arc::into_raw(state) as *mut c_void;
    if let Some(ivar) = (*FILE_PROMISE_CLASS).instance_variable(c"_yore_promise") {
        unsafe { *ivar.load_ptr::<*mut c_void>(&obj) = ptr };
    }
    obj
}

static DRAG_SOURCE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreFileDragSource", class!(NSObject))
        .expect("YoreFileDragSource class registration");
    if let Some(proto) = AnyProtocol::get(c"NSDraggingSource") {
        builder.add_protocol(proto);
    }
    builder.add_ivar::<u32>(c"_yore_handle");
    unsafe {
        builder.add_method(
            sel!(draggingSession:sourceOperationMaskForDraggingContext:),
            drag_source_operation_mask
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, isize) -> usize,
        );
        builder.add_method(
            sel!(draggingSession:endedAtPoint:operation:),
            drag_source_ended
                as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, NSPoint, usize),
        );
        builder.add_method(
            sel!(draggingSession:movedToPoint:),
            drag_source_moved as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, NSPoint),
        );
    }
    builder.register()
});

extern "C" fn drag_source_operation_mask(
    _this: *const AnyObject,
    _cmd: Sel,
    _session: *mut AnyObject,
    context: isize,
) -> usize {
    if context == NS_DRAGGING_CONTEXT_OUTSIDE_APPLICATION {
        NS_DRAG_OPERATION_COPY
    } else {
        NS_DRAG_OPERATION_NONE
    }
}

extern "C" fn drag_source_ended(
    this: *const AnyObject,
    _cmd: Sel,
    _session: *mut AnyObject,
    point: NSPoint,
    operation: usize,
) {
    let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
        if trace_drag() {
            eprintln!(
                "[native-file-drag] end {:.1},{:.1} operation={operation}",
                point.x, point.y
            );
        }
        let Some(ivar) = (*DRAG_SOURCE_CLASS).instance_variable(c"_yore_handle") else {
            return;
        };
        let handle = *ivar.load::<u32>(&*this);
        DRAG_PEERS.with(|peers| {
            if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                peer.expects_write = operation != NS_DRAG_OPERATION_NONE;
                peer.drag_ended = true;
                if !peer.expects_write {
                    for p in &peer.promises {
                        p.retire();
                    }
                }
            }
        });
    }));
}

extern "C" fn drag_source_moved(
    _this: *const AnyObject,
    _cmd: Sel,
    _session: *mut AnyObject,
    point: NSPoint,
) {
    if trace_drag() {
        eprintln!("[native-file-drag] move {:.1},{:.1}", point.x, point.y);
    }
}

unsafe fn create_drag_source(handle: u32) -> Retained<AnyObject> {
    let raw: *mut AnyObject = unsafe { msg_send![*DRAG_SOURCE_CLASS, new] };
    assert!(!raw.is_null(), "YoreFileDragSource allocation failed");
    let obj = unsafe { Retained::from_raw(raw).expect("non-null YoreFileDragSource") };
    if let Some(ivar) = (*DRAG_SOURCE_CLASS).instance_variable(c"_yore_handle") {
        unsafe { *ivar.load_ptr::<u32>(&obj) = handle };
    }
    obj
}

struct FileDragPeer {
    view: Option<Weak<AnyObject>>,
    source: Retained<AnyObject>,
    mouse_monitor: Option<Retained<AnyObject>>,
    mouse_event: Option<Retained<AnyObject>>,
    drag_ended: bool,
    expects_write: bool,
    promises: Vec<Arc<PromiseState>>,
    failure_buf: Option<CString>,
}

impl FileDragPeer {
    fn is_pending(&self) -> bool {
        if !self.drag_ended {
            return true;
        }
        for p in &self.promises {
            if p.writing() || (self.expects_write && !p.write_ended()) {
                return true;
            }
        }
        false
    }

    fn compute_failure(&mut self) -> *const c_char {
        let mut failures = Vec::new();
        for p in &self.promises {
            if let Some(err) = p.failure() {
                failures.push(format!("{}: {err}", p.name()));
            }
        }
        if failures.is_empty() {
            self.failure_buf = None;
            ptr::null()
        } else {
            let joined = failures.join("; ").replace('\0', " ");
            self.failure_buf = CString::new(joined).ok();
            self.failure_buf
                .as_ref()
                .map_or(ptr::null(), |s| s.as_ptr())
        }
    }

    unsafe fn detach_inner(&mut self) {
        if let Some(monitor) = self.mouse_monitor.take() {
            let _: () = unsafe { msg_send![class!(NSEvent), removeMonitor: &*monitor] };
        }
        for p in &self.promises {
            p.retire();
        }
        self.mouse_event = None;
        self.view = None;
    }
}

impl Drop for FileDragPeer {
    fn drop(&mut self) {
        unsafe { self.detach_inner() };
    }
}

thread_local! {
    static NEXT_DRAG_HANDLE: RefCell<u32> = const { RefCell::new(1) };
    static DRAG_PEERS: RefCell<HashMap<u32, FileDragPeer>> = RefCell::new(HashMap::new());
}

unsafe fn begin_drag_entries(handle: u32, entries: Vec<DragEntry>) -> i32 {
    if entries.is_empty() || !validate_entries(&entries, 0) {
        return 0;
    }
    let setup = DRAG_PEERS.with(|peers| {
        let mut map = peers.borrow_mut();
        let peer = map.get_mut(&handle)?;
        if peer.is_pending() {
            return None;
        }
        let mouse_event = peer.mouse_event.clone()?;
        let view = peer.view.as_ref()?.load()?;
        let window: *mut AnyObject = unsafe { msg_send![&*view, window] };
        if window.is_null() {
            return None;
        }
        for p in &peer.promises {
            p.retire();
        }
        Some((view, mouse_event, peer.source.clone()))
    });
    let Some((view, mouse_event, source)) = setup else {
        return 0;
    };

    let loc_in_window: NSPoint = unsafe { msg_send![&*mouse_event, locationInWindow] };
    let point: NSPoint = unsafe {
        msg_send![
            &*view,
            convertPoint: loc_in_window,
            fromView: ptr::null_mut::<AnyObject>()
        ]
    };
    let workspace: *mut AnyObject = unsafe { msg_send![class!(NSWorkspace), sharedWorkspace] };
    let dummy_path = unsafe { nsstring("/nonexistent-yore-export") };
    let icon: *mut AnyObject = unsafe { msg_send![workspace, iconForFile: &*dummy_path] };

    let mut promise_states = Vec::with_capacity(entries.len());
    let items_raw: *mut AnyObject = unsafe { msg_send![class!(NSMutableArray), array] };
    let items = unsafe { Retained::retain(items_raw).expect("NSMutableArray") };

    for (index, entry) in entries.into_iter().enumerate() {
        let Some(state) = PromiseState::new(entry) else {
            return 0;
        };
        let file_type = unsafe {
            nsstring(if state.is_directory() {
                "public.folder"
            } else {
                "public.data"
            })
        };
        let delegate = unsafe { create_promise_delegate(state.clone()) };
        let prov_alloc: *mut AnyObject = unsafe { msg_send![class!(NSFilePromiseProvider), alloc] };
        let prov_raw: *mut AnyObject =
            unsafe { msg_send![prov_alloc, initWithFileType: &*file_type, delegate: &*delegate] };
        let provider = unsafe { Retained::from_raw(prov_raw).expect("NSFilePromiseProvider") };
        let _: () = unsafe { msg_send![&*provider, setUserInfo: &*delegate] };

        let item_alloc: *mut AnyObject = unsafe { msg_send![class!(NSDraggingItem), alloc] };
        let item_raw: *mut AnyObject =
            unsafe { msg_send![item_alloc, initWithPasteboardWriter: &*provider] };
        let dragging_item = unsafe { Retained::from_raw(item_raw).expect("NSDraggingItem") };
        let offset = (index as f64) * 3.0;
        let frame = NSRect {
            origin: NSPoint {
                x: point.x + offset,
                y: point.y + offset,
            },
            size: NSSize {
                width: 32.0,
                height: 32.0,
            },
        };
        let _: () = unsafe { msg_send![&*dragging_item, setDraggingFrame: frame, contents: icon] };
        let _: () = unsafe { msg_send![&*items, addObject: &*dragging_item] };
        promise_states.push(state);
    }

    DRAG_PEERS.with(|peers| {
        if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
            peer.promises = promise_states;
            peer.drag_ended = false;
            peer.expects_write = false;
        }
    });

    let session: *mut AnyObject = unsafe {
        msg_send![
            &*view,
            beginDraggingSessionWithItems: &*items,
            event: &*mouse_event,
            source: &*source
        ]
    };
    if session.is_null() {
        DRAG_PEERS.with(|peers| {
            if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
                peer.drag_ended = true;
                for p in &peer.promises {
                    p.retire();
                }
                peer.promises.clear();
            }
        });
        return 0;
    }
    let _: () =
        unsafe { msg_send![session, setAnimatesToStartingPositionsOnCancelOrFail: Bool::YES] };
    1
}

/// Test-only helper to attach prepared promise states directly to a peer (matches
/// `file-promise.test.mm`'s batch ownership test without requiring a live WindowServer drag).
#[doc(hidden)]
pub fn test_set_peer_promises(handle: u32, promises: Vec<Arc<PromiseState>>, expects_write: bool) {
    DRAG_PEERS.with(|peers| {
        if let Some(peer) = peers.borrow_mut().get_mut(&handle) {
            peer.promises = promises;
            peer.expects_write = expects_write;
            peer.drag_ended = true;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_drag_create(ns_view: *mut c_void) -> u32 {
    ffi_guard(0, || {
        autoreleasepool(|_| unsafe {
            let view = if ns_view.is_null() {
                None
            } else {
                Some(Weak::new(&*ns_view.cast::<AnyObject>()))
            };
            let handle = NEXT_DRAG_HANDLE.with(|next| {
                let mut g = next.borrow_mut();
                let h = *g;
                *g = g.wrapping_add(1).max(1);
                h
            });
            let source = create_drag_source(handle);
            let monitor_block = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    if event.is_null() {
                        return;
                    }
                    DRAG_PEERS.with(|peers| {
                        let mut map = peers.borrow_mut();
                        let Some(peer) = map.get_mut(&handle) else {
                            return;
                        };
                        let Some(v) = peer.view.as_ref().and_then(|w| w.load()) else {
                            return;
                        };
                        let ev_win: *mut AnyObject = msg_send![event, window];
                        let view_win: *mut AnyObject = msg_send![&*v, window];
                        if !ev_win.is_null() && ptr::eq(ev_win, view_win) {
                            peer.mouse_event = Retained::retain(event);
                        }
                    });
                }));
                event
            });
            let mask = NS_EVENT_MASK_LEFT_MOUSE_DOWN | NS_EVENT_MASK_LEFT_MOUSE_DRAGGED;
            let mon_raw: *mut AnyObject = msg_send![
                class!(NSEvent),
                addLocalMonitorForEventsMatchingMask: mask,
                handler: &*monitor_block
            ];
            let mouse_monitor = Retained::retain(mon_raw);
            DRAG_PEERS.with(|peers| {
                peers.borrow_mut().insert(
                    handle,
                    FileDragPeer {
                        view,
                        source,
                        mouse_monitor,
                        mouse_event: None,
                        drag_ended: true,
                        expects_write: false,
                        promises: Vec::new(),
                        failure_buf: None,
                    },
                );
            });
            handle
        })
    })
}

/// # Safety
/// `name` and `bytes` must be valid for their respective byte lengths (or null if length is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_file_drag_begin_file(
    handle: u32,
    name: *const u8,
    name_len: usize,
    bytes: *const u8,
    bytes_len: usize,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let Some(name_str) = utf8_from_raw(name, name_len) else {
                set_last_error("invalid export filename");
                return -1;
            };
            let data = if bytes.is_null() || bytes_len == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(bytes, bytes_len).to_vec()
            };
            let entry = DragEntry::File {
                name: name_str.to_string(),
                data,
            };
            begin_drag_entries(handle, vec![entry])
        })
    })
}

/// # Safety
/// `metadata_json` and `bytes` must be valid for their respective byte lengths (or null if length is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_file_drag_begin_entries(
    handle: u32,
    metadata_json: *const u8,
    metadata_len: usize,
    bytes: *const u8,
    bytes_len: usize,
) -> i32 {
    ffi_guard(-1, || {
        clear_last_error();
        autoreleasepool(|_| unsafe {
            let meta = if metadata_json.is_null() || metadata_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(metadata_json, metadata_len)
            };
            let raw_bytes = if bytes.is_null() || bytes_len == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(bytes, bytes_len)
            };
            let entries = match decode_metadata_entries(meta, raw_bytes) {
                Ok(e) => e,
                Err(msg) => {
                    set_last_error(msg);
                    return -1;
                }
            };
            begin_drag_entries(handle, entries)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_drag_pending(handle: u32) -> i32 {
    ffi_guard(0, || {
        DRAG_PEERS.with(|peers| {
            peers
                .borrow()
                .get(&handle)
                .map_or(0, |p| i32::from(p.is_pending()))
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_drag_failure(handle: u32) -> *const c_char {
    ffi_guard(ptr::null(), || {
        DRAG_PEERS.with(|peers| {
            peers
                .borrow_mut()
                .get_mut(&handle)
                .map_or(ptr::null(), |p| p.compute_failure())
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_file_drag_detach(handle: u32) {
    ffi_guard((), || {
        autoreleasepool(|_| {
            DRAG_PEERS.with(|peers| {
                peers.borrow_mut().remove(&handle);
            });
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_and_metadata_validation() {
        assert!(valid_name("é.bin"));
        assert!(!valid_name(""));
        assert!(!valid_name("."));
        assert!(!valid_name(".."));
        assert!(!valid_name("../escape"));
        assert!(!valid_name("a/b"));
        assert!(!valid_name("a:b"));
        assert!(!valid_name("a\\b"));
        assert!(!valid_name("a\0b"));

        let meta =
            br#"[{"name":"dir","children":[{"name":"a.txt","size":3}]},{"name":"b.bin","size":2}]"#;
        let decoded = decode_metadata_entries(meta, b"abcde").expect("valid metadata");
        assert_eq!(decoded.len(), 2);
        assert!(validate_entries(&decoded, 0));

        // Unclaimed bytes rejected
        assert!(decode_metadata_entries(meta, b"abcdef").is_err());
        // Short span rejected
        assert!(decode_metadata_entries(meta, b"abcd").is_err());
        // Directory with size rejected
        assert!(decode_metadata_entries(br#"[{"name":"d","children":[],"size":0}]"#, b"").is_err());
    }
}
