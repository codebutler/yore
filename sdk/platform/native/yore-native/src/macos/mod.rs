//! macOS AppKit platform peers in Rust.
//!
//! Replaces the seven standalone Objective-C++ AppKit subsystems previously
//! compiled into `libyore-skia`:
//! - `print.rs` (`sdk/platform/native/skia/print.{h,mm}`)
//! - `file_panels.rs` (`sdk/platform/native/macos/file-panels.{h,mm}`)
//! - `menu_bar.rs` (`sdk/platform/native/macos/menu-bar.{h,mm}`)
//! - `file_drag.rs` (`sdk/platform/native/skia/file-drag.{h,mm}`)
//! - `file_receive.rs` (`sdk/platform/native/skia/file-receive.{h,mm}`)
//! - `text_accessibility.rs` (`sdk/platform/native/skia/text-accessibility.{h,mm}`)
//! - `accessibility_tree.rs` (`sdk/platform/native/skia/accessibility-tree.{h,mm}`)

pub mod accessibility_tree;
pub mod file_drag;
pub mod file_panels;
pub mod file_receive;
pub mod menu_bar;
pub mod print;
pub mod text_accessibility;

pub use crate::apple::*;

use objc2::runtime::AnyObject;
use objc2::{class, msg_send};

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    pub(crate) static NSPrintSaveJob: *mut AnyObject;
    pub(crate) static NSPrintJobSavingURL: *mut AnyObject;
    pub(crate) static NSPasteboardTypeFileURL: *mut AnyObject;
    pub(crate) static NSPasteboardURLReadingFileURLsOnlyKey: *mut AnyObject;
    pub(crate) static NSAccessibilityTextFieldRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTextAreaRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySecureTextFieldSubrole: *mut AnyObject;
    pub(crate) static NSAccessibilityTabButtonSubrole: *mut AnyObject;
    pub(crate) static NSAccessibilityFocusedUIElementChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityValueChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilitySelectedTextChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityUIElementDestroyedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityLayoutChangedNotification: *mut AnyObject;
    pub(crate) static NSAccessibilityGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilityButtonRole: *mut AnyObject;
    pub(crate) static NSAccessibilityLinkRole: *mut AnyObject;
    pub(crate) static NSAccessibilityCheckBoxRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRadioButtonRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRadioGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySliderRole: *mut AnyObject;
    pub(crate) static NSAccessibilityProgressIndicatorRole: *mut AnyObject;
    pub(crate) static NSAccessibilityImageRole: *mut AnyObject;
    pub(crate) static NSAccessibilitySplitterRole: *mut AnyObject;
    pub(crate) static NSAccessibilityStaticTextRole: *mut AnyObject;
    pub(crate) static NSAccessibilityListRole: *mut AnyObject;
    pub(crate) static NSAccessibilityOutlineRole: *mut AnyObject;
    pub(crate) static NSAccessibilityRowRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTableRole: *mut AnyObject;
    pub(crate) static NSAccessibilityCellRole: *mut AnyObject;
    pub(crate) static NSAccessibilityMenuRole: *mut AnyObject;
    pub(crate) static NSAccessibilityMenuItemRole: *mut AnyObject;
    pub(crate) static NSAccessibilityTabGroupRole: *mut AnyObject;
    pub(crate) static NSAccessibilityToolbarRole: *mut AnyObject;

    pub(crate) fn NSAccessibilityPostNotification(
        element: *mut AnyObject,
        notification: *mut AnyObject,
    );
}

/// Returns `[NSApplication sharedApplication]`.
pub(crate) unsafe fn ns_app() -> *mut AnyObject {
    unsafe { msg_send![class!(NSApplication), sharedApplication] }
}
