//! Signed, sandboxed AppKit drop receiver probe wrapping Yore's production `file_receive` peer.
//!
//! Replaces `scripts/native/file-grant-sandbox.mm`.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("yore-file-grant-sandbox requires macOS");
    std::process::exit(1);
}

#[cfg(target_os = "macos")]
fn main() {
    macos::run();
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::fs;
    use std::io::{self, Write};
    use std::ptr;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{LazyLock, Mutex, OnceLock};

    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};
    use serde_json::Value;

    use yore_native::macos::file_receive::{yore_file_receive_create, yore_file_receive_detach};
    use yore_native::probes::{NSRect, SendRetained, nsstring, nsstring_to_string};

    const NS_APPLICATION_ACTIVATION_POLICY_REGULAR: isize = 0;
    const NS_WINDOW_STYLE_MASK_TITLED: usize = 1 << 0;
    const NS_WINDOW_STYLE_MASK_CLOSABLE: usize = 1 << 1;
    const NS_WINDOW_STYLE_MASK_RESIZABLE: usize = 1 << 3;
    const NS_BACKING_STORE_BUFFERED: usize = 2;

    static SOURCE_PATH: OnceLock<String> = OnceLock::new();
    static DESTINATION_HANDLE: AtomicU32 = AtomicU32::new(0);
    static WINDOW_HOLD: Mutex<Option<SendRetained>> = Mutex::new(None);

    extern "C" fn on_drop_emit(
        kind: i32,
        x: f64,
        y: f64,
        token: u64,
        text: *const u8,
        text_len: usize,
        _ctx: *mut c_void,
    ) {
        autoreleasepool(|_| {
            if kind == 13 || kind == 16 || kind == 26 {
                println!("EVENT kind={kind} x={x:.1} y={y:.1} token={token}");
            }
            if kind == 27 && !text.is_null() && text_len > 0 {
                let slice = unsafe { std::slice::from_raw_parts(text, text_len) };
                let json = std::str::from_utf8(slice).unwrap_or("null");
                println!("RESULT {json}");
                if let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(slice)
                    && let Some(Value::Array(paths)) = map.get("paths")
                {
                    const EXPECTED: &[u8] = &[0, 1, 255, 128, 0];
                    for entry in paths {
                        let Some(path) = entry.as_str() else {
                            continue;
                        };
                        let bytes = fs::read(path).unwrap_or_default();
                        let exact = i32::from(bytes.as_slice() == EXPECTED);
                        let name = unsafe {
                            let path_ns = nsstring(path);
                            let last: *mut AnyObject = msg_send![&*path_ns, lastPathComponent];
                            let precomposed: *mut AnyObject =
                                msg_send![last, precomposedStringWithCanonicalMapping];
                            nsstring_to_string(precomposed).unwrap_or_default()
                        };
                        println!("COPIED name={name} size={} exact={exact}", bytes.len());
                    }
                }
                let source = SOURCE_PATH.get().expect("source path");
                let readable_after = i32::from(fs::read(source).is_ok());
                println!("SOURCE_READABLE_AFTER {readable_after}");
            }
            let _ = io::stdout().flush();
        });
    }

    static DELEGATE_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut builder = ClassBuilder::new(c"YoreSandboxProbeDelegate", class!(NSObject))
            .expect("YoreSandboxProbeDelegate class registration");
        if let Some(proto) = AnyProtocol::get(c"NSApplicationDelegate") {
            builder.add_protocol(proto);
        }
        if let Some(proto) = AnyProtocol::get(c"NSWindowDelegate") {
            builder.add_protocol(proto);
        }
        unsafe {
            builder.add_method(
                sel!(applicationDidFinishLaunching:),
                app_did_finish_launching as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
            );
            builder.add_method(
                sel!(windowWillClose:),
                window_will_close as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
            );
        }
        builder.register()
    });

    extern "C" fn app_did_finish_launching(this: *mut AnyObject, _sel: Sel, _note: *mut AnyObject) {
        autoreleasepool(|_| unsafe {
            let win_alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let style = NS_WINDOW_STYLE_MASK_TITLED
                | NS_WINDOW_STYLE_MASK_CLOSABLE
                | NS_WINDOW_STYLE_MASK_RESIZABLE;
            let win_raw: *mut AnyObject = msg_send![
                win_alloc,
                initWithContentRect: NSRect::new(650.0, 220.0, 540.0, 420.0),
                styleMask: style,
                backing: NS_BACKING_STORE_BUFFERED,
                defer: Bool::NO
            ];
            let window = Retained::from_raw(win_raw).expect("NSWindow");
            let title = nsstring("Yore Sandbox Grant Probe");
            let _: () = msg_send![&*window, setTitle: &*title];
            let _: () = msg_send![&*window, setDelegate: this];

            let content: *mut AnyObject = msg_send![&*window, contentView];
            let handle = yore_file_receive_create(
                content.cast::<c_void>(),
                Some(on_drop_emit),
                ptr::null_mut(),
            );
            DESTINATION_HANDLE.store(handle, Ordering::SeqCst);

            let _: () = msg_send![&*window, makeKeyAndOrderFront: ptr::null_mut::<AnyObject>()];
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, activateIgnoringOtherApps: Bool::YES];

            *WINDOW_HOLD.lock().unwrap_or_else(|e| e.into_inner()) = Some(SendRetained(window));

            let source = SOURCE_PATH.get().expect("source path");
            let readable_before = i32::from(fs::read(source).is_ok());
            println!("SOURCE_READABLE_BEFORE {readable_before}");
            println!("SANDBOX_READY pid={}", std::process::id());
            let _ = io::stdout().flush();

            if readable_before != 0 {
                eprintln!(
                    "Fixture source was readable without a Finder grant; choose a source outside the app container."
                );
                std::process::exit(3);
            }
        });
    }

    extern "C" fn window_will_close(_this: *mut AnyObject, _sel: Sel, _note: *mut AnyObject) {
        let handle = DESTINATION_HANDLE.swap(0, Ordering::SeqCst);
        if handle != 0 {
            yore_file_receive_detach(handle);
        }
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, terminate: ptr::null_mut::<AnyObject>()];
        }
    }

    pub fn run() {
        let args: Vec<String> = std::env::args().collect();
        if args.len() != 2 {
            std::process::exit(2);
        }
        let _ = SOURCE_PATH.set(args[1].clone());

        autoreleasepool(|_| unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: Bool =
                msg_send![app, setActivationPolicy: NS_APPLICATION_ACTIVATION_POLICY_REGULAR];
            let delegate_raw: *mut AnyObject = msg_send![*DELEGATE_CLASS, new];
            let delegate = Retained::from_raw(delegate_raw).expect("YoreSandboxProbeDelegate");
            let _: () = msg_send![app, setDelegate: &*delegate];
            let _: () = msg_send![app, run];
        });
    }
}
