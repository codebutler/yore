//! Main-thread macOS AppKit integration tests for all migrated Rust probes (`feature = "probes"`).
//!
//! Runs with `harness = false` so `main()` executes on the OS main thread.

#[cfg(target_os = "macos")]
mod macos_probe_tests {
    use std::ffi::{c_char, c_void};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use serde_json::Value;

    use yore_native::macos::accessibility_tree::{
        yore_ax_tree_apply_json, yore_ax_tree_create, yore_ax_tree_detach, yore_ax_tree_set_frame,
    };
    use yore_native::macos::text_accessibility::{
        yore_text_ax_create, yore_text_ax_detach, yore_text_ax_set_geometry,
        yore_text_ax_update_json,
    };
    use yore_native::macos::{NSRect, NSSize};
    use yore_native::probes::ax_inprocess::{ax_act, ax_dump, ax_focused, ax_text};
    use yore_native::probes::file_drag_input::{
        console_available, finder_close_window, finder_place_window, finder_selected_frame,
        screen_height,
    };
    use yore_native::probes::resize_smoke::{resizeWindow, zoomWindow};
    use yore_native::probes::text_accessibility_probe::{
        ax_frame, ax_hit, ax_label, ax_line, ax_ranges, ax_replace, ax_select, ax_select_multiple,
    };
    use yore_native::probes::text_clipboard_probe::{
        clipboard_count, clipboard_owned, clipboard_restore, clipboard_save,
    };
    use yore_native::probes::text_event_probe::{
        yore_test_focus, yore_test_release_text, yore_test_shortcut, yore_test_text,
    };

    const NS_APPLICATION_ACTIVATION_POLICY_PROHIBITED: isize = 2;
    const NS_WINDOW_STYLE_MASK_TITLED: usize = 1;
    const NS_WINDOW_STYLE_MASK_RESIZABLE: usize = 8;
    const NS_BACKING_STORE_BUFFERED: usize = 2;

    unsafe fn make_window(visible: bool) -> (Retained<AnyObject>, i32, *mut c_void) {
        let alloc: *mut AnyObject = unsafe { msg_send![class!(NSWindow), alloc] };
        let raw: *mut AnyObject = unsafe {
            msg_send![
                alloc,
                initWithContentRect: NSRect::new(100.0, 100.0, 400.0, 240.0),
                styleMask: NS_WINDOW_STYLE_MASK_TITLED | NS_WINDOW_STYLE_MASK_RESIZABLE,
                backing: NS_BACKING_STORE_BUFFERED,
                defer: Bool::NO
            ]
        };
        let window = unsafe { Retained::from_raw(raw).expect("NSWindow") };
        let _: () = unsafe { msg_send![&*window, setReleasedWhenClosed: Bool::NO] };
        if visible {
            let _: () = unsafe { msg_send![&*window, orderBack: ptr::null_mut::<AnyObject>()] };
        }
        let num: isize = unsafe { msg_send![&*window, windowNumber] };
        let content: *mut AnyObject = unsafe { msg_send![&*window, contentView] };
        (window, num as i32, content.cast::<c_void>())
    }

    static AX_TREE_PRESSED: AtomicBool = AtomicBool::new(false);
    static AX_TREE_FOCUSED: AtomicBool = AtomicBool::new(false);

    extern "C" fn on_tree_action(kind: i32, root: u64, widget: u64, _ctx: *mut c_void) {
        if root == 1 && widget == 2 && kind == 0 {
            AX_TREE_PRESSED.store(true, Ordering::SeqCst);
        } else if root == 1 && widget == 2 && kind == 1 {
            AX_TREE_FOCUSED.store(true, Ordering::SeqCst);
        }
    }

    extern "C" fn on_tree_frame(_root: f64, _widget: f64, out: *mut f64, _ctx: *mut c_void) -> i32 {
        unsafe {
            *out = 10.0;
            *out.add(1) = 20.0;
            *out.add(2) = 120.0;
            *out.add(3) = 32.0;
        }
        1
    }

    static TEXT_ACTION_COUNT: AtomicUsize = AtomicUsize::new(0);
    static TEXT_LAST_KIND: AtomicUsize = AtomicUsize::new(999);

    extern "C" fn on_text_action(
        _token: u64,
        _revision: u64,
        kind: i32,
        _start: usize,
        _length: usize,
        _text: *const u8,
        _text_len: usize,
        _ctx: *mut c_void,
    ) {
        TEXT_ACTION_COUNT.fetch_add(1, Ordering::SeqCst);
        TEXT_LAST_KIND.store(kind as usize, Ordering::SeqCst);
    }

