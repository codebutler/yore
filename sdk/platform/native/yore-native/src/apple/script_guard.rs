//! Whether JavaScript may run on the main thread now.
//!
//! Under `YORE_NATIVE_LOOP=appkit` the runtime's idle wait sleeps inside
//! `CFRunLoopRunInMode` (`skia/native_loop.rs`) with the JavaScript heap
//! released. AppKit can call native code from that run loop (an
//! accessibility query, an input method asking where the caret is), and a
//! callback into JavaScript there would run script without heap access.
//! Every native path that would call into JavaScript asks `may_call_script`
//! first and, refused, answers as if the script had no answer; the refusal
//! is counted (`refusals`) for the loop's statistics.

use std::cell::Cell;
use std::sync::atomic::{AtomicU64, Ordering};

thread_local! {
    static WAITING: Cell<bool> = const { Cell::new(false) };
}

static REFUSALS: AtomicU64 = AtomicU64::new(0);

/// Marks the calling thread as inside (or out of) the idle wait.
pub(crate) fn set_waiting(waiting: bool) {
    WAITING.with(|cell| cell.set(waiting));
}

/// False inside the idle wait, where a call into JavaScript must not run;
/// counts that refusal.
pub(crate) fn may_call_script() -> bool {
    if WAITING.with(Cell::get) {
        REFUSALS.fetch_add(1, Ordering::Relaxed);
        return false;
    }
    true
}

/// How many calls into JavaScript the guard has refused.
pub(crate) fn refusals() -> u64 {
    REFUSALS.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_and_counts_only_inside_the_wait() {
        let before = refusals();
        assert!(may_call_script());
        set_waiting(true);
        assert!(!may_call_script());
        assert!(!may_call_script());
        set_waiting(false);
        assert!(may_call_script());
        assert_eq!(refusals() - before, 2);
    }

    #[test]
    fn the_wait_belongs_to_one_thread() {
        set_waiting(true);
        let other = std::thread::spawn(may_call_script).join().unwrap();
        set_waiting(false);
        assert!(other);
    }
}
