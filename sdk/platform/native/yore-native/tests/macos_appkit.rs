//! Main-thread macOS AppKit integration tests for all seven migrated platform peers.
//!
//! Runs with `harness = false` so `main()` executes on the OS main thread,
//! allowing real `NSApplication`, `NSWindow`, `NSView`, `NSRunLoop`, `NSMenu`,
//! `NSPrintOperation`, `NSAccessibilityElement`, and drag-and-drop APIs.

#[cfg(target_os = "macos")]
mod macos_tests {
    use std::cell::RefCell;
    use std::ffi::{CStr, c_void};
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::panic::{AssertUnwindSafe, catch_unwind};
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::sync::{Arc, LazyLock, Mutex};

    use block2::{DynBlock, RcBlock, StackBlock};
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use serde_json::Value;

    use yore_native::macos::accessibility_tree::{
        yore_ax_tree_apply_json, yore_ax_tree_create, yore_ax_tree_detach, yore_ax_tree_set_frame,
    };
    use yore_native::macos::file_drag::{
        DragEntry, PromiseState, create_promise_delegate, test_set_peer_promises,
        yore_file_drag_create, yore_file_drag_detach, yore_file_drag_pending,
    };
    use yore_native::macos::file_panels::{
        yore_file_panels_cancel, yore_file_panels_failure, yore_file_panels_finish,
        yore_file_panels_open, yore_file_panels_state, yore_file_panels_trash,
    };
    use yore_native::macos::file_receive::{
        receive_items, test_materializing_count, test_view_ptr, yore_file_receive_create,
        yore_file_receive_detach,
    };
    use yore_native::macos::menu_bar::{
        yore_menu_bar_apply, yore_menu_bar_perform_path, yore_menu_bar_set_callbacks,
        yore_menu_bar_snapshot,
    };
    use yore_native::macos::print::{
        yore_print_completed, yore_print_create, yore_print_detach, yore_print_failure,
        yore_print_pdf, yore_print_pending,
    };
    use yore_native::macos::text_accessibility::{
        yore_text_ax_create, yore_text_ax_detach, yore_text_ax_set_geometry,
        yore_text_ax_update_json,
    };
    use yore_native::macos::{NSPoint, NSRange, NSRect, NSSize, yore_macos_last_error};

    const NS_UTF8_STRING_ENCODING: usize = 4;
    const NS_DRAG_OPERATION_NONE: usize = 0;
    const NS_DRAG_OPERATION_COPY: usize = 1;
    const NS_DRAG_OPERATION_LINK: usize = 2;

    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {
        static NSPasteboardTypeFileURL: *mut AnyObject;
        static NSLocalizedDescriptionKey: *mut AnyObject;
        static NSDefaultRunLoopMode: *mut AnyObject;
        static NSInternalInconsistencyException: *mut AnyObject;
    }

    unsafe fn nsstring(s: &str) -> Retained<AnyObject> {
        let alloc: *mut AnyObject = unsafe { msg_send![class!(NSString), alloc] };
        let obj: *mut AnyObject = unsafe {
            msg_send![
                alloc,
                initWithBytes: s.as_ptr().cast::<c_void>(),
                length: s.len(),
                encoding: NS_UTF8_STRING_ENCODING
            ]
        };
        unsafe { Retained::from_raw(obj).expect("NSString") }
    }

