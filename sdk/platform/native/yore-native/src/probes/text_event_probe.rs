//! Test-only SDL-queued text/shortcut/focus event probe (`scripts/native/text-event-probe.cc`).
//!
//! Resolves SDL3 functions dynamically from the host process via `dlsym(RTLD_DEFAULT, ...)`
//! so the probe library has zero compile-time or link-time dependency on SDL3.

use std::ffi::{CStr, CString, c_char, c_int};
use std::mem;
use std::ptr;
use std::sync::Mutex;

use crate::skia::sdl::{
    SDL_EVENT_KEY_DOWN, SDL_EVENT_KEY_UP, SDL_EVENT_TEXT_EDITING, SDL_EVENT_TEXT_INPUT,
    SDL_EVENT_WINDOW_FOCUS_GAINED, SDL_EVENT_WINDOW_FOCUS_LOST, SDL_Event, SDL_KMOD_GUI,
    SDL_KMOD_SHIFT, SDL_Keycode, SDL_Keymod, SDL_Scancode, SDL_Window, SDL_WindowID,
};

static RETAINED: Mutex<Vec<CString>> = Mutex::new(Vec::new());

struct SdlSyms {
    get_keyboard_focus: unsafe extern "C" fn() -> *mut SDL_Window,
    get_window_id: unsafe extern "C" fn(*mut SDL_Window) -> SDL_WindowID,
    push_event: unsafe extern "C" fn(*mut SDL_Event) -> bool,
    get_scancode_from_key: unsafe extern "C" fn(SDL_Keycode, *mut SDL_Keymod) -> SDL_Scancode,
}

unsafe fn resolve_sdl() -> Option<SdlSyms> {
    unsafe fn load(name: &CStr) -> Option<*mut libc::c_void> {
        let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
        if ptr.is_null() { None } else { Some(ptr) }
    }
    unsafe {
        Some(SdlSyms {
            get_keyboard_focus: mem::transmute::<
                *mut libc::c_void,
                unsafe extern "C" fn() -> *mut SDL_Window,
            >(load(c"SDL_GetKeyboardFocus")?),
            get_window_id: mem::transmute::<
                *mut libc::c_void,
                unsafe extern "C" fn(*mut SDL_Window) -> SDL_WindowID,
            >(load(c"SDL_GetWindowID")?),
            push_event: mem::transmute::<
                *mut libc::c_void,
                unsafe extern "C" fn(*mut SDL_Event) -> bool,
            >(load(c"SDL_PushEvent")?),
            get_scancode_from_key: mem::transmute::<
                *mut libc::c_void,
                unsafe extern "C" fn(SDL_Keycode, *mut SDL_Keymod) -> SDL_Scancode,
            >(load(c"SDL_GetScancodeFromKey")?),
        })
    }
}

unsafe fn window_id(sdl: &SdlSyms) -> SDL_WindowID {
    let window = unsafe { (sdl.get_keyboard_focus)() };
    if window.is_null() {
        0
    } else {
        unsafe { (sdl.get_window_id)(window) }
    }
}

/// # Safety
/// `text` must be null or a valid NUL-terminated C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_test_text(
    composing: bool,
    text: *const c_char,
    start: c_int,
    length: c_int,
) -> bool {
    if text.is_null() {
        return false;
    }
    let Some(sdl) = (unsafe { resolve_sdl() }) else {
        return false;
    };
    let copied = unsafe { CStr::from_ptr(text) }.to_owned();
    let ptr = {
        let mut guard = RETAINED.lock().unwrap_or_else(|e| e.into_inner());
        guard.push(copied);
        guard.last().expect("pushed CString").as_ptr()
    };
    let mut event: SDL_Event = unsafe { mem::zeroed() };
    let win_id = unsafe { window_id(&sdl) };
    if composing {
        event.event_type = SDL_EVENT_TEXT_EDITING;
        event.edit.window_id = win_id;
        event.edit.text = ptr;
        event.edit.start = start;
        event.edit.length = length;
    } else {
        event.event_type = SDL_EVENT_TEXT_INPUT;
        event.text.window_id = win_id;
        event.text.text = ptr;
    }
    unsafe { (sdl.push_event)(&mut event) }
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_test_shortcut(key: c_int, shift: bool) -> bool {
    let Some(sdl) = (unsafe { resolve_sdl() }) else {
        return false;
    };
    let mut event: SDL_Event = unsafe { mem::zeroed() };
    let win_id = unsafe { window_id(&sdl) };
    let keycode = key as SDL_Keycode;
    event.event_type = SDL_EVENT_KEY_DOWN;
    unsafe {
        event.key.window_id = win_id;
        event.key.key = keycode;
        event.key.scancode = (sdl.get_scancode_from_key)(keycode, ptr::null_mut());
        event.key.mod_ = SDL_KMOD_GUI | if shift { SDL_KMOD_SHIFT } else { 0 };
        event.key.down = true;
    }
    if !unsafe { (sdl.push_event)(&mut event) } {
        return false;
    }
    event.event_type = SDL_EVENT_KEY_UP;
    unsafe {
        event.key.down = false;
        (sdl.push_event)(&mut event)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_test_release_text() {
    RETAINED.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_test_focus(focused: bool) -> bool {
    let Some(sdl) = (unsafe { resolve_sdl() }) else {
        return false;
    };
    let mut event: SDL_Event = unsafe { mem::zeroed() };
    event.event_type = if focused {
        SDL_EVENT_WINDOW_FOCUS_GAINED
    } else {
        SDL_EVENT_WINDOW_FOCUS_LOST
    };
    unsafe {
        event.window.window_id = window_id(&sdl);
        (sdl.push_event)(&mut event)
    }
}
