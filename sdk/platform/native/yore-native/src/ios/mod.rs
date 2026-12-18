//! iOS (UIKit) platform peers in Rust.
//!
//! The Skia host (`skia/metal.rs`) runs on iOS through SDL's UIKit window and
//! Metal view. The AppKit peers it calls on macOS — dragging files out,
//! receiving dropped files, printing, the menu bar, file panels, the Trash
//! and the accessibility bridges — have no iOS implementation yet. Each one
//! here keeps the macOS module's C ABI and answers with a named
//! "unavailable on iOS" failure, so a caller learns which capability is
//! missing instead of reaching a UIKit object through an AppKit selector.
//! The camera (`ys_camera_*`) is the same.

use std::ffi::{CStr, c_char, c_void};

pub use crate::apple::*;

/// The failure text every missing peer reports.
fn unavailable(capability: &str) -> String {
    format!("{capability} is unavailable on iOS")
}

static PRINT_UNAVAILABLE: &CStr = c"printing is unavailable on iOS";
static FILE_PANELS_UNAVAILABLE: &CStr = c"file panels are unavailable on iOS";

pub mod file_drag {
    use super::*;

    pub extern "C" fn yore_file_drag_create(_ns_view: *mut c_void) -> u32 {
        0
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_file_drag_begin_file(
        _handle: u32,
        _name: *const u8,
        _name_len: usize,
        _bytes: *const u8,
        _bytes_len: usize,
    ) -> i32 {
        set_last_error(unavailable("dragging files out"));
        -1
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_file_drag_begin_entries(
        _handle: u32,
        _metadata_json: *const u8,
        _metadata_len: usize,
        _bytes: *const u8,
        _bytes_len: usize,
    ) -> i32 {
        set_last_error(unavailable("dragging files out"));
        -1
    }

    pub extern "C" fn yore_file_drag_pending(_handle: u32) -> i32 {
        0
    }

    pub extern "C" fn yore_file_drag_failure(_handle: u32) -> *const c_char {
        std::ptr::null()
    }

    pub extern "C" fn yore_file_drag_detach(_handle: u32) {}
}

pub mod file_receive {
    use super::*;

    pub type DropEmitCallback =
        Option<extern "C" fn(i32, f64, f64, u64, *const u8, usize, *mut c_void)>;

    /// No files are dropped onto an iOS window: there is nothing to receive.
    pub extern "C" fn yore_file_receive_create(
        _ns_content_view: *mut c_void,
        _emit: DropEmitCallback,
        _ctx: *mut c_void,
    ) -> u32 {
        0
    }

    pub extern "C" fn yore_file_receive_detach(_handle: u32) {}
}

pub mod print {
    use super::*;

    pub extern "C" fn yore_print_create(_ns_window: *mut c_void) -> u32 {
        0
    }

    /// # Safety
    /// Never reads its pointers.
    #[allow(clippy::too_many_arguments)]
    pub unsafe extern "C" fn yore_print_pdf(
        _handle: u32,
        _pdf: *const u8,
        _pdf_len: usize,
        _title: *const u8,
        _title_len: usize,
        _landscape: i32,
        _destination: *const u8,
        _destination_len: usize,
    ) -> i32 {
        0
    }

    pub extern "C" fn yore_print_pending(_handle: u32) -> i32 {
        0
    }

    pub extern "C" fn yore_print_completed(_handle: u32) -> i32 {
        0
    }

    /// Always the named failure: a print never started.
    pub extern "C" fn yore_print_failure(_handle: u32) -> *const c_char {
        PRINT_UNAVAILABLE.as_ptr()
    }

    pub extern "C" fn yore_print_detach(_handle: u32) {}
}

pub mod file_panels {
    use super::*;

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_file_panels_open(
        _json: *const u8,
        _json_len: usize,
        _ns_window: *mut c_void,
    ) -> i32 {
        0
    }

    /// -2: no panel is open (none ever is).
    pub extern "C" fn yore_file_panels_state() -> i32 {
        -2
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_file_panels_paths_json(
        _out: *mut u8,
        _cap: usize,
        _needed: *mut u32,
    ) -> i32 {
        set_last_error(unavailable("file panels"));
        -1
    }

    pub extern "C" fn yore_file_panels_finish() {}

    pub extern "C" fn yore_file_panels_cancel() {}

    pub extern "C" fn yore_file_panels_failure() -> *const c_char {
        FILE_PANELS_UNAVAILABLE.as_ptr()
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_file_panels_trash(
        _path: *const u8,
        _path_len: usize,
        _out: *mut u8,
        _cap: usize,
    ) -> i32 {
        set_last_error(unavailable("the Trash"));
        -1
    }
}

pub mod menu_bar {
    use super::*;

    pub type MenuCommandCallback = Option<extern "C" fn(*const u8, usize, *mut c_void)>;
    pub type MenuKeyTakenCallback = Option<extern "C" fn(u16, u64, *mut c_void)>;

    pub extern "C" fn yore_menu_bar_set_callbacks(
        _on_command: MenuCommandCallback,
        _command_ctx: *mut c_void,
        _on_key_taken: MenuKeyTakenCallback,
        _key_ctx: *mut c_void,
    ) {
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_menu_bar_apply(_json: *const u8, _json_len: usize) -> i32 {
        set_last_error(unavailable("the menu bar"));
        -1
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_menu_bar_perform_path(_json: *const u8, _json_len: usize) -> i32 {
        set_last_error(unavailable("the menu bar"));
        -1
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_menu_bar_snapshot(
        _out: *mut u8,
        _cap: usize,
        _needed: *mut u32,
    ) -> i32 {
        set_last_error(unavailable("the menu bar"));
        -1
    }
}

pub mod text_accessibility {
    use super::*;

    pub type TextAxActionCallback =
        Option<extern "C" fn(u64, u64, i32, usize, usize, *const u8, usize, *mut c_void)>;
    pub type TextAxGeometryCallback =
        Option<extern "C" fn(f64, f64, f64, f64, f64, *mut f64, *mut c_void) -> i32>;

    pub extern "C" fn yore_text_ax_create(
        _ns_view: *mut c_void,
        _action: TextAxActionCallback,
        _ctx: *mut c_void,
    ) -> u32 {
        0
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_text_ax_update_json(
        _handle: u32,
        _json: *const u8,
        _json_len: usize,
    ) -> i32 {
        set_last_error(unavailable("the text accessibility bridge"));
        -1
    }

    pub extern "C" fn yore_text_ax_set_geometry(
        _handle: u32,
        _query: TextAxGeometryCallback,
        _ctx: *mut c_void,
    ) -> i32 {
        0
    }

    pub extern "C" fn yore_text_ax_detach(_handle: u32) {}
}

pub mod accessibility_tree {
    use super::*;

    pub type AxTreeActionCallback = Option<extern "C" fn(i32, u64, u64, *mut c_void)>;
    pub type AxTreeFrameCallback = Option<extern "C" fn(f64, f64, *mut f64, *mut c_void) -> i32>;

    pub extern "C" fn yore_ax_tree_create(
        _ns_view: *mut c_void,
        _text_ax_handle: u32,
        _action: AxTreeActionCallback,
        _ctx: *mut c_void,
    ) -> u32 {
        0
    }

    /// # Safety
    /// Never reads its pointers.
    pub unsafe extern "C" fn yore_ax_tree_apply_json(
        _handle: u32,
        _json: *const u8,
        _json_len: usize,
    ) -> i32 {
        set_last_error(unavailable("the accessibility tree"));
        -1
    }

    pub extern "C" fn yore_ax_tree_set_frame(
        _handle: u32,
        _query: AxTreeFrameCallback,
        _ctx: *mut c_void,
    ) {
    }

    pub extern "C" fn yore_ax_tree_detach(_handle: u32) {}
}

/// The camera's C ABI (`skia/camera.rs` on macOS). Opening fails with the
/// named error; every other call answers for a handle that does not exist.
pub mod camera {
    use std::ffi::c_int;

    use crate::skia::bridge::{boundary, main_boundary};

    #[unsafe(no_mangle)]
    pub extern "C" fn ys_camera_open(_ideal_width: c_int, _ideal_height: c_int) -> u32 {
        main_boundary(0, || Err(super::unavailable("the camera")))
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn ys_camera_state(_h: u32) -> c_int {
        boundary(-1, || Err(super::unavailable("the camera")))
    }

    /// # Safety
    /// Never reads its pointers.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn ys_camera_frame(_h: u32, _info: *mut f64, _bytes: usize) -> u32 {
        boundary(0, || Err(super::unavailable("the camera")))
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn ys_camera_segment(_h: u32, _on: c_int) -> c_int {
        boundary(-1, || Err(super::unavailable("the camera")))
    }

    /// # Safety
    /// Never reads its pointers.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn ys_camera_mask(_h: u32, _info: *mut f64, _bytes: usize) -> u32 {
        boundary(0, || Err(super::unavailable("the camera")))
    }
}