    unsafe fn nsstring_to_string(obj: *mut AnyObject) -> String {
        if obj.is_null() {
            return String::new();
        }
        let data: *mut AnyObject =
            unsafe { msg_send![obj, dataUsingEncoding: NS_UTF8_STRING_ENCODING] };
        if data.is_null() {
            return String::new();
        }
        let len: usize = unsafe { msg_send![data, length] };
        if len == 0 {
            return String::new();
        }
        let ptr: *const c_void = unsafe { msg_send![data, bytes] };
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), len) })
            .into_owned()
    }

    unsafe fn nsurl_path(path: &Path, is_dir: bool) -> Retained<AnyObject> {
        let s = unsafe { nsstring(&path.to_string_lossy()) };
        let raw: *mut AnyObject = unsafe {
            msg_send![
                class!(NSURL),
                fileURLWithPath: &*s,
                isDirectory: Bool::new(is_dir)
            ]
        };
        unsafe { Retained::retain(raw).expect("NSURL") }
    }

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let base = std::env::temp_dir();
        let pid = std::process::id();
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = base.join(format!("{prefix}-{pid}-{n}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    /// Invokes `filePromiseProvider:writePromiseToURL:completionHandler:` synchronously
    /// on a `YoreFilePromiseDelegate` and returns whether an error was reported.
    unsafe fn write_promise(delegate: &AnyObject, dest: &Path, is_dir: bool) -> bool {
        let url = unsafe { nsurl_path(dest, is_dir) };
        let completed = Arc::new(Mutex::new((false, false)));
        let completed_clone = completed.clone();
        let block = StackBlock::new(move |err: *mut AnyObject| {
            let mut g = completed_clone.lock().unwrap();
            g.0 = true;
            g.1 = !err.is_null();
        });
        let _: () = unsafe {
            msg_send![
                delegate,
                filePromiseProvider: ptr::null_mut::<AnyObject>(),
                writePromiseToURL: &*url,
                completionHandler: &block
            ]
        };
        let (done, had_err) = *completed.lock().unwrap();
        assert!(done, "completionHandler must be called");
        had_err
    }

    // -----------------------------------------------------------------------
    // 1. Outbound file promises (100% port of scripts/native/file-promise.test.mm)
    // -----------------------------------------------------------------------
    pub fn test_file_promise() {
        autoreleasepool(|_| unsafe {
            let dir = make_temp_dir("yore-rust-file-promise");
            let raw = vec![0u8, 255, 17, 128, 0];

            // Binary snapshot preserves bytes even if caller mutates its buffer.
            let mut source = raw.clone();
            let binary_state = PromiseState::new(DragEntry::File {
                name: "é.bin".to_string(),
                data: source.clone(),
            })
            .expect("binary promise");
            source.fill(0);
            let binary_del = create_promise_delegate(binary_state.clone());
            let output = dir.join("é.bin");
            assert!(!write_promise(&binary_del, &output, false));
            assert!(binary_state.write_ended() && binary_state.failure().is_none());
            assert_eq!(fs::read(&output).unwrap(), raw);

            // Second write on same promise is rejected (one-shot).
            let duplicate = dir.join("duplicate.bin");
            assert!(write_promise(&binary_del, &duplicate, false));
            assert!(!duplicate.exists());

            // Empty file promise.
            let empty_state = PromiseState::new(DragEntry::File {
                name: "empty".to_string(),
                data: Vec::new(),
            })
            .expect("empty promise");
            let empty_del = create_promise_delegate(empty_state);
            let empty_out = dir.join("empty");
            assert!(!write_promise(&empty_del, &empty_out, false));
            assert!(empty_out.exists());
            assert_eq!(fs::read(&empty_out).unwrap().len(), 0);

            // Batch owner stays pending until every member finishes.
            let peer = yore_file_drag_create(ptr::null_mut());
            assert_ne!(peer, 0);
            let one_state = PromiseState::new(DragEntry::File {
                name: "first".to_string(),
                data: source.clone(),
            })
            .unwrap();
            let two_state = PromiseState::new(DragEntry::File {
                name: "second".to_string(),
                data: Vec::new(),
            })
            .unwrap();
            let one_del = create_promise_delegate(one_state.clone());
            let two_del = create_promise_delegate(two_state.clone());
            test_set_peer_promises(peer, vec![one_state, two_state], true);
            assert_eq!(yore_file_drag_pending(peer), 1);
            assert!(!write_promise(&one_del, &dir.join("first"), false));
            assert_eq!(yore_file_drag_pending(peer), 1);
            assert!(!write_promise(&two_del, &dir.join("second"), false));
            assert_eq!(yore_file_drag_pending(peer), 0);
            yore_file_drag_detach(peer);

            // Retired promise rejects write.
            let retired_state = PromiseState::new(DragEntry::File {
                name: "retired".to_string(),
                data: source.clone(),
            })
            .unwrap();
            retired_state.retire();
            let retired_del = create_promise_delegate(retired_state);
            assert!(write_promise(&retired_del, &duplicate, false));
            assert!(!duplicate.exists());

            // Existing file conflict fails without overwriting.
            let conflict_state = PromiseState::new(DragEntry::File {
                name: "é.bin".to_string(),
                data: source.clone(),
            })
            .unwrap();
            let conflict_del = create_promise_delegate(conflict_state.clone());
            assert!(write_promise(&conflict_del, &output, false));
            assert!(conflict_state.failure().is_some() && conflict_state.write_ended());
            assert_eq!(fs::read(&output).unwrap(), raw);

            // Folder promise: empty dir, binary file, nested empty file, atomic publish.
            let tree = DragEntry::Directory {
                name: "Folder".to_string(),
                children: vec![
                    DragEntry::Directory {
                        name: "空".to_string(),
                        children: vec![],
                    },
                    DragEntry::File {
                        name: "é.bin".to_string(),
                        data: raw.clone(),
                    },
                    DragEntry::Directory {
                        name: "nested".to_string(),
                        children: vec![DragEntry::File {
                            name: "empty".to_string(),
                            data: vec![],
                        }],
                    },
                ],
            };
            let folder_state = PromiseState::new(tree.clone()).unwrap();
            let folder_del = create_promise_delegate(folder_state.clone());
            let folder_url = dir.join("Folder");
            assert!(!write_promise(&folder_del, &folder_url, true));
            assert!(folder_state.write_ended() && folder_state.failure().is_none());
            assert_eq!(fs::read(folder_url.join("é.bin")).unwrap(), raw);
            assert_eq!(fs::read_dir(folder_url.join("空")).unwrap().count(), 0);
            assert!(folder_url.join("nested/empty").exists());
            assert!(write_promise(&folder_del, &dir.join("second-folder"), true));

            // Folder conflict preserves existing folder.
            let folder_conflict_state = PromiseState::new(tree.clone()).unwrap();
            let folder_conflict_del = create_promise_delegate(folder_conflict_state);
            assert!(write_promise(&folder_conflict_del, &folder_url, true));
            assert_eq!(fs::read(folder_url.join("é.bin")).unwrap(), raw);

            // Child write failure leaves no destination and no `.yore-export-*` staging dir.
            let too_long = "x".repeat(300);
            let broken_state = PromiseState::new(DragEntry::Directory {
                name: "Broken".to_string(),
                children: vec![
                    DragEntry::File {
                        name: "written-first".to_string(),
                        data: source.clone(),
                    },
                    DragEntry::File {
                        name: too_long,
                        data: source.clone(),
                    },
                ],
            })
            .unwrap();
            let broken_del = create_promise_delegate(broken_state);
            let broken_url = dir.join("Broken");
            assert!(write_promise(&broken_del, &broken_url, true));
            assert!(!broken_url.exists());
            for entry in fs::read_dir(&dir).unwrap() {
                let name = entry.unwrap().file_name().to_string_lossy().into_owned();
                assert!(
                    !name.starts_with(".yore-export-"),
                    "stale staging dir left: {name}"
                );
            }

            // Invalid name and duplicate sibling rejected.
            assert!(
                PromiseState::new(DragEntry::Directory {
                    name: "bad".to_string(),
                    children: vec![DragEntry::File {
                        name: "../escape".to_string(),
                        data: source.clone(),
                    }],
                })
                .is_none()
            );
            assert!(
                PromiseState::new(DragEntry::Directory {
                    name: "bad".to_string(),
                    children: vec![
                        DragEntry::File {
                            name: "same".to_string(),
                            data: source.clone(),
                        },
                        DragEntry::Directory {
                            name: "same".to_string(),
                            children: vec![],
                        },
                    ],
                })
                .is_none()
            );

            // Retired folder promise rejected.
            let cancelled_folder = PromiseState::new(tree).unwrap();
            cancelled_folder.retire();
            let cancelled_del = create_promise_delegate(cancelled_folder);
            assert!(write_promise(&cancelled_del, &broken_url, true));
            assert!(!broken_url.exists());

            // Read-only directory fails cleanly.
            let ro = dir.join("read-only");
            fs::create_dir(&ro).unwrap();
            fs::set_permissions(&ro, fs::Permissions::from_mode(0o500)).unwrap();
            let denied_state = PromiseState::new(DragEntry::File {
                name: "denied".to_string(),
                data: source,
            })
            .unwrap();
            let denied_del = create_promise_delegate(denied_state.clone());
            assert!(write_promise(&denied_del, &ro.join("denied"), false));
            assert!(denied_state.failure().is_some() && denied_state.write_ended());
            fs::set_permissions(&ro, fs::Permissions::from_mode(0o700)).unwrap();

            let _ = fs::remove_dir_all(&dir);
            println!("FILE_PROMISE_CLOSED");
        });
    }

    // -----------------------------------------------------------------------
    // 2. Inbound file drop (100% port of scripts/native/file-receive.test.mm)
    // -----------------------------------------------------------------------
    struct EmittedDrop {
        kind: i32,
        x: f64,
        y: f64,
        token: u64,
        text: String,
    }

    thread_local! {
        static EMITTED_DROPS: RefCell<Vec<EmittedDrop>> = const { RefCell::new(Vec::new()) };
    }

    extern "C" fn record_drop(
        kind: i32,
        x: f64,
        y: f64,
        token: u64,
        text: *const u8,
        text_len: usize,
        _ctx: *mut c_void,
    ) {
        let s = if text.is_null() || text_len == 0 {
            String::new()
        } else {
            String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(text, text_len) })
                .into_owned()
        };
        EMITTED_DROPS.with(|v| {
            v.borrow_mut().push(EmittedDrop {
                kind,
                x,
                y,
                token,
                text: s,
            });
        });
    }

    enum StandInEntry {
        File(String, Vec<u8>),
        Folder(String),
    }

    struct StandInData {
        files: Vec<StandInEntry>,
        failure: Option<String>,
        escape: bool,
        raise: bool,
        hold: bool,
        held: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }

    static STAND_IN_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut b = ClassBuilder::new(c"YoreTestStandInReceiver", class!(NSObject))
            .expect("YoreTestStandInReceiver");
        b.add_ivar::<*mut c_void>(c"_data");
        unsafe {
            b.add_method(
                sel!(fileTypes),
                stand_in_file_types as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
            );
            b.add_method(
                sel!(receivePromisedFilesAtDestination:options:operationQueue:reader:),
                stand_in_receive
                    as extern "C-unwind" fn(
                        *const AnyObject,
                        Sel,
                        *mut AnyObject,
                        *mut AnyObject,
                        *mut AnyObject,
                        *mut DynBlock<dyn Fn(*mut AnyObject, *mut AnyObject)>,
                    ),
            );
            b.add_method(
                sel!(dealloc),
                stand_in_dealloc as extern "C" fn(*mut AnyObject, Sel),
            );
        }
        b.register()
    });

    unsafe fn stand_in_data(obj: *const AnyObject) -> &'static StandInData {
        let ivar = (*STAND_IN_CLASS).instance_variable(c"_data").unwrap();
        let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
        unsafe { &*ptr.cast::<StandInData>() }
    }

    extern "C" fn stand_in_file_types(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
        unsafe {
            let data = stand_in_data(this);
            let arr: *mut AnyObject = msg_send![class!(NSMutableArray), array];
            let t = nsstring("public.data");
            for _ in 0..data.files.len() {
                let _: () = msg_send![arr, addObject: &*t];
            }
            arr
        }
    }

    extern "C-unwind" fn stand_in_receive(
        this: *const AnyObject,
        _cmd: Sel,
        destination: *mut AnyObject,
        _options: *mut AnyObject,
        queue: *mut AnyObject,
        reader: *mut DynBlock<dyn Fn(*mut AnyObject, *mut AnyObject)>,
    ) {
        unsafe {
            let data = stand_in_data(this);
            if data.raise {
                let fmt = nsstring("only during a drag");
                let exc: *mut AnyObject = msg_send![
                    class!(NSException),
                    exceptionWithName: NSInternalInconsistencyException,
                    reason: &*fmt,
                    userInfo: ptr::null_mut::<AnyObject>()
                ];
                let _: () = msg_send![exc, raise];
                return;
            }
            let dest_path_ns: *mut AnyObject = msg_send![destination, path];
            let dest_path = PathBuf::from(nsstring_to_string(dest_path_ns));
            let reader_copy: RcBlock<dyn Fn(*mut AnyObject, *mut AnyObject)> =
                RcBlock::copy(reader).expect("copy reader block");
            let failure = data.failure.clone();
            let escape = data.escape;
            let files: Vec<(String, Option<Vec<u8>>)> = data
                .files
                .iter()
                .map(|e| match e {
                    StandInEntry::File(n, b) => (n.clone(), Some(b.clone())),
                    StandInEntry::Folder(n) => (n.clone(), None),
                })
                .collect();

            struct SendQueue(Retained<AnyObject>);
            unsafe impl Send for SendQueue {}
            struct SendBlock(RcBlock<dyn Fn(*mut AnyObject, *mut AnyObject)>);
            unsafe impl Send for SendBlock {}

            let q_retained = SendQueue(Retained::retain(queue).expect("queue"));
            let rb = SendBlock(reader_copy);
            let deliver = move || {
                let q = q_retained;
                let reader_block = rb;
                let block = RcBlock::new(move || {
                    let reader_ref = &reader_block;
                    autoreleasepool(|_| {
                        for (name, bytes_opt) in &files {
                            let target = if escape {
                                dest_path.parent().unwrap().join(name)
                            } else {
                                dest_path.join(name)
                            };
                            let url = nsurl_path(&target, bytes_opt.is_none());
                            if let Some(fail_msg) = &failure {
                                let domain = nsstring("StandIn");
                                let msg_ns = nsstring(fail_msg);
                                let info: *mut AnyObject = msg_send![
                                    class!(NSDictionary),
                                    dictionaryWithObject: &*msg_ns,
                                    forKey: NSLocalizedDescriptionKey
                                ];
                                let err: *mut AnyObject = msg_send![
                                    class!(NSError),
                                    errorWithDomain: &*domain,
                                    code: 1isize,
                                    userInfo: info
                                ];
                                reader_ref
                                    .0
                                    .call(((&*url) as *const AnyObject as *mut AnyObject, err));
                                continue;
                            }
                            if let Some(bytes) = bytes_opt {
                                let _ = fs::write(&target, bytes);
                            } else if fs::create_dir(&target).is_ok() {
                                let _ = fs::write(target.join("inner"), b"x");
                            }
                            reader_ref.0.call((
                                (&*url) as *const AnyObject as *mut AnyObject,
                                ptr::null_mut(),
                            ));
                        }
                    });
                });
                let _: () = msg_send![&*q.0, addOperationWithBlock: &*block];
            };

            if data.hold {
                *data.held.lock().unwrap() = Some(Box::new(deliver));
            } else {
                deliver();
            }
        }
    }

    extern "C" fn stand_in_dealloc(this: *mut AnyObject, _cmd: Sel) {
        let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
            if let Some(ivar) = (*STAND_IN_CLASS).instance_variable(c"_data") {
                let slot = ivar.load_ptr::<*mut c_void>(&*this);
                let ptr = *slot;
                if !ptr.is_null() {
                    *slot = ptr::null_mut();
                    drop(Arc::from_raw(ptr.cast::<StandInData>()));
                }
            }
            let _: () = msg_send![super(&*this, class!(NSObject)), dealloc];
        }));
    }

    unsafe fn make_stand_in(data: StandInData) -> (Retained<AnyObject>, Arc<StandInData>) {
        let arc = Arc::new(data);
        let raw: *mut AnyObject = unsafe { msg_send![*STAND_IN_CLASS, new] };
        let obj = unsafe { Retained::from_raw(raw).expect("StandIn") };
        let ptr = Arc::into_raw(arc.clone()) as *mut c_void;
        if let Some(ivar) = (*STAND_IN_CLASS).instance_variable(c"_data") {
            unsafe { *ivar.load_ptr::<*mut c_void>(&obj) = ptr };
        }
        (obj, arc)
    }

    struct FakeDragData {
        pasteboard: Retained<AnyObject>,
        location: NSPoint,
        op_mask: usize,
    }

    static FAKE_DRAG_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut b = ClassBuilder::new(c"YoreTestFakeDrag", class!(NSObject)).unwrap();
        b.add_ivar::<*mut c_void>(c"_data");
        unsafe {
            b.add_method(
                sel!(draggingPasteboard),
                fake_drag_pb as extern "C" fn(*const AnyObject, Sel) -> *mut AnyObject,
            );
            b.add_method(
                sel!(draggingLocation),
                fake_drag_loc as extern "C" fn(*const AnyObject, Sel) -> NSPoint,
            );
            b.add_method(
                sel!(draggingSourceOperationMask),
                fake_drag_mask as extern "C" fn(*const AnyObject, Sel) -> usize,
            );
            b.add_method(
                sel!(dealloc),
                fake_drag_dealloc as extern "C" fn(*mut AnyObject, Sel),
            );
        }
        b.register()
    });

    unsafe fn fake_drag_data(obj: *const AnyObject) -> &'static mut FakeDragData {
        let ivar = (*FAKE_DRAG_CLASS).instance_variable(c"_data").unwrap();
        let ptr: *mut c_void = unsafe { *ivar.load::<*mut c_void>(&*obj) };
        unsafe { &mut *ptr.cast::<FakeDragData>() }
    }

    extern "C" fn fake_drag_pb(this: *const AnyObject, _cmd: Sel) -> *mut AnyObject {
        unsafe { (&*fake_drag_data(this).pasteboard) as *const AnyObject as *mut AnyObject }
    }
    extern "C" fn fake_drag_loc(this: *const AnyObject, _cmd: Sel) -> NSPoint {
        unsafe { fake_drag_data(this).location }
    }
    extern "C" fn fake_drag_mask(this: *const AnyObject, _cmd: Sel) -> usize {
        unsafe { fake_drag_data(this).op_mask }
    }
    extern "C" fn fake_drag_dealloc(this: *mut AnyObject, _cmd: Sel) {
        let _ = catch_unwind(AssertUnwindSafe(|| unsafe {
            if let Some(ivar) = (*FAKE_DRAG_CLASS).instance_variable(c"_data") {
                let slot = ivar.load_ptr::<*mut c_void>(&*this);
                let ptr = *slot;
                if !ptr.is_null() {
                    *slot = ptr::null_mut();
                    drop(Box::from_raw(ptr.cast::<FakeDragData>()));
                }
            }
            let _: () = msg_send![super(&*this, class!(NSObject)), dealloc];
        }));
    }

    unsafe fn make_fake_drag(
        pb: Retained<AnyObject>,
        loc: NSPoint,
        mask: usize,
    ) -> Retained<AnyObject> {
        let raw: *mut AnyObject = unsafe { msg_send![*FAKE_DRAG_CLASS, new] };
        let obj = unsafe { Retained::from_raw(raw).expect("FakeDrag") };
        let ptr = Box::into_raw(Box::new(FakeDragData {
            pasteboard: pb,
            location: loc,
            op_mask: mask,
        }))
        .cast::<c_void>();
        if let Some(ivar) = (*FAKE_DRAG_CLASS).instance_variable(c"_data") {
            unsafe { *ivar.load_ptr::<*mut c_void>(&obj) = ptr };
        }
        obj
    }

    fn pump_until(mut done: impl FnMut() -> bool) {
        let start = std::time::Instant::now();
        while !done() && start.elapsed().as_secs_f64() < 5.0 {
            unsafe {
                let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), mainRunLoop];
                let until: *mut AnyObject =
                    msg_send![class!(NSDate), dateWithTimeIntervalSinceNow: 0.01f64];
                let _: Bool = msg_send![
                    run_loop,
                    runMode: NSDefaultRunLoopMode,
                    beforeDate: until
                ];
            }
        }
        assert!(done(), "timed out waiting for main run loop condition");
    }

    fn count_kind(kind: i32) -> usize {
        EMITTED_DROPS.with(|v| v.borrow().iter().filter(|e| e.kind == kind).count())
    }

    fn same_unicode_path(a: &str, b: &str) -> bool {
        unsafe {
            let ns_a = nsstring(a);
            let ns_b = nsstring(b);
            let pa: *mut AnyObject = msg_send![&*ns_a, precomposedStringWithCanonicalMapping];
            let pb: *mut AnyObject = msg_send![&*ns_b, precomposedStringWithCanonicalMapping];
            let eq: Bool = msg_send![pa, isEqualToString: pb];
            eq.as_bool()
        }
    }

    pub fn test_file_receive() {
        autoreleasepool(|_| unsafe {
            let _: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());

            let alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let win_raw: *mut AnyObject = msg_send![
                alloc,
                initWithContentRect: NSRect::new(0.0, 0.0, 400.0, 300.0),
                styleMask: 1usize,
                backing: 2usize,
                defer: Bool::YES
            ];
            let window = Retained::from_raw(win_raw).expect("NSWindow");
            let content: *mut AnyObject = msg_send![&*window, contentView];
            let bounds: NSRect = msg_send![content, bounds];

            let sdl_alloc: *mut AnyObject = msg_send![class!(NSView), alloc];
            let sdl_raw: *mut AnyObject = msg_send![sdl_alloc, initWithFrame: bounds];
            let sdl_view = Retained::from_raw(sdl_raw).expect("NSView");
            let _: () = msg_send![content, addSubview: &*sdl_view];

            let handle = yore_file_receive_create(
                content.cast::<c_void>(),
                Some(record_drop),
                ptr::null_mut(),
            );
            assert_ne!(handle, 0);
            let dest = test_view_ptr(handle);
            assert!(!dest.is_null());

            // Placement, hitTest, accessibility, registered types
            let subviews: *mut AnyObject = msg_send![content, subviews];
            let last_sub: *mut AnyObject = msg_send![subviews, lastObject];
            assert!(ptr::eq(last_sub, dest));
            let dest_frame: NSRect = msg_send![dest, frame];
            assert_eq!(dest_frame, bounds);
            let hit: *mut AnyObject = msg_send![dest, hitTest: NSPoint { x: 10.0, y: 10.0 }];
            assert!(hit.is_null());
            let is_ax: Bool = msg_send![dest, isAccessibilityElement];
            assert!(!is_ax.as_bool());
            let reg: *mut AnyObject = msg_send![dest, registeredDraggedTypes];
            let has_file_url: Bool = msg_send![reg, containsObject: NSPasteboardTypeFileURL];
            assert!(has_file_url.as_bool());

            // URL drop copied into owned root
            let tmp_dir = make_temp_dir("yore-rust-file-receive");
            let source_path = tmp_dir.join("source.bin");
            fs::write(&source_path, b"path-bytes").unwrap();
            assert!(receive_items(
                handle,
                &[nsurl_path(&source_path, false)],
                10.0,
                10.0
            ));
            pump_until(|| count_kind(27) == 1);
            EMITTED_DROPS.with(|v| {
                let drops = v.borrow();
                assert_eq!(drops[0].kind, 26);
                assert_eq!(drops[1].kind, 27);
                let json: Value = serde_json::from_str(&drops[1].text).unwrap();
                let root = json["root"].as_str().unwrap();
                let expected = Path::new(root).join("0").join("source.bin");
                assert!(same_unicode_path(
                    json["paths"][0].as_str().unwrap(),
                    &expected.to_string_lossy()
                ));
                assert_eq!(fs::read(&expected).unwrap(), b"path-bytes");
            });
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());

            // Folder URL copied recursively, stays readable after source deleted
            let source_folder = tmp_dir.join("folder");
            fs::create_dir(&source_folder).unwrap();
            fs::write(source_folder.join("inside"), b"path-bytes").unwrap();
            assert!(receive_items(
                handle,
                &[nsurl_path(&source_folder, true)],
                0.0,
                0.0
            ));
            pump_until(|| count_kind(27) == 1);
            let copied_folder = EMITTED_DROPS.with(|v| {
                let json: Value = serde_json::from_str(&v.borrow()[1].text).unwrap();
                json["paths"][0].as_str().unwrap().to_string()
            });
            fs::remove_dir_all(&source_folder).unwrap();
            assert_eq!(
                fs::read(Path::new(&copied_folder).join("inside")).unwrap(),
                b"path-bytes"
            );
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());

            // Vanished URL -> explicit error batch
            assert!(receive_items(
                handle,
                &[nsurl_path(&source_folder, true)],
                0.0,
                0.0
            ));
            pump_until(|| count_kind(27) == 1);
            EMITTED_DROPS.with(|v| {
                let json: Value = serde_json::from_str(&v.borrow()[1].text).unwrap();
                assert!(json["error"].is_string() && json.get("paths").is_none());
            });
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());

            // Drag enter/update/exit coordinates and operation filtering
            let pb_raw: *mut AnyObject = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
            let pb = Retained::retain(pb_raw).expect("NSPasteboard");
            let _: isize = msg_send![&*pb, clearContents];
            let fake = make_fake_drag(
                pb.clone(),
                NSPoint { x: 30.0, y: 250.0 },
                NS_DRAG_OPERATION_COPY,
            );
            let op: usize = msg_send![dest, draggingEntered: &*fake];
            assert_eq!(op, NS_DRAG_OPERATION_COPY);
            EMITTED_DROPS.with(|v| {
                let drops = v.borrow();
                assert_eq!(drops.len(), 2);
                assert_eq!(drops[0].kind, 13);
                assert_eq!(drops[1].kind, 14);
                assert_eq!((drops[1].x, drops[1].y), (30.0, 50.0));
            });
            fake_drag_data(&*fake).location = NSPoint { x: 31.0, y: 249.0 };
            let _: usize = msg_send![dest, draggingUpdated: &*fake];
            EMITTED_DROPS.with(|v| {
                let last = v.borrow().last().unwrap().y;
                assert_eq!(last, 51.0);
            });
            let _: () = msg_send![dest, draggingExited: &*fake];
            EMITTED_DROPS.with(|v| assert_eq!(v.borrow().last().unwrap().kind, 16));
            fake_drag_data(&*fake).op_mask = NS_DRAG_OPERATION_LINK;
            let refused: usize = msg_send![dest, draggingEntered: &*fake];
            assert_eq!(refused, NS_DRAG_OPERATION_NONE);
            let _: () = msg_send![&*pb, releaseGlobally];

            // Raising receiver caught and converted to explicit error batch
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            let (raising, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("p".to_string(), vec![])],
                failure: None,
                escape: false,
                raise: true,
                hold: false,
                held: Mutex::new(None),
            });
            assert!(receive_items(handle, &[raising], 31.0, 51.0));
            pump_until(|| count_kind(27) == 1);
            let raised_root = EMITTED_DROPS.with(|v| {
                let drops = v.borrow();
                assert_eq!(drops[0].kind, 26);
                assert_eq!((drops[0].x, drops[0].y), (31.0, 51.0));
                assert_eq!(drops[1].kind, 27);
                assert_eq!(drops[1].token, drops[0].token);
                let json: Value = serde_json::from_str(&drops[1].text).unwrap();
                assert!(
                    json["error"]
                        .as_str()
                        .unwrap()
                        .contains("only during a drag")
                );
                assert!(json.get("paths").is_none());
                let r = json["root"].as_str().unwrap().to_string();
                assert!(Path::new(&r).exists());
                r
            });

            // Multi-receiver, multi-file order, exact bytes, folder, 0700 perms
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            let binary = vec![0u8, 255, 17];
            let (r1, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("é.bin".to_string(), binary.clone())],
                failure: None,
                escape: false,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            let (r2, _) = make_stand_in(StandInData {
                files: vec![
                    StandInEntry::File("empty".to_string(), vec![]),
                    StandInEntry::Folder("folder".to_string()),
                ],
                failure: None,
                escape: false,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            assert!(receive_items(handle, &[r1, r2], 7.0, 8.0));
            assert_eq!(test_materializing_count(handle), 1);
            pump_until(|| count_kind(27) == 1);
            assert_eq!(test_materializing_count(handle), 0);
            let landed_root = EMITTED_DROPS.with(|v| {
                let drops = v.borrow();
                assert_eq!(drops[0].kind, 26);
                assert_eq!((drops[0].x, drops[0].y), (7.0, 8.0));
                let json: Value = serde_json::from_str(&drops[1].text).unwrap();
                let root = json["root"].as_str().unwrap().to_string();
                let paths = json["paths"].as_array().unwrap();
                assert_eq!(paths.len(), 3);
                let p0 = Path::new(&root).join("0/é.bin");
                let p1 = Path::new(&root).join("1/empty");
                let p2 = Path::new(&root).join("1/folder");
                assert!(same_unicode_path(
                    paths[0].as_str().unwrap(),
                    &p0.to_string_lossy()
                ));
                assert!(same_unicode_path(
                    paths[1].as_str().unwrap(),
                    &p1.to_string_lossy()
                ));
                assert!(same_unicode_path(
                    paths[2].as_str().unwrap(),
                    &p2.to_string_lossy()
                ));
                assert_eq!(fs::read(&p0).unwrap(), binary);
                assert_eq!(fs::read(&p1).unwrap().len(), 0);
                assert!(p2.join("inner").exists());
                let mode = fs::metadata(&root).unwrap().permissions().mode();
                assert_eq!(mode & 0o077, 0);
                root
            });

            // Partial failure fails whole batch
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            let (ok_r, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("a".to_string(), binary.clone())],
                failure: None,
                escape: false,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            let (fail_r, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("b".to_string(), binary.clone())],
                failure: Some("the source could not write".to_string()),
                escape: false,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            assert!(receive_items(handle, &[ok_r, fail_r], 0.0, 0.0));
            pump_until(|| count_kind(27) == 1);
            let failed_root = EMITTED_DROPS.with(|v| {
                let json: Value = serde_json::from_str(&v.borrow()[1].text).unwrap();
                assert!(
                    json["error"]
                        .as_str()
                        .unwrap()
                        .contains("the source could not write")
                );
                assert!(json.get("paths").is_none());
                json["root"].as_str().unwrap().to_string()
            });

            // Escape outside destination rejected
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            let (esc_r, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("outside".to_string(), binary.clone())],
                failure: None,
                escape: true,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            assert!(receive_items(handle, &[esc_r], 0.0, 0.0));
            pump_until(|| count_kind(27) == 1);
            EMITTED_DROPS.with(|v| {
                let json: Value = serde_json::from_str(&v.borrow()[1].text).unwrap();
                assert!(
                    json["error"]
                        .as_str()
                        .unwrap()
                        .contains("outside its destination")
                );
            });

            // Empty items rejected
            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            assert!(!receive_items(handle, &[], 0.0, 0.0));
            EMITTED_DROPS.with(|v| assert!(v.borrow().is_empty()));

            // Detach while materializing ignores late writes and removes all temp roots
            let (slow_r, slow_arc) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("late".to_string(), binary.clone())],
                failure: None,
                escape: false,
                raise: false,
                hold: true,
                held: Mutex::new(None),
            });
            assert!(receive_items(handle, &[slow_r], 0.0, 0.0));
            assert_eq!(test_materializing_count(handle), 1);
            let dest_retained = Retained::retain(dest).unwrap();
            yore_file_receive_detach(handle);
            let superview: *mut AnyObject = msg_send![&*dest_retained, superview];
            assert!(superview.is_null());
            let reg_after: *mut AnyObject = msg_send![&*dest_retained, registeredDraggedTypes];
            let reg_count: usize = msg_send![reg_after, count];
            assert_eq!(reg_count, 0);
            assert!(!Path::new(&landed_root).exists());
            assert!(!Path::new(&raised_root).exists());
            assert!(!Path::new(&failed_root).exists());

            EMITTED_DROPS.with(|v| v.borrow_mut().clear());
            if let Some(resume) = slow_arc.held.lock().unwrap().take() {
                resume();
            }
            let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), mainRunLoop];
            let until: *mut AnyObject =
                msg_send![class!(NSDate), dateWithTimeIntervalSinceNow: 0.15f64];
            let _: () = msg_send![run_loop, runUntilDate: until];
            EMITTED_DROPS.with(|v| assert!(v.borrow().is_empty()));

            let (after_r, _) = make_stand_in(StandInData {
                files: vec![StandInEntry::File("after".to_string(), binary)],
                failure: None,
                escape: false,
                raise: false,
                hold: false,
                held: Mutex::new(None),
            });
            assert!(!receive_items(handle, &[after_r], 0.0, 0.0));

            let _ = fs::remove_dir_all(&tmp_dir);
            println!("FILE_RECEIVE_CLOSED");
        });
    }

    // -----------------------------------------------------------------------
    // 3. Menu bar
    // -----------------------------------------------------------------------
    thread_local! {
        static MENU_COMMANDS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    extern "C" fn record_menu_cmd(cmd: *const u8, len: usize, _ctx: *mut c_void) {
        let s =
            String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(cmd, len) }).into_owned();
        MENU_COMMANDS.with(|v| v.borrow_mut().push(s));
    }

    pub fn test_menu_bar() {
        autoreleasepool(|_| unsafe {
            let _: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            MENU_COMMANDS.with(|v| v.borrow_mut().clear());
            yore_menu_bar_set_callbacks(
                Some(record_menu_cmd),
                ptr::null_mut(),
                None,
                ptr::null_mut(),
            );

            // Reject invalid JSON
            assert_eq!(yore_menu_bar_apply(b"{}".as_ptr(), 2), 0);
            let err = CStr::from_ptr(yore_macos_last_error()).to_string_lossy();
            assert!(err.contains("no menus"));

            let desc = serde_json::json!({
                "appLabel": "YoreTest",
                "menus": [
                    {
                        "title": "File",
                        "items": [
                            { "id": "file.new", "label": "New", "shortcut": "mod+n", "enabled": true, "checked": false },
                            { "separator": true },
                            { "id": "file.disabled", "label": "Disabled", "enabled": false },
                            { "label": "Recent", "enabled": true, "children": [
                                { "id": "recent.a", "label": "Alpha", "enabled": true, "checked": true }
                            ]}
                        ]
                    },
                    {
                        "title": "Window",
                        "role": "window",
                        "items": [
                            { "id": "win.min", "label": "Minimize", "shortcut": "mod+m", "enabled": true }
                        ]
                    },
                    {
                        "title": "Help",
                        "role": "help",
                        "items": []
                    }
                ]
            });
            let bytes = serde_json::to_vec(&desc).unwrap();
            assert_eq!(yore_menu_bar_apply(bytes.as_ptr(), bytes.len()), 1);

            // Short buffer returns 3 with needed length
            let mut needed: u32 = 0;
            let mut tiny = [0u8; 4];
            assert_eq!(
                yore_menu_bar_snapshot(tiny.as_mut_ptr(), tiny.len(), &mut needed),
                3
            );
            assert!(needed > 4);

            let mut buf = vec![0u8; needed as usize];
            assert_eq!(
                yore_menu_bar_snapshot(buf.as_mut_ptr(), buf.len(), &mut needed),
                1
            );
            let snap_str = CStr::from_ptr(buf.as_ptr().cast()).to_str().unwrap();
            let snap: Value = serde_json::from_str(snap_str).unwrap();
            assert_eq!(snap["windowsMenu"].as_str(), Some("Window"));
            assert_eq!(snap["helpMenu"].as_str(), Some("Help"));
            assert_eq!(snap["services"].as_bool(), Some(true));
            let menus = snap["menus"].as_array().unwrap();
            assert_eq!(menus.len(), 4); // App + File + Window + Help
            assert_eq!(menus[0]["title"].as_str(), Some("YoreTest"));
            assert_eq!(menus[1]["title"].as_str(), Some("File"));
            // Window menu has Minimize, separator, Cycle Through Windows
            let win_items = menus[2]["items"].as_array().unwrap();
            assert_eq!(win_items.len(), 3);
            assert_eq!(
                win_items[2]["title"].as_str(),
                Some("Cycle Through Windows")
            );
            assert_eq!(win_items[2]["key"].as_str(), Some("`"));

            // Perform enabled item [1, 0] -> "file.new"
            let p1 = b"[1, 0]";
            assert_eq!(yore_menu_bar_perform_path(p1.as_ptr(), p1.len()), 1);
            // Perform disabled item [1, 2] -> 0
            let p2 = b"[1, 2]";
            assert_eq!(yore_menu_bar_perform_path(p2.as_ptr(), p2.len()), 0);
            // Perform submenu item [1, 3, 0] -> "recent.a"
            let p3 = b"[1, 3, 0]";
            assert_eq!(yore_menu_bar_perform_path(p3.as_ptr(), p3.len()), 1);

            MENU_COMMANDS.with(|v| {
                assert_eq!(
                    *v.borrow(),
                    vec!["file.new".to_string(), "recent.a".to_string()]
                );
            });

            // In-place update preserves trailing AppKit-owned item
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let main_menu: *mut AnyObject = msg_send![app, mainMenu];
            let file_top: *mut AnyObject = msg_send![main_menu, itemAtIndex: 1isize];
            let file_sub: *mut AnyObject = msg_send![file_top, submenu];
            let appkit_title = nsstring("AppKit Injected");
            let empty = nsstring("");
            let _: *mut AnyObject = msg_send![
                file_sub,
                addItemWithTitle: &*appkit_title,
                action: Option::<Sel>::None,
                keyEquivalent: &*empty
            ];
            let count_before: isize = msg_send![file_sub, numberOfItems];
            assert_eq!(yore_menu_bar_apply(bytes.as_ptr(), bytes.len()), 1);
            let count_after: isize = msg_send![file_sub, numberOfItems];
            assert_eq!(count_after, count_before);

            yore_menu_bar_set_callbacks(None, ptr::null_mut(), None, ptr::null_mut());
            println!("MENU_BAR_CLOSED");
        });
    }

    // -----------------------------------------------------------------------
    // 4. Printing (PDFKit + AppKit NSPrintOperation save-to-file)
    // -----------------------------------------------------------------------
    pub fn test_print() {
        autoreleasepool(|_| unsafe {
            let _: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let peer = yore_print_create(ptr::null_mut());
            assert_ne!(peer, 0);

            // Unreadable PDF fails cleanly
            let bad = b"not a pdf";
            let title = b"Doc";
            let dest = b"/tmp/unused.pdf";
            assert_eq!(
                yore_print_pdf(
                    peer,
                    bad.as_ptr(),
                    bad.len(),
                    title.as_ptr(),
                    title.len(),
                    0,
                    dest.as_ptr(),
                    dest.len()
                ),
                0
            );
            let fail = yore_print_failure(peer);
            assert!(!fail.is_null());
            assert!(
                CStr::from_ptr(fail)
                    .to_string_lossy()
                    .contains("not a readable PDF")
            );

            // Real welcome.pdf saved via NSPrintOperation
            let pdf_path =
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../documents/welcome.pdf");
            let pdf_bytes = fs::read(&pdf_path).expect("read documents/welcome.pdf");
            let dir = make_temp_dir("yore-rust-print");
            let out_pdf = dir.join("printed.pdf");
            let out_str = out_pdf.to_string_lossy();
            assert_eq!(
                yore_print_pdf(
                    peer,
                    pdf_bytes.as_ptr(),
                    pdf_bytes.len(),
                    title.as_ptr(),
                    title.len(),
                    0,
                    out_str.as_ptr(),
                    out_str.len()
                ),
                1
            );
            assert_eq!(yore_print_pending(peer), 0);
            assert_eq!(yore_print_completed(peer), 1);
            assert!(yore_print_failure(peer).is_null());
            let written = fs::read(&out_pdf).expect("printed pdf exists");
            assert!(written.starts_with(b"%PDF-"));

            yore_print_detach(peer);
            let _ = fs::remove_dir_all(&dir);
            println!("PRINT_CLOSED");
        });
    }

    // -----------------------------------------------------------------------
    // 5. File panels validation & Trash
    // -----------------------------------------------------------------------
    pub fn test_file_panels_and_trash() {
        autoreleasepool(|_| unsafe {
            assert_eq!(yore_file_panels_state(), -2);
            yore_file_panels_cancel();
            yore_file_panels_finish();

            // Invalid JSON
            assert_eq!(yore_file_panels_open(b"[]".as_ptr(), 2, ptr::null_mut()), 0);
            let fail = CStr::from_ptr(yore_file_panels_failure()).to_string_lossy();
            assert!(fail.contains("not a JSON object"));

            // Unknown mode
            let bad_mode = br#"{"mode":"bogus"}"#;
            assert_eq!(
                yore_file_panels_open(bad_mode.as_ptr(), bad_mode.len(), ptr::null_mut()),
                0
            );
            let fail = CStr::from_ptr(yore_file_panels_failure()).to_string_lossy();
            assert!(fail.contains("no known mode"));
            yore_file_panels_finish();

            // Move to Trash on a real temp file (and delete from Trash afterward)
            let dir = make_temp_dir("yore-rust-trash");
            let file = dir.join("trash-me.txt");
            fs::write(&file, b"bye").unwrap();
            let file_str = file.to_string_lossy();
            let mut out = vec![0u8; 4096];
            let len = yore_file_panels_trash(
                file_str.as_ptr(),
                file_str.len(),
                out.as_mut_ptr(),
                out.len(),
            );
            assert!(
                len > 0,
                "trash failed: {:?}",
                CStr::from_ptr(yore_macos_last_error())
            );
            let trashed_path = std::str::from_utf8(&out[..len as usize]).unwrap();
            assert!(!file.exists());
            assert!(Path::new(trashed_path).exists());
            let _ = fs::remove_file(trashed_path);

            // Non-existent path fails
            let missing = dir.join("nope");
            let missing_str = missing.to_string_lossy();
            assert_eq!(
                yore_file_panels_trash(
                    missing_str.as_ptr(),
                    missing_str.len(),
                    out.as_mut_ptr(),
                    out.len()
                ),
                -1
            );
            assert!(
                !CStr::from_ptr(yore_macos_last_error())
                    .to_bytes()
                    .is_empty()
            );

            let _ = fs::remove_dir_all(&dir);
            println!("FILE_PANELS_CLOSED");
        });
    }

    // -----------------------------------------------------------------------
    // 6. Accessibility tree + text accessibility integration
    // -----------------------------------------------------------------------
    type TextAxRecord = (u64, u64, i32, usize, usize, String);

    thread_local! {
        static AX_TREE_ACTIONS: RefCell<Vec<(i32, u64, u64)>> = const { RefCell::new(Vec::new()) };
        static TEXT_AX_ACTIONS: RefCell<Vec<TextAxRecord>> = const { RefCell::new(Vec::new()) };
    }

    extern "C" fn record_tree_action(kind: i32, root: u64, widget: u64, _ctx: *mut c_void) {
        AX_TREE_ACTIONS.with(|v| v.borrow_mut().push((kind, root, widget)));
    }

    extern "C" fn query_tree_frame(
        _root: f64,
        widget: f64,
        out: *mut f64,
        _ctx: *mut c_void,
    ) -> i32 {
        if widget as u64 == 11 {
            unsafe {
                *out.add(0) = 10.0;
                *out.add(1) = 20.0;
                *out.add(2) = 80.0;
                *out.add(3) = 30.0;
            }
            1
        } else {
            0
        }
    }

    extern "C" fn record_text_action(
        token: u64,
        revision: u64,
        kind: i32,
        start: usize,
        length: usize,
        text: *const u8,
        text_len: usize,
        _ctx: *mut c_void,
    ) {
        let s = if text.is_null() || text_len == 0 {
            String::new()
        } else {
            String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(text, text_len) })
                .into_owned()
        };
        TEXT_AX_ACTIONS.with(|v| {
            v.borrow_mut()
                .push((token, revision, kind, start, length, s))
        });
    }

    extern "C" fn query_text_geometry(
        kind: f64,
        _token: f64,
        _revision: f64,
        first: f64,
        second: f64,
        out: *mut f64,
        _ctx: *mut c_void,
    ) -> i32 {
        unsafe {
            if kind == 0.0 {
                // Range -> local rect
                *out.add(0) = first * 8.0;
                *out.add(1) = 10.0;
                *out.add(2) = (second - first) * 8.0;
                *out.add(3) = 16.0;
                1
            } else {
                // Local point -> range [1, 3)
                *out.add(0) = 1.0;
                *out.add(1) = 3.0;
                1
            }
        }
    }

    pub fn test_accessibility() {
        autoreleasepool(|_| unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            AX_TREE_ACTIONS.with(|v| v.borrow_mut().clear());
            TEXT_AX_ACTIONS.with(|v| v.borrow_mut().clear());

            let alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let win_raw: *mut AnyObject = msg_send![
                alloc,
                initWithContentRect: NSRect::new(100.0, 100.0, 400.0, 300.0),
                styleMask: 1usize,
                backing: 2usize,
                defer: Bool::YES
            ];
            let window = Retained::from_raw(win_raw).expect("NSWindow");
            let content: *mut AnyObject = msg_send![&*window, contentView];

            let text_ax = yore_text_ax_create(
                content.cast::<c_void>(),
                Some(record_text_action),
                ptr::null_mut(),
            );
            let ax_tree = yore_ax_tree_create(
                content.cast::<c_void>(),
                text_ax,
                Some(record_tree_action),
                ptr::null_mut(),
            );
            assert_ne!(text_ax, 0);
            assert_ne!(ax_tree, 0);

            yore_ax_tree_set_frame(ax_tree, Some(query_tree_frame), ptr::null_mut());
            assert_eq!(
                yore_text_ax_set_geometry(text_ax, Some(query_text_geometry), ptr::null_mut()),
                1
            );

            // Apply tree with window, button, checkbox, slider, focused editor
            let tree_json = serde_json::json!([{
                "root": 1,
                "nodes": [{
                    "id": 10,
                    "role": "window",
                    "name": "Demo",
                    "children": [
                        { "id": 11, "role": "button", "name": "OK", "children": [] },
                        { "id": 12, "role": "checkbox", "name": "Bold", "checked": true, "children": [] },
                        { "id": 13, "role": "slider", "name": "Zoom", "value": "50", "valueMin": 0, "valueMax": 100, "children": [] },
                        { "id": 14, "role": "textarea", "name": "Notes", "focused": true, "editor": true, "children": [] }
                    ]
                }]
            }]);
            let tree_bytes = serde_json::to_vec(&tree_json).unwrap();
            assert_eq!(
                yore_ax_tree_apply_json(ax_tree, tree_bytes.as_ptr(), tree_bytes.len()),
                1
            );

            // Inspect top-level children -> button press, focus, frame
            let top: *mut AnyObject = msg_send![content, accessibilityChildren];
            let top_count: usize = msg_send![top, count];
            assert_eq!(top_count, 1);
            let win_el: *mut AnyObject = msg_send![top, objectAtIndex: 0usize];
            let children: *mut AnyObject = msg_send![win_el, accessibilityChildren];
            let children_count: usize = msg_send![children, count];
            assert_eq!(children_count, 4);

            let btn: *mut AnyObject = msg_send![children, objectAtIndex: 0usize];
            assert_eq!(
                nsstring_to_string(msg_send![btn, accessibilityRole]),
                "AXButton"
            );
            assert_eq!(nsstring_to_string(msg_send![btn, accessibilityLabel]), "OK");
            let pressed: Bool = msg_send![btn, accessibilityPerformPress];
            assert!(pressed.as_bool());
            let _: () = msg_send![btn, setAccessibilityFocused: Bool::YES];
            let frame: NSRect = msg_send![btn, accessibilityFrame];
            assert_eq!(
                frame.size,
                NSSize {
                    width: 80.0,
                    height: 30.0
                }
            );

            let chk: *mut AnyObject = msg_send![children, objectAtIndex: 1usize];
            let chk_val: *mut AnyObject = msg_send![chk, accessibilityValue];
            let chk_bool: Bool = msg_send![chk_val, boolValue];
            assert!(chk_bool.as_bool());

            AX_TREE_ACTIONS.with(|v| {
                assert_eq!(*v.borrow(), vec![(0, 1, 11), (1, 1, 11)]);
            });

            // Now publish text accessibility snapshot: replaces editor slot & focuses in NSApp
            let text_snap = serde_json::json!({
                "token": 7,
                "revision": 3,
                "label": "Notes",
                "text": "abc\ndef",
                "anchor": 1,
                "focus": 3,
                "left": 5,
                "top": 5,
                "width": 200,
                "height": 80,
                "readOnly": false,
                "protected": false,
                "composing": false,
                "multiline": true,
                "selections": [[1, 3]],
                "lines": [[0, 4], [4, 7]]
            });
            let text_bytes = serde_json::to_vec(&text_snap).unwrap();
            assert_eq!(
                yore_text_ax_update_json(text_ax, text_bytes.as_ptr(), text_bytes.len()),
                1
            );

            let focused: *mut AnyObject = msg_send![app, accessibilityApplicationFocusedUIElement];
            assert!(!focused.is_null());
            assert_eq!(
                nsstring_to_string(msg_send![focused, accessibilityRole]),
                "AXTextArea"
            );
            assert_eq!(
                nsstring_to_string(msg_send![focused, accessibilityValue]),
                "abc\ndef"
            );
            assert_eq!(
                nsstring_to_string(msg_send![focused, accessibilitySelectedText]),
                "bc"
            );
            let line_idx: isize = msg_send![focused, accessibilityLineForIndex: 5isize];
            assert_eq!(line_idx, 1);
            let line_range: NSRange = msg_send![focused, accessibilityRangeForLine: 1isize];
            assert_eq!(line_range, NSRange::new(4, 3));
            let ins_line: isize = msg_send![focused, accessibilityInsertionPointLineNumber];
            assert_eq!(ins_line, 0);
            let range_frame: NSRect =
                msg_send![focused, accessibilityFrameForRange: NSRange::new(1, 2)];
            assert_eq!(
                range_frame.size,
                NSSize {
                    width: 16.0,
                    height: 16.0
                }
            );
            let hit_range: NSRange =
                msg_send![focused, accessibilityRangeForPosition: range_frame.origin];
            assert_eq!(hit_range, NSRange::new(1, 2));

            // Test AX setters enqueue actions 1, 2, 3
            let _: () = msg_send![focused, setAccessibilitySelectedTextRange: NSRange::new(0, 2)];
            let rep = nsstring("XY");
            let _: () = msg_send![focused, setAccessibilitySelectedText: &*rep];
            let val: *mut AnyObject =
                msg_send![class!(NSValue), valueWithRange: NSRange::new(4, 3)];
            let arr: *mut AnyObject = msg_send![class!(NSArray), arrayWithObject: val];
            let _: () = msg_send![focused, setAccessibilitySelectedTextRanges: arr];

            TEXT_AX_ACTIONS.with(|v| {
                let actions = v.borrow();
                assert_eq!(actions.len(), 3);
                assert_eq!(actions[0], (7, 3, 1, 0, 2, String::new()));
                assert_eq!(actions[1], (7, 3, 2, 1, 2, "XY".to_string()));
                assert_eq!(actions[2].2, 3);
                assert!(actions[2].5.contains("\"anchor\":4"));
                assert!(actions[2].5.contains("\"focus\":7"));
            });

            // Detach cleans up focus & callbacks
            yore_ax_tree_detach(ax_tree);
            yore_text_ax_detach(text_ax);
            let focused_after: *mut AnyObject =
                msg_send![app, accessibilityApplicationFocusedUIElement];
            assert!(focused_after.is_null());
            println!("ACCESSIBILITY_CLOSED");
        });
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    {
        let args: Vec<String> = std::env::args()
            .skip(1)
            .filter(|a| !a.starts_with('-'))
            .collect();
        let run_all = args.is_empty();
        let wants = |name: &str| run_all || args.iter().any(|a| name.contains(a.as_str()));

        if wants("file_promise") {
            macos_tests::test_file_promise();
        }
        if wants("file_receive") {
            macos_tests::test_file_receive();
        }
        if wants("menu_bar") {
            macos_tests::test_menu_bar();
        }
        if wants("print") {
            macos_tests::test_print();
        }
        if wants("file_panels") {
            macos_tests::test_file_panels_and_trash();
        }
        if wants("accessibility") {
            macos_tests::test_accessibility();
        }
    }
}
