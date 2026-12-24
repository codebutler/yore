//! How late keys are, for the desktop's log. `YORE_INPUT_DEBUG=1` says of
//! every key that took 20 ms or more (another number: that many) on one part
//! of its way how long that was: from the kernel to the thread that reads it,
//! from there to whom it is for, and to an input method and back.
//!
//! `YORE_KEYS_DEBUG=1` says of every key where it went, with the modifiers
//! (Shift 1, Control 4, Alt 8): in the desktop's log to the input method, back
//! from it and to whom, and in an app's own what the app heard. So it has all
//! that is typed, passwords too: for a computer that is being tried.

use std::env;
use std::sync::LazyLock;

use super::host::now_ms;

/// None: nobody asked.
static OVER: LazyLock<Option<u32>> = LazyLock::new(|| {
    let asked = env::var("YORE_INPUT_DEBUG").ok()?;
    Some(asked.parse().ok().filter(|over| *over > 1).unwrap_or(20))
});

static WAY: LazyLock<bool> =
    LazyLock::new(|| env::var("YORE_KEYS_DEBUG").is_ok_and(|asked| asked == "1"));

/// A step on a key's way.
pub fn way(step: impl FnOnce() -> String) {
    if *WAY {
        eprintln!("[keys] {} {}", now_ms() as u64, step());
    }
}

/// `key` was `what` at `now`, and it was typed (or handed on) at `since`: both
/// in milliseconds, on a clock that starts over.
pub fn say(what: &str, key: u32, since: u32, now: u32) {
    let Some(over) = *OVER else {
        return;
    };
    let took = now.wrapping_sub(since).cast_signed();
    if took >= over.cast_signed() {
        eprintln!("[input] key {key} was {what} {took} ms late");
    }
}
