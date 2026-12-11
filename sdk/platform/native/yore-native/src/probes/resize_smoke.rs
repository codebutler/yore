//! AppKit animated resize and zoom smoke-test probe (`scripts/native/resize-smoke.mm`).

use std::ffi::c_int;
use std::ptr;

use block2::{DynBlock, StackBlock};
use objc2::rc::autoreleasepool;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::{NSApp, NSRect, NSSize};

#[unsafe(no_mangle)]
pub extern "C" fn resizeWindow(number: c_int, width: c_int, height: c_int) {
    autoreleasepool(|_| unsafe {
        let app = NSApp;
        if app.is_null() {
            return;
        }
        let window: *mut AnyObject = msg_send![app, windowWithWindowNumber: number as isize];
        if window.is_null() {
            return;
        }
        let mut frame: NSRect = msg_send![window, frame];
        frame.size = NSSize {
            width: f64::from(width),
            height: f64::from(height),
        };
        let block = StackBlock::new(move |context: *mut AnyObject| {
            let _: () = msg_send![context, setDuration: 0.35f64];
            let animator: *mut AnyObject = msg_send![window, animator];
            let _: () = msg_send![animator, setFrame: frame, display: Bool::YES];
        });
        let _: () = msg_send![
            class!(NSAnimationContext),
            runAnimationGroup: &*block,
            completionHandler: ptr::null::<DynBlock<dyn Fn()>>()
        ];
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn zoomWindow(number: c_int) {
    autoreleasepool(|_| unsafe {
        let app = NSApp;
        if app.is_null() {
            return;
        }
        let window: *mut AnyObject = msg_send![app, windowWithWindowNumber: number as isize];
        if window.is_null() {
            return;
        }
        let _: () = msg_send![window, zoom: ptr::null_mut::<AnyObject>()];
    });
}
