//! Independent AppKit destination for OS file-promise drag acceptance tests.
//!
//! Replaces `scripts/native/file-drag-receiver.test.mm`.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("yore-file-drag-receiver requires macOS");
    std::process::exit(1);
}

#[cfg(target_os = "macos")]
fn main() {
    macos::run();
}

#[cfg(target_os = "macos")]
mod macos {
    use std::io::{self, Write};
    use std::ptr;
    use std::sync::{LazyLock, OnceLock};

    use block2::RcBlock;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, Sel};
    use objc2::{class, msg_send, sel};

    use yore_native::probes::{NSRect, nsstring, nsstring_to_string};

    const NS_APPLICATION_ACTIVATION_POLICY_ACCESSORY: isize = 1;
    const NS_WINDOW_STYLE_MASK_TITLED: usize = 1 << 0;
    const NS_BACKING_STORE_BUFFERED: usize = 2;
    const NS_FLOATING_WINDOW_LEVEL: isize = 3;
    const NS_DRAG_OPERATION_COPY: usize = 1;
    const NS_UTF8_STRING_ENCODING: usize = 4;

    static DESTINATION: OnceLock<String> = OnceLock::new();

    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {
        fn NSRectFill(rect: NSRect);
    }

    static RECEIVER_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
        let mut builder = ClassBuilder::new(c"YoreDropTestReceiver", class!(NSView))
            .expect("YoreDropTestReceiver class registration");
        if let Some(proto) = AnyProtocol::get(c"NSDraggingDestination") {
            builder.add_protocol(proto);
        }
        unsafe {
            builder.add_method(
                sel!(initWithFrame:),
                receiver_init_with_frame
                    as extern "C" fn(*mut AnyObject, Sel, NSRect) -> *mut AnyObject,
            );
            builder.add_method(
                sel!(drawRect:),
                receiver_draw_rect as extern "C" fn(*const AnyObject, Sel, NSRect),
            );
            builder.add_method(
                sel!(draggingEntered:),
                receiver_dragging_entered
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> usize,
            );
            builder.add_method(
                sel!(draggingUpdated:),
                receiver_dragging_updated
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> usize,
            );
            builder.add_method(
                sel!(prepareForDragOperation:),
                receiver_prepare_for_drag
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
            );
            builder.add_method(
                sel!(performDragOperation:),
                receiver_perform_drag
                    as extern "C" fn(*const AnyObject, Sel, *mut AnyObject) -> Bool,
            );
        }
        builder.register()
    });

    extern "C" fn receiver_init_with_frame(
        this: *mut AnyObject,
        _sel: Sel,
        frame: NSRect,
    ) -> *mut AnyObject {
        unsafe {
            let this: *mut AnyObject = msg_send![super(this, class!(NSView)), initWithFrame: frame];
            if !this.is_null() {
                let types: *mut AnyObject =
                    msg_send![class!(NSFilePromiseReceiver), readableDraggedTypes];
                let _: () = msg_send![this, registerForDraggedTypes: types];
            }
            this
        }
    }

    extern "C" fn receiver_draw_rect(_this: *const AnyObject, _sel: Sel, rect: NSRect) {
        unsafe {
            let blue: *mut AnyObject = msg_send![class!(NSColor), blueColor];
            let _: () = msg_send![blue, setFill];
            NSRectFill(rect);
        }
    }

    extern "C" fn receiver_dragging_entered(
        _this: *const AnyObject,
        _sel: Sel,
        _sender: *mut AnyObject,
    ) -> usize {
        eprintln!("ENTER");
        NS_DRAG_OPERATION_COPY
    }

    extern "C" fn receiver_dragging_updated(
        _this: *const AnyObject,
        _sel: Sel,
        _sender: *mut AnyObject,
    ) -> usize {
        NS_DRAG_OPERATION_COPY
    }

    extern "C" fn receiver_prepare_for_drag(
        _this: *const AnyObject,
        _sel: Sel,
        _sender: *mut AnyObject,
    ) -> Bool {
        Bool::YES
    }

    extern "C" fn receiver_perform_drag(
        _this: *const AnyObject,
        _sel: Sel,
        sender: *mut AnyObject,
    ) -> Bool {
        unsafe {
            let pb: *mut AnyObject = msg_send![sender, draggingPasteboard];
            let classes: *mut AnyObject =
                msg_send![class!(NSArray), arrayWithObject: class!(NSFilePromiseReceiver)];
            let receivers: *mut AnyObject = msg_send![
                pb,
                readObjectsForClasses: classes,
                options: ptr::null_mut::<AnyObject>()
            ];
            let count: usize = if receivers.is_null() {
                0
            } else {
                msg_send![receivers, count]
            };
            eprintln!("DROP {count}");
            let dest = DESTINATION.get().expect("destination initialized");
            let dest_ns = nsstring(dest);
            let dest_url: *mut AnyObject = msg_send![
                class!(NSURL),
                fileURLWithPath: &*dest_ns,
                isDirectory: Bool::YES
            ];
            let empty_dict: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
            let main_queue: *mut AnyObject = msg_send![class!(NSOperationQueue), mainQueue];
            for i in 0..count {
                let receiver: *mut AnyObject = msg_send![receivers, objectAtIndex: i];
                let dest_for_block = dest.clone();
                let reader =
                    RcBlock::new(move |url: *mut AnyObject, error: *mut AnyObject| -> () {
                        let url_path = if url.is_null() {
                            "(null)".to_string()
                        } else {
                            let p: *mut AnyObject = msg_send![url, path];
                            nsstring_to_string(p).unwrap_or_else(|| "(null)".to_string())
                        };
                        let err_desc = if error.is_null() {
                            "(null)".to_string()
                        } else {
                            let d: *mut AnyObject = msg_send![error, localizedDescription];
                            nsstring_to_string(d).unwrap_or_else(|| "(null)".to_string())
                        };
                        eprintln!("FILE {url_path} ERROR {err_desc}");
                        if error.is_null() {
                            let receipt = format!("{dest_for_block}/receipt");
                            let receipt_ns = nsstring(&receipt);
                            let done_ns = nsstring("done");
                            let _: Bool = msg_send![
                                &*done_ns,
                                writeToFile: &*receipt_ns,
                                atomically: Bool::YES,
                                encoding: NS_UTF8_STRING_ENCODING,
                                error: ptr::null_mut::<*mut AnyObject>()
                            ];
                        }
                        // Completion is the terminal event for this independent test receiver.
                        // Stopping NSApp here can leave its run loop parked after the receipt.
                        std::process::exit(0);
                    });
                let _: () = msg_send![
                    receiver,
                    receivePromisedFilesAtDestination: dest_url,
                    options: empty_dict,
                    operationQueue: main_queue,
                    reader: &*reader
                ];
            }
            Bool::new(count > 0)
        }
    }

    pub fn run() {
        let mut args = std::env::args().skip(1);
        let Some(destination) = args.next() else {
            eprintln!("Usage: yore-file-drag-receiver <destination-dir>");
            std::process::exit(2);
        };
        let _ = DESTINATION.set(destination);

        autoreleasepool(|_| unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: Bool =
                msg_send![app, setActivationPolicy: NS_APPLICATION_ACTIVATION_POLICY_ACCESSORY];

            let win_alloc: *mut AnyObject = msg_send![class!(NSWindow), alloc];
            let window_raw: *mut AnyObject = msg_send![
                win_alloc,
                initWithContentRect: NSRect::new(20.0, 100.0, 260.0, 260.0),
                styleMask: NS_WINDOW_STYLE_MASK_TITLED,
                backing: NS_BACKING_STORE_BUFFERED,
                defer: Bool::NO
            ];
            let window = Retained::from_raw(window_raw).expect("NSWindow");
            let _: () = msg_send![&*window, setReleasedWhenClosed: Bool::NO];
            let title = nsstring("Yore drop test receiver");
            let _: () = msg_send![&*window, setTitle: &*title];

            let view_alloc: *mut AnyObject = msg_send![*RECEIVER_CLASS, alloc];
            let view_raw: *mut AnyObject =
                msg_send![view_alloc, initWithFrame: NSRect::new(0.0, 0.0, 260.0, 260.0)];
            let view = Retained::from_raw(view_raw).expect("YoreDropTestReceiver");
            let _: () = msg_send![&*window, setContentView: &*view];
            let _: () = msg_send![&*window, setLevel: NS_FLOATING_WINDOW_LEVEL];
            let _: () = msg_send![&*window, orderFrontRegardless];
            let _: () = msg_send![app, finishLaunching];

            println!("READY");
            let _ = io::stdout().flush();

            let _: () = msg_send![app, run];
            let _: () = msg_send![&*window, close];
        });
    }
}
