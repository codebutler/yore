//! How late keys are, for the desktop's log. `YORE_INPUT_DEBUG=1` says of
//! every key that took 20 ms or more (another number: that many) on one part
//! of its way how long that was: from the kernel to the thread that reads it,
//! from there to whom it is for, and to an input method and back.

use std::env;
use std::sync::LazyLock;

/// None: nobody asked.
static OVER: LazyLock<Option<u32>> = LazyLock::new(|| {
    let asked = env::var("YORE_INPUT_DEBUG").ok()?;
    Some(asked.parse().ok().filter(|over| *over > 1).unwrap_or(20))
});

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
