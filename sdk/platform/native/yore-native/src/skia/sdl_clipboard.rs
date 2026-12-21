//! The clipboard half of the window ABI, over SDL: the same on every host.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::ptr;

use super::bridge::{
    last_error_already_set, main_boundary, require, yore_skia_bytes_put, yore_skia_host_get,
};
use super::sdl::*;

/// Fails unless `h` is a live window host.
fn live_host(h: u32) -> Result<(), String> {
    if unsafe { yore_skia_host_get(h) }.is_null() {
        Err(last_error_already_set())
    } else {
        Ok(())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read(h: u32) -> u32 {
    main_boundary(0, || {
        live_host(h)?;
        if !unsafe { SDL_HasClipboardText() } {
            return Ok(0);
        }
        let ptr = unsafe { SDL_GetClipboardText() };
        require(!ptr.is_null(), sdl_error())?;
        let bytes = unsafe { CStr::from_ptr(ptr) }.to_bytes();
        let handle = unsafe {
            yore_skia_bytes_put(
                bytes.as_ptr(),
                bytes.len(),
                c"clipboard copy failed".as_ptr(),
            )
        };
        unsafe { SDL_free(ptr.cast()) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write(h: u32, text: *const u8, n: usize) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        require(!text.is_null() && n > 0, "invalid clipboard text span")?;
        let slice = unsafe { std::slice::from_raw_parts(text, n) };
        require(
            slice[n - 1] == 0 && !slice[..n - 1].contains(&0),
            "invalid clipboard text span",
        )?;
        Ok(if unsafe { SDL_SetClipboardText(text.cast::<c_char>()) } {
            1
        } else {
            0
        })
    })
}

fn clipboard_read_mime(h: u32, mime: &CStr) -> u32 {
    main_boundary(0, || {
        live_host(h)?;
        if !unsafe { SDL_HasClipboardData(mime.as_ptr()) } {
            return Ok(0);
        }
        let mut size: usize = 0;
        let data = unsafe { SDL_GetClipboardData(mime.as_ptr(), &mut size) };
        require(!data.is_null(), sdl_error())?;
        let handle = unsafe {
            yore_skia_bytes_put(data.cast::<u8>(), size, c"clipboard copy failed".as_ptr())
        };
        unsafe { SDL_free(data) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read_html(h: u32) -> u32 {
    clipboard_read_mime(h, c"text/html")
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_read_png(h: u32) -> u32 {
    clipboard_read_mime(h, c"image/png")
}

struct RichClipboard {
    text: Vec<u8>,
    html: Vec<u8>,
}

unsafe extern "C" fn rich_clipboard_data(
    userdata: *mut c_void,
    mime: *const c_char,
    size: *mut usize,
) -> *const c_void {
    if userdata.is_null() || size.is_null() {
        return ptr::null();
    }
    let content = unsafe { &*userdata.cast::<RichClipboard>() };
    let is_html = !mime.is_null() && unsafe { CStr::from_ptr(mime) }.to_bytes() == b"text/html";
    let bytes = if is_html {
        &content.html
    } else {
        &content.text
    };
    unsafe { *size = bytes.len() };
    bytes.as_ptr().cast()
}

unsafe extern "C" fn rich_clipboard_cleanup(userdata: *mut c_void) {
    if !userdata.is_null() {
        unsafe { drop(Box::from_raw(userdata.cast::<RichClipboard>())) };
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_rich(
    h: u32,
    text: *const u8,
    n: usize,
    html: *const u8,
    m: usize,
) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        require(!text.is_null() && n > 0, "invalid clipboard text span")?;
        let text_slice = unsafe { std::slice::from_raw_parts(text, n) };
        require(
            text_slice[n - 1] == 0 && !text_slice[..n - 1].contains(&0),
            "invalid clipboard text span",
        )?;
        require(!html.is_null() && m > 0, "invalid clipboard HTML span")?;
        let html_slice = unsafe { std::slice::from_raw_parts(html, m) };
        require(
            html_slice[m - 1] == 0 && !html_slice[..m - 1].contains(&0),
            "invalid clipboard HTML span",
        )?;
        let content = Box::into_raw(Box::new(RichClipboard {
            text: text_slice[..n - 1].to_vec(),
            html: html_slice[..m - 1].to_vec(),
        }))
        .cast::<c_void>();
        let types = [
            c"text/plain;charset=utf-8".as_ptr(),
            c"text/plain".as_ptr(),
            c"text/html".as_ptr(),
        ];
        Ok(
            if unsafe {
                SDL_SetClipboardData(
                    Some(rich_clipboard_data),
                    Some(rich_clipboard_cleanup),
                    content,
                    types.as_ptr(),
                    types.len(),
                )
            } {
                1
            } else {
                0
            },
        )
    })
}

unsafe extern "C" fn png_clipboard_data(
    userdata: *mut c_void,
    _mime: *const c_char,
    size: *mut usize,
) -> *const c_void {
    if userdata.is_null() || size.is_null() {
        return ptr::null();
    }
    let bytes = unsafe { &*userdata.cast::<Vec<u8>>() };
    unsafe { *size = bytes.len() };
    bytes.as_ptr().cast()
}

unsafe extern "C" fn png_clipboard_cleanup(userdata: *mut c_void) {
    if !userdata.is_null() {
        unsafe { drop(Box::from_raw(userdata.cast::<Vec<u8>>())) };
    }
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_png(h: u32, bytes: *const u8, n: usize) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        require(!bytes.is_null() && n > 0, "empty clipboard PNG")?;
        let data = Box::into_raw(Box::new(
            unsafe { std::slice::from_raw_parts(bytes, n) }.to_vec(),
        ))
        .cast::<c_void>();
        let types = [c"image/png".as_ptr()];
        Ok(
            if unsafe {
                SDL_SetClipboardData(
                    Some(png_clipboard_data),
                    Some(png_clipboard_cleanup),
                    data,
                    types.as_ptr(),
                    types.len(),
                )
            } {
                1
            } else {
                0
            },
        )
    })
}
