//! The clipboard half of the window ABI, over SDL: the same on every host.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::ptr;
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::{Mutex, PoisonError};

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
        if n == 1 {
            return Ok(c_int::from(unsafe { SDL_SetClipboardText(c"".as_ptr()) }));
        }
        Ok(copy(vec![(TEXT, slice[..n - 1].to_vec())]))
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

/// What plain text is asked for as: what SDL offers it as on each system.
const TEXT: &[&CStr] = if cfg!(target_os = "linux") {
    &[
        c"text/plain;charset=utf-8",
        c"text/plain",
        c"TEXT",
        c"UTF8_STRING",
        c"STRING",
    ]
} else {
    &[c"text/plain;charset=utf-8"]
};

/// How a password manager says that what it copied is for pasting once: a
/// clipboard's history leaves it out.
const HINT: &[&CStr] = &[c"x-kde-passwordManagerHint"];
const SECRET: &[u8] = b"secret";

/// What was copied: each form of it, by the types it can be asked for as.
type Copied = Vec<(&'static [&'static CStr], Vec<u8>)>;

/// The last thing copied that SDL is done with. SDL takes a late word of an
/// earlier program's copy for one after ours and lets go of ours, yet it is
/// ours the desktop has and asks for: it is kept until the next one goes, by
/// when nothing can be asked of it any more.
static LET_GO: Mutex<Option<Box<Copied>>> = Mutex::new(None);
/// What SDL has of ours; null once it let go.
static OFFERED: AtomicPtr<Copied> = AtomicPtr::new(ptr::null_mut());

fn is_secret(copied: &Copied) -> bool {
    copied.iter().any(|(types, _)| *types == HINT)
}

unsafe extern "C" fn copied_data(
    userdata: *mut c_void,
    mime: *const c_char,
    size: *mut usize,
) -> *const c_void {
    if userdata.is_null() || mime.is_null() || size.is_null() {
        return ptr::null();
    }
    let copied = unsafe { &*userdata.cast::<Copied>() };
    let mime = unsafe { CStr::from_ptr(mime) };
    let Some((_, data)) = copied.iter().find(|(types, _)| types.contains(&mime)) else {
        return ptr::null();
    };
    unsafe { *size = data.len() };
    data.as_ptr().cast()
}

unsafe extern "C" fn copied_cleanup(userdata: *mut c_void) {
    if !userdata.is_null() {
        let ours = userdata.cast::<Copied>();
        let _ =
            OFFERED.compare_exchange(ours, ptr::null_mut(), Ordering::Relaxed, Ordering::Relaxed);
        let copied = unsafe { Box::from_raw(ours) };
        *LET_GO.lock().unwrap_or_else(PoisonError::into_inner) = Some(copied);
    }
}

/// Puts `copied` on the clipboard: 1 when it is there, 0 when SDL refused.
fn copy(copied: Copied) -> c_int {
    let types: Vec<*const c_char> = copied
        .iter()
        .flat_map(|(types, _)| types.iter().map(|mime| mime.as_ptr()))
        .collect();
    let ours = Box::into_raw(Box::new(copied));
    // SDL lets go of the one before it first, and of this one if it refuses.
    OFFERED.store(ours, Ordering::Relaxed);
    c_int::from(unsafe {
        SDL_SetClipboardData(
            Some(copied_data),
            Some(copied_cleanup),
            ours.cast(),
            types.as_ptr(),
            types.len(),
        )
    })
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
        Ok(copy(vec![
            (
                &[c"text/plain;charset=utf-8", c"text/plain"],
                text_slice[..n - 1].to_vec(),
            ),
            (&[c"text/html"], html_slice[..m - 1].to_vec()),
        ]))
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_png(h: u32, bytes: *const u8, n: usize) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        require(!bytes.is_null() && n > 0, "empty clipboard PNG")?;
        Ok(copy(vec![(
            &[c"image/png"],
            unsafe { std::slice::from_raw_parts(bytes, n) }.to_vec(),
        )]))
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_clipboard_write_secret(
    h: u32,
    text: *const u8,
    n: usize,
) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        require(!text.is_null() && n > 1, "invalid clipboard text span")?;
        let slice = unsafe { std::slice::from_raw_parts(text, n) };
        require(
            slice[n - 1] == 0 && !slice[..n - 1].contains(&0),
            "invalid clipboard text span",
        )?;
        Ok(copy(vec![
            (TEXT, slice[..n - 1].to_vec()),
            (HINT, SECRET.to_vec()),
        ]))
    })
}

/// Empties the clipboard of a secret of ours; what somebody else has copied
/// since stays.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_forget_secret(h: u32) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        let ours = OFFERED.load(Ordering::Relaxed);
        if !ours.is_null() && is_secret(unsafe { &*ours }) {
            require(unsafe { SDL_ClearClipboardData() }, sdl_error())?;
        }
        empty_let_go();
        Ok(0)
    })
}

/// A secret SDL let go of may still be asked of us: from now on it is nothing.
fn empty_let_go() {
    let mut let_go = LET_GO.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(copied) = let_go.as_mut().filter(|copied| is_secret(copied)) {
        for (_, data) in copied.iter_mut() {
            data.fill(0);
            data.clear();
        }
    }
}

/// Whether what is on the clipboard, whoever copied it, is not to be passed on.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_clipboard_holds_secret(h: u32) -> c_int {
    main_boundary(-1, || {
        live_host(h)?;
        Ok(c_int::from(unsafe {
            SDL_HasClipboardData(HINT[0].as_ptr())
        }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(copied: *mut c_void, mime: &CStr) -> Option<Vec<u8>> {
        let mut size = 0;
        let data = unsafe { copied_data(copied, mime.as_ptr(), &raw mut size) };
        (!data.is_null())
            .then(|| unsafe { std::slice::from_raw_parts(data.cast::<u8>(), size) }.to_vec())
    }

    #[test]
    fn what_was_copied_is_given_though_sdl_let_go_of_it() {
        let copied = |text: &str| -> *mut c_void {
            Box::into_raw(Box::<Copied>::new(vec![
                (TEXT, text.into()),
                (&[c"text/html"], format!("<b>{text}</b>").into()),
            ]))
            .cast()
        };
        let first = copied("first");
        assert_eq!(ask(first, c"text/plain;charset=utf-8").unwrap(), b"first");
        assert_eq!(ask(first, c"text/html").unwrap(), b"<b>first</b>");
        assert_eq!(ask(first, c"image/png"), None);

        unsafe { copied_cleanup(first) };
        let held = || LET_GO.lock().unwrap().as_ref().unwrap()[0].1.clone();
        assert_eq!(held(), b"first");
        assert_eq!(ask(first, c"text/plain;charset=utf-8").unwrap(), b"first");
        // Only the last one: what is copied is not kept for good.
        unsafe { copied_cleanup(copied("second")) };
        assert_eq!(held(), b"second");

        // One that is no secret stays; a secret is nothing once forgotten.
        empty_let_go();
        assert_eq!(held(), b"second");
        let secret: *mut c_void = Box::into_raw(Box::<Copied>::new(vec![
            (TEXT, b"hunter2".into()),
            (HINT, SECRET.into()),
        ]))
        .cast();
        assert_eq!(ask(secret, HINT[0]).unwrap(), b"secret");
        unsafe { copied_cleanup(secret) };
        assert_eq!(ask(secret, c"text/plain").unwrap(), b"hunter2");
        empty_let_go();
        assert_eq!(ask(secret, c"text/plain").unwrap(), b"");
    }
}