    extern "C" fn on_text_geom(
        kind: f64,
        _token: f64,
        _revision: f64,
        _a: f64,
        _b: f64,
        out: *mut f64,
        _ctx: *mut c_void,
    ) -> i32 {
        unsafe {
            if kind == 0.0 {
                *out = 12.0;
                *out.add(1) = 24.0;
                *out.add(2) = 80.0;
                *out.add(3) = 18.0;
                1
            } else {
                *out = 2.0;
                *out.add(1) = 3.0;
                1
            }
        }
    }

    fn test_text_accessibility_probe() {
        autoreleasepool(|_| unsafe {
            let (window, win_id, content) = make_window(false);
            let handle = yore_text_ax_create(content, Some(on_text_action), ptr::null_mut());
            assert_ne!(handle, 0);
            yore_text_ax_set_geometry(handle, Some(on_text_geom), ptr::null_mut());

            let snapshot = serde_json::json!({
                "token": 1,
                "revision": 1,
                "label": "Probe Input",
                "text": "one two",
                "anchor": 0,
                "focus": 3,
                "selections": [[0, 3]],
                "lines": [[0, 7]],
                "left": 10.0,
                "top": 20.0,
                "width": 200.0,
                "height": 24.0,
                "readOnly": false,
                "multiline": false,
                "protected": false,
                "composing": false
            })
            .to_string();
            assert_eq!(
                yore_text_ax_update_json(handle, snapshot.as_ptr(), snapshot.len()),
                1
            );

            let label = b"Probe Input";
            assert_eq!(ax_label(win_id, label.as_ptr().cast(), label.len()), 1);
            assert_eq!(ax_label(win_id, b"Wrong".as_ptr().cast(), 5), 0);

            let mut frame = [0.0f64; 4];
            assert_eq!(
                ax_frame(
                    win_id,
                    0,
                    3,
                    frame.as_mut_ptr(),
                    std::mem::size_of_val(&frame)
                ),
                1
            );
            assert!((frame[0] - 12.0).abs() < 1e-4);
            assert!((frame[1] - 24.0).abs() < 1e-4);
            assert!((frame[2] - 80.0).abs() < 1e-4);
            assert!((frame[3] - 18.0).abs() < 1e-4);

            let mut hit = [0.0f64; 2];
            assert_eq!(
                ax_hit(
                    win_id,
                    20.0,
                    30.0,
                    hit.as_mut_ptr(),
                    std::mem::size_of_val(&hit)
                ),
                1
            );
            assert_eq!(hit, [2.0, 1.0]);

            let mut line_range = [0.0f64; 2];
            assert_eq!(
                ax_line(
                    win_id,
                    4,
                    line_range.as_mut_ptr(),
                    std::mem::size_of_val(&line_range)
                ),
                0
            );
            assert_eq!(line_range, [0.0, 7.0]);
            assert_eq!(
                ax_line(
                    win_id,
                    -1,
                    line_range.as_mut_ptr(),
                    std::mem::size_of_val(&line_range)
                ),
                -1
            );

            let mut ranges = [0.0f64; 4];
            assert_eq!(
                ax_ranges(win_id, ranges.as_mut_ptr(), std::mem::size_of_val(&ranges)),
                1
            );
            assert_eq!([ranges[0], ranges[1]], [0.0, 3.0]);

            TEXT_ACTION_COUNT.store(0, Ordering::SeqCst);
            assert_eq!(ax_select(win_id, 4, 3), 1);
            assert_eq!(TEXT_ACTION_COUNT.load(Ordering::SeqCst), 1);

            let replacement = b"three\0tail";
            assert_eq!(
                ax_replace(win_id, replacement.as_ptr().cast(), replacement.len()),
                1
            );
            assert_eq!(TEXT_ACTION_COUNT.load(Ordering::SeqCst), 2);

            assert_eq!(ax_select_multiple(win_id), 1);
            assert_eq!(TEXT_ACTION_COUNT.load(Ordering::SeqCst), 3);

            yore_text_ax_detach(handle);
            let _: () = msg_send![&*window, close];
        });
    }

