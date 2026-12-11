//! Independent AppKit source of NSFilePromiseProvider drags for inbound promise tests.
//!
//! Replaces `scripts/native/file-promise-source.test.mm`.
//! Modes: `files` (binary + empty file), `folder`, `failure`, `cancel`.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("yore-file-promise-source requires macOS");
    std::process::exit(1);
}

#[cfg(target_os = "macos")]
fn main() {
    macos::run();
}

#[cfg(target_os = "macos")]
mod macos {
    use std::collections::HashSet;
    use std::ffi::c_void;
    use std::io::{self, Write};
    use std::panic::{AssertUnwindSafe, catch_unwind};
    use std::path::Path;
    use std::ptr;
    use std::sync::{LazyLock, Mutex, OnceLock};

    use block2::DynBlock;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};

    use yore_native::probes::{
        NSPoint, NSRect, SendRetained, nsdata, nsstring, nsstring_to_string,
    };

    const NS_APPLICATION_ACTIVATION_POLICY_ACCESSORY: isize = 1;
    const NS_WINDOW_STYLE_MASK_TITLED: usize = 1 << 0;
    const NS_BACKING_STORE_BUFFERED: usize = 2;
    const NS_FLOATING_WINDOW_LEVEL: isize = 3;
    const NS_DRAG_OPERATION_NONE: usize = 0;
    const NS_DRAG_OPERATION_COPY: usize = 1;
    const NS_DATA_WRITING_WITHOUT_OVERWRITING: usize = 1 << 1;

    const DISPATCH_TIME_NOW: u64 = 0;
    const NSEC_PER_MSEC: i64 = 1_000_000;
    const NSEC_PER_SEC: i64 = 1_000_000_000;

    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {
        static NSLocalizedDescriptionKey: *mut AnyObject;
        fn NSRectFill(rect: NSRect);
    }

    unsafe extern "C" {
        static _dispatch_main_q: c_void;
        fn dispatch_async_f(
            queue: *mut c_void,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
        fn dispatch_time(when: u64, delta: i64) -> u64;
        fn dispatch_after_f(
            when: u64,
            queue: *mut c_void,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
    }

    fn dispatch_main_async<F: FnOnce() + Send + 'static>(f: F) {
        extern "C" fn trampoline<F: FnOnce()>(ctx: *mut c_void) {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                let boxed: Box<F> = unsafe { Box::from_raw(ctx.cast::<F>()) };
                boxed();
            }));
        }
        let ptr = Box::into_raw(Box::new(f)).cast::<c_void>();
        unsafe {
            dispatch_async_f(
                ptr::addr_of!(_dispatch_main_q) as *mut c_void,
                ptr,
                trampoline::<F>,
            );
        }
    }

    fn dispatch_main_after_ns<F: FnOnce() + Send + 'static>(delta_ns: i64, f: F) {
        extern "C" fn trampoline<F: FnOnce()>(ctx: *mut c_void) {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                let boxed: Box<F> = unsafe { Box::from_raw(ctx.cast::<F>()) };
                boxed();
            }));
        }
        let ptr = Box::into_raw(Box::new(f)).cast::<c_void>();
        unsafe {
            let when = dispatch_time(DISPATCH_TIME_NOW, delta_ns);
            dispatch_after_f(
                when,
                ptr::addr_of!(_dispatch_main_q) as *mut c_void,
                ptr,
                trampoline::<F>,
            );
        }
    }

    struct PromiseSpec {
        name: String,
        data: Option<Vec<u8>>, // None => folder containing "inner.bin"
    }

    struct RunState {
        expected_writes: i32,
        writes: i32,
        ended: bool,
        finishing: bool,
        started: bool,
        destination_roots: HashSet<String>,
        delegates: Vec<SendRetained>,
    }

    static MODE: OnceLock<String> = OnceLock::new();
    static PROMISES: OnceLock<Vec<PromiseSpec>> = OnceLock::new();
    static STATE: LazyLock<Mutex<RunState>> = LazyLock::new(|| {
        Mutex::new(RunState {
            expected_writes: 0,
            writes: 0,
            ended: false,
            finishing: false,
            started: false,
            destination_roots: HashSet::new(),
            delegates: Vec::new(),
        })
    });

    fn finish_after_receive() {
        let any_exists = {
            let state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            state
                .destination_roots
                .iter()
                .any(|root| Path::new(root).exists())
        };
        if any_exists {
            dispatch_main_after_ns(50 * NSEC_PER_MSEC, finish_after_receive);
            return;
        }
        std::process::exit(0);
    }

    fn finish_if_done() {
        let should_finish = {
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            if state.ended && state.writes >= state.expected_writes && !state.finishing {
                state.finishing = true;
                Some(state.writes)
            } else {
                None
            }
        };
        if let Some(writes) = should_finish {
            println!("SOURCE_DONE {writes}");
            let _ = io::stdout().flush();
            finish_after_receive();
        }
    }

    static PROMISE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut builder = ClassBuilder::new(c"YoreTestPromiseDelegate", class!(NSObject))
            .expect("YoreTestPromiseDelegate class registration");
        if let Some(proto) = AnyProtocol::get(c"NSFilePromiseProviderDelegate") {
            builder.add_protocol(proto);
        }
        builder.add_ivar::<usize>(c"_yore_index");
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
        }
        builder.register()
    });

    unsafe fn promise_index(this: *const AnyObject) -> usize {
        let ivar = (*PROMISE_CLASS)
            .instance_variable(c"_yore_index")
            .expect("_yore_index ivar");
        unsafe { *ivar.load_ptr::<usize>(&*this) }
    }

    extern "C" fn promise_file_name(
        this: *const AnyObject,
        _sel: Sel,
        _provider: *mut AnyObject,
        _file_type: *mut AnyObject,
    ) -> *mut AnyObject {
        autoreleasepool(|_| unsafe {
            let idx = promise_index(this);
            let spec = &PROMISES.get().expect("promises")[idx];
            let s = nsstring(&spec.name);
            Retained::autorelease_return(s)
        })
    }

    extern "C" fn promise_write_to_url(
        this: *const AnyObject,
        _sel: Sel,
        _provider: *mut AnyObject,
        url: *mut AnyObject,
        done: *mut DynBlock<dyn Fn(*mut AnyObject)>,
    ) {
        autoreleasepool(|_| unsafe {
            let idx = promise_index(this);
            let spec = &PROMISES.get().expect("promises")[idx];
            let mode = MODE.get().expect("mode");
            let mut error: *mut AnyObject = ptr::null_mut();

            if mode == "failure" {
                let domain = nsstring("Source");
                let msg = nsstring("the source could not write");
                let user_info: *mut AnyObject = msg_send![
                    class!(NSDictionary),
                    dictionaryWithObject: &*msg,
                    forKey: NSLocalizedDescriptionKey
                ];
                error = msg_send![
                    class!(NSError),
                    errorWithDomain: &*domain,
                    code: 1isize,
                    userInfo: user_info
                ];
            } else if let Some(bytes) = &spec.data {
                let data = nsdata(bytes);
                let _: Bool = msg_send![
                    &*data,
                    writeToURL: url,
                    options: NS_DATA_WRITING_WITHOUT_OVERWRITING,
                    error: &mut error
                ];
            } else {
                let fm: *mut AnyObject = msg_send![class!(NSFileManager), defaultManager];
                let created: Bool = msg_send![
                    fm,
                    createDirectoryAtURL: url,
                    withIntermediateDirectories: Bool::NO,
                    attributes: ptr::null_mut::<AnyObject>(),
                    error: &mut error
                ];
                if created.as_bool() {
                    let inner_name = nsstring("inner.bin");
                    let inner_url: *mut AnyObject =
                        msg_send![url, URLByAppendingPathComponent: &*inner_name];
                    let inner_data = nsdata(&[9, 8, 7]);
                    let _: Bool = msg_send![
                        &*inner_data,
                        writeToURL: inner_url,
                        options: NS_DATA_WRITING_WITHOUT_OVERWRITING,
                        error: &mut error
                    ];
                }
            }

            let url_path_obj: *mut AnyObject = msg_send![url, path];
            let url_path = nsstring_to_string(url_path_obj).unwrap_or_default();
            let err_str = if error.is_null() {
                "ok".to_string()
            } else {
                let desc: *mut AnyObject = msg_send![error, localizedDescription];
                nsstring_to_string(desc).unwrap_or_else(|| "error".to_string())
            };
            eprintln!("SOURCE_WRITE {url_path} {err_str}");

            if !done.is_null() {
                (*done).call((error,));
            }

            let parent1: *mut AnyObject = msg_send![url, URLByDeletingLastPathComponent];
            let parent2: *mut AnyObject = msg_send![parent1, URLByDeletingLastPathComponent];
            let root_path_obj: *mut AnyObject = msg_send![parent2, path];
            let root_path = nsstring_to_string(root_path_obj).unwrap_or_default();

            dispatch_main_async(move || {
                {
                    let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
                    if !root_path.is_empty() {
                        state.destination_roots.insert(root_path);
                    }
                    state.writes += 1;
                }
                finish_if_done();
            });
        });
    }

    static SOURCE_VIEW_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut builder = ClassBuilder::new(c"YoreTestPromiseSourceView", class!(NSView))
            .expect("YoreTestPromiseSourceView class registration");
        if let Some(proto) = AnyProtocol::get(c"NSDraggingSource") {
            builder.add_protocol(proto);
        }
        unsafe {
            builder.add_method(
                sel!(drawRect:),
                source_draw_rect as extern "C" fn(*const AnyObject, Sel, NSRect),
            );
            builder.add_method(
                sel!(acceptsFirstMouse:),
                source_accepts_first_mouse
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
            );
            builder.add_method(
                sel!(mouseDown:),
                source_mouse_down as extern "C" fn(*const AnyObject, Sel, *mut AnyObject),
            );
            builder.add_method(
                sel!(mouseDragged:),
                source_mouse_dragged as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
            );
            builder.add_method(
                sel!(draggingSession:sourceOperationMaskForDraggingContext:),
                source_drag_mask
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, isize) -> usize,
            );
            builder.add_method(
                sel!(draggingSession:endedAtPoint:operation:),
                source_drag_ended
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject, NSPoint, usize),
            );
        }
        builder.register()
    });

    extern "C" fn source_draw_rect(_this: *const AnyObject, _sel: Sel, rect: NSRect) {
        unsafe {
            let orange: *mut AnyObject = msg_send![class!(NSColor), orangeColor];
            let _: () = msg_send![orange, setFill];
            NSRectFill(rect);
        }
    }

    extern "C" fn source_accepts_first_mouse(
        _this: *const AnyObject,
        _sel: Sel,
        _event: *mut AnyObject,
    ) -> Bool {
        Bool::YES
    }

    extern "C" fn source_mouse_down(_this: *const AnyObject, _sel: Sel, _event: *mut AnyObject) {
        eprintln!("SOURCE_DOWN");
    }

    extern "C" fn source_mouse_dragged(this: *mut AnyObject, _sel: Sel, event: *mut AnyObject) {
        {
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            if state.started {
                return;
            }
            state.started = true;
        }
        autoreleasepool(|_| unsafe {
            let items: *mut AnyObject = msg_send![class!(NSMutableArray), array];
            let loc: NSPoint = msg_send![event, locationInWindow];
            let point: NSPoint =
                msg_send![this, convertPoint: loc, fromView: ptr::null_mut::<AnyObject>()];
            let specs = PROMISES.get().expect("promises");
            let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let fake_path = nsstring("/nonexistent-promise");
            let icon: *mut AnyObject = msg_send![workspace, iconForFile: &*fake_path];

            let delegate_ptrs: Vec<*mut AnyObject> = {
                let state = STATE.lock().unwrap_or_else(|e| e.into_inner());
                state
                    .delegates
                    .iter()
                    .map(|d| &*d.0 as *const AnyObject as *mut AnyObject)
                    .collect()
            };

            for (idx, spec) in specs.iter().enumerate() {
                let file_type = nsstring(if spec.data.is_some() {
                    "public.data"
                } else {
                    "public.folder"
                });
                let prov_alloc: *mut AnyObject = msg_send![class!(NSFilePromiseProvider), alloc];
                let prov_raw: *mut AnyObject = msg_send![
                    prov_alloc,
                    initWithFileType: &*file_type,
                    delegate: delegate_ptrs[idx]
                ];
                let provider = Retained::from_raw(prov_raw).expect("NSFilePromiseProvider");

                let item_alloc: *mut AnyObject = msg_send![class!(NSDraggingItem), alloc];
                let item_raw: *mut AnyObject =
                    msg_send![item_alloc, initWithPasteboardWriter: &*provider];
                let item = Retained::from_raw(item_raw).expect("NSDraggingItem");

                let _: () = msg_send![
                    &*item,
                    setDraggingFrame: NSRect::new(point.x, point.y, 32.0, 32.0),
                    contents: icon
                ];
                let _: () = msg_send![items, addObject: &*item];
            }

            let count: usize = msg_send![items, count];
            eprintln!("SOURCE_DRAG {count}");
            let _: *mut AnyObject = msg_send![
                this,
                beginDraggingSessionWithItems: items,
                event: event,
                source: this
            ];
        });
    }

    extern "C" fn source_drag_mask(
        _this: *const AnyObject,
        _sel: Sel,
        _session: *mut AnyObject,
        _context: isize,
    ) -> usize {
        NS_DRAG_OPERATION_COPY
    }

    extern "C" fn source_drag_ended(
        _this: *const AnyObject,
        _sel: Sel,
        _session: *mut AnyObject,
        _point: NSPoint,
        operation: usize,
    ) {
        eprintln!("SOURCE_END operation={operation}");
        {
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            state.ended = true;
            if operation == NS_DRAG_OPERATION_NONE {
                state.expected_writes = 0;
            }
        }
        finish_if_done();
    }

    pub fn run() {
        let mut args = std::env::args().skip(1);
        let Some(mode) = args.next() else {
            eprintln!("Usage: yore-file-promise-source <files|folder|failure|cancel>");
            std::process::exit(2);
        };
        let specs = if mode == "folder" {
            vec![PromiseSpec {
                name: "Promised Folder".to_string(),
                data: None,
            }]
        } else {
            vec![
                PromiseSpec {
                    name: "promised-é.bin".to_string(),
                    data: Some(vec![0, 255, 17]),
                },
                PromiseSpec {
                    name: "empty.txt".to_string(),
                    data: Some(Vec::new()),
                },
            ]
        };
        let expected = specs.len() as i32;
        let _ = MODE.set(mode);
        let _ = PROMISES.set(specs);

        autoreleasepool(|_| unsafe {
            let mut delegates = Vec::with_capacity(expected as usize);
            let ivar = (*PROMISE_CLASS)
                .instance_variable(c"_yore_index")
                .expect("_yore_index ivar");
            for idx in 0..(expected as usize) {
                let raw: *mut AnyObject = msg_send![*PROMISE_CLASS, new];
                let obj = Retained::from_raw(raw).expect("YoreTestPromiseDelegate");
                *ivar.load_ptr::<usize>(&obj) = idx;
                delegates.push(SendRetained(obj));
            }
            {
                let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
                state.expected_writes = expected;
                state.delegates = delegates;
            }

            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: Bool =
                msg_send![app, setActivationPolicy: NS_APPLICATION_ACTIVATION_POLICY_ACCESSORY];

            let source_alloc: *mut AnyObject = msg_send![*SOURCE_VIEW_CLASS, alloc];
            let source_raw: *mut AnyObject =
                msg_send![source_alloc, initWithFrame: NSRect::new(0.0, 0.0, 260.0, 260.0)];
            let source = Retained::from_raw(source_raw).expect("YoreTestPromiseSourceView");

            let win_alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let win_raw: *mut AnyObject = msg_send![
                win_alloc,
                initWithContentRect: NSRect::new(20.0, 100.0, 260.0, 260.0),
                styleMask: NS_WINDOW_STYLE_MASK_TITLED,
                backing: NS_BACKING_STORE_BUFFERED,
                defer: Bool::NO
            ];
            let window = Retained::from_raw(win_raw).expect("NSWindow");
            let _: () = msg_send![&*window, setReleasedWhenClosed: Bool::NO];
            let title = nsstring("Yore promise test source");
            let _: () = msg_send![&*window, setTitle: &*title];
            let _: () = msg_send![&*window, setContentView: &*source];
            let _: () = msg_send![&*window, setLevel: NS_FLOATING_WINDOW_LEVEL];
            let _: () = msg_send![&*window, orderFrontRegardless];
            let _: () = msg_send![app, finishLaunching];
            let _: () = msg_send![app, activateIgnoringOtherApps: Bool::YES];
            let _: () = msg_send![&*window, makeKeyWindow];

            dispatch_main_after_ns(30 * NSEC_PER_SEC, || {
                let state = STATE.lock().unwrap_or_else(|e| e.into_inner());
                eprintln!(
                    "SOURCE_TIMEOUT ended={} writes={}",
                    i32::from(state.ended),
                    state.writes
                );
                std::process::exit(3);
            });

            println!("READY");
            let _ = io::stdout().flush();

            let _: () = msg_send![app, run];
        });
    }
}
