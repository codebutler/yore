//! engine.h, for Rust. All of it is called from the one thread that opened it.

use std::cell::RefCell;
use std::ffi::{CStr, CString, c_char, c_int};
use std::ptr::null;

/// What the app told.
pub enum Heard {
    Key {
        down: bool,
        usage: u32,
        character: u32,
        modifiers: u32,
    },
    Pointer {
        what: c_int,
        button: c_int,
        x: f32,
        y: f32,
    },
    Wheel {
        dy: f32,
    },
    Size {
        width: u32,
        height: u32,
    },
    Own {
        kind: u32,
        bytes: Vec<u8>,
    },
}

pub const SHIFT: u32 = 1;
pub const CONTROL: u32 = 2;
pub const POINTER_MOVE: c_int = 0;
pub const POINTER_DOWN: c_int = 1;

#[repr(C)]
struct Ears {
    key: extern "C" fn(bool, bool, u32, u32, u32),
    pointer: extern "C" fn(c_int, c_int, f32, f32, f32, f32),
    wheel: extern "C" fn(f32, f32),
    size: extern "C" fn(u32, u32),
    paused: Option<extern "C" fn(bool)>,
    own: extern "C" fn(u32, *const u8, usize),
}

unsafe extern "C" {
    fn engine_shut_in(readable: *const c_char, writable: *const c_char);
    fn engine_open(ears: *const Ears);
    fn engine_wait(until: f64) -> bool;
    fn engine_paused() -> bool;
    fn engine_now() -> f64;
    fn engine_picture(width: u32, height: u32) -> *mut u8;
    fn engine_show(aspect: f32);
    fn engine_play(rate: u32, channels: u32, samples: *const i16, frames: usize);
    fn engine_ready();
    fn engine_say(kind: u32, bytes: *const u8, size: usize, more: *const u8, more_size: usize);
    fn engine_fail(format: *const c_char, ...) -> !;
}

thread_local! {
    static HEARD: RefCell<Vec<Heard>> = const { RefCell::new(Vec::new()) };
}

fn heard(one: Heard) {
    HEARD.with_borrow_mut(|all| all.push(one));
}
extern "C" fn on_key(down: bool, _again: bool, usage: u32, character: u32, modifiers: u32) {
    heard(Heard::Key {
        down,
        usage,
        character,
        modifiers,
    });
}
extern "C" fn on_pointer(what: c_int, button: c_int, x: f32, y: f32, _dx: f32, _dy: f32) {
    heard(Heard::Pointer { what, button, x, y });
}
extern "C" fn on_wheel(_dx: f32, dy: f32) {
    heard(Heard::Wheel { dy });
}
extern "C" fn on_size(width: u32, height: u32) {
    heard(Heard::Size { width, height });
}
extern "C" fn on_own(kind: u32, bytes: *const u8, size: usize) {
    let bytes = if size == 0 {
        Vec::new()
    } else {
        // SAFETY: engine.c keeps the message until this returns.
        unsafe { std::slice::from_raw_parts(bytes, size) }.to_vec()
    };
    heard(Heard::Own { kind, bytes });
}

static EARS: Ears = Ears {
    key: on_key,
    pointer: on_pointer,
    wheel: on_wheel,
    size: on_size,
    paused: None,
    own: on_own,
};

/// Shuts the process in: no network, no programs, and of files only those
/// below `readable`, to read. Then listens.
pub fn open(readable: &CStr) {
    // SAFETY: both strings and the ears outlive the calls, the ears for good.
    unsafe {
        engine_shut_in(readable.as_ptr(), null());
        engine_open(&EARS);
    }
}

/// What was said until `until` or the first of it; none once the app wants it
/// to end.
pub fn wait(until: f64) -> Option<Vec<Heard>> {
    // SAFETY: called from the thread that opened it.
    unsafe { engine_wait(until) }.then(|| HEARD.take())
}

pub fn paused() -> bool {
    // SAFETY: as `wait`.
    unsafe { engine_paused() }
}

pub fn now() -> f64 {
    // SAFETY: reads a clock.
    unsafe { engine_now() }
}

/// Memory for the next picture, RGBA with nothing between its rows, where the
/// app has some free.
pub fn picture(width: u32, height: u32) -> Option<&'static mut [u8]> {
    // SAFETY: it is this process's alone until it is shown, and as large.
    unsafe {
        let start = engine_picture(width, height);
        (!start.is_null())
            .then(|| std::slice::from_raw_parts_mut(start, width as usize * height as usize * 4))
    }
}

pub fn show() {
    // SAFETY: after a `picture`.
    unsafe { engine_show(0.0) }
}

/// Plays stereo.
pub fn play(rate: u32, samples: &[i16]) {
    // SAFETY: it is copied before this returns.
    unsafe { engine_play(rate, 2, samples.as_ptr(), samples.len() / 2) }
}

pub fn ready() {
    // SAFETY: once opened.
    unsafe { engine_ready() }
}

pub fn say(kind: u32, head: &[u8], rest: &[u8]) {
    // SAFETY: both are copied before this returns.
    unsafe { engine_say(kind, head.as_ptr(), head.len(), rest.as_ptr(), rest.len()) }
}

/// Ends the process, telling the user why.
pub fn fail(why: &str) -> ! {
    let why = CString::new(why.replace('\0', " ")).unwrap_or_default();
    // SAFETY: the format takes one string, and has it.
    unsafe { engine_fail(c"%s".as_ptr(), why.as_ptr()) }
}