    fn test_ax_inprocess() {
        autoreleasepool(|_| unsafe {
            let (window, _win_id, content) = make_window(true);
            let tree_h = yore_ax_tree_create(content, 0, Some(on_tree_action), ptr::null_mut());
            assert_ne!(tree_h, 0);
            yore_ax_tree_set_frame(tree_h, Some(on_tree_frame), ptr::null_mut());

            let tree_json = serde_json::json!([{
                "root": 1,
                "nodes": [{
                    "id": 2,
                    "role": "button",
                    "name": "Probe Button",
                    "children": []
                }]
            }])
            .to_string();
            assert_eq!(
                yore_ax_tree_apply_json(tree_h, tree_json.as_ptr(), tree_json.len()),
                1
            );

            let mut small = [0i8; 4];
            let needed = ax_dump(small.as_mut_ptr(), small.len() as i32);
            assert!(needed < 0, "expected negative size needed, got {needed}");

            let mut buf = vec![0u8; (-needed) as usize];
            let written = ax_dump(buf.as_mut_ptr().cast::<c_char>(), buf.len() as i32);
            assert_eq!(written, -needed);
            let parsed: Value =
                serde_json::from_slice(&buf[..written as usize]).expect("valid json");
            let serialized = parsed.to_string();
            assert!(
                serialized.contains("Probe Button"),
                "dump missing Probe Button: {serialized}"
            );

            let mut fbuf = [0u8; 4096];
            let flen = ax_focused(fbuf.as_mut_ptr().cast::<c_char>(), fbuf.len() as i32);
            assert!(flen > 0);
            let _: Value =
                serde_json::from_slice(&fbuf[..flen as usize]).expect("valid focused json");

            AX_TREE_PRESSED.store(false, Ordering::SeqCst);
            AX_TREE_FOCUSED.store(false, Ordering::SeqCst);
            assert_eq!(ax_act(c"Probe Button".as_ptr(), 0), 1);
            assert!(AX_TREE_PRESSED.load(Ordering::SeqCst));
            assert_eq!(ax_act(c"Probe Button".as_ptr(), 1), 1);
            assert!(AX_TREE_FOCUSED.load(Ordering::SeqCst));
            assert_eq!(ax_act(c"Nonexistent Element".as_ptr(), 0), 0);

            // ax_text when nothing is focused returns 0 cleanly
            let _ = ax_text(0, 1, ptr::null());

            yore_ax_tree_detach(tree_h);
            let _: () = msg_send![&*window, close];
        });
    }

    fn test_clipboard_probe() {
        let count_before = clipboard_count();
        assert!(count_before >= 0);
        // Save and immediately restore with zero mutation to preserve the user's clipboard.
        if clipboard_save() == 1 {
            clipboard_owned();
            assert_eq!(clipboard_restore(), 1);
        }
        // Restoring with nothing saved returns 0.
        assert_eq!(clipboard_restore(), 0);
    }

    fn test_resize_smoke() {
        autoreleasepool(|_| unsafe {
            let (window, win_id, _content) = make_window(false);
            resizeWindow(win_id, 520, 340);
            zoomWindow(win_id);
            let frame: NSRect = msg_send![&*window, frame];
            assert!(frame.size != NSSize::default());
            let _: () = msg_send![&*window, close];
        });
    }

    fn test_file_drag_input_and_text_event_probe() {
        let h = screen_height();
        assert!(h >= 0.0);
        let avail = console_available();
        assert!(avail == 0 || avail == 1);

        let missing = c"__yore_nonexistent_finder_folder__";
        let mut rect = [0.0f64; 4];
        unsafe {
            assert_eq!(
                finder_selected_frame(missing.as_ptr(), rect.as_mut_ptr()),
                0
            );
            assert_eq!(
                finder_place_window(missing.as_ptr(), 0.0, 0.0, 100.0, 100.0, rect.as_mut_ptr()),
                0
            );
            assert_eq!(finder_close_window(missing.as_ptr()), 0);
        }

        // Without SDL3 loaded in this test binary, text_event_probe returns false cleanly.
        unsafe {
            assert!(!yore_test_text(false, c"hello".as_ptr(), 0, 0));
        }
        assert!(!yore_test_shortcut(122, false));
        assert!(!yore_test_focus(true));
        yore_test_release_text();
    }

    pub fn run_all() {
        autoreleasepool(|_| unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: Bool =
                msg_send![app, setActivationPolicy: NS_APPLICATION_ACTIVATION_POLICY_PROHIBITED];
            let _: () = msg_send![app, finishLaunching];
        });

        test_text_accessibility_probe();
        println!("PROBES_TEXT_AX_OK");
        test_ax_inprocess();
        println!("PROBES_AX_INPROCESS_OK");
        test_clipboard_probe();
        println!("PROBES_CLIPBOARD_OK");
        test_resize_smoke();
        println!("PROBES_RESIZE_SMOKE_OK");
        test_file_drag_input_and_text_event_probe();
        println!("PROBES_DRAG_INPUT_AND_EVENT_OK");
    }
}

#[cfg(target_os = "macos")]
fn main() {
    macos_probe_tests::run_all();
}

#[cfg(not(target_os = "macos"))]
fn main() {}
