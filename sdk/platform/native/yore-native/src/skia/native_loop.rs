//! The native side of the macOS run loop (docs/superpowers/specs/
//! 2026-12-14-appkit-driven-native-loop-design.md).
//!
//! The passive vsync ring: a display link on a thread of its own records
//! each vsync's `timestamp` and `targetTimestamp` (ms, on the
//! `CACurrentMediaTime` clock) into a ring, and wakes nothing else. The
//! loop's trace and the frame profile read it to place presents and turns
//! against the display (`ys_loop_vsyncs`). It starts on the first read, so
//! an app that never measures runs no link.
//!
//! The present ring: once the link runs, every window's present records when
//! it was committed and when Metal reported it shown (`note_present`, from
//! the drawable's presented handler), drained by `ys_loop_presents`.

use std::collections::VecDeque;
use std::ffi::{c_int, c_void};
use std::mem::size_of;
use std::sync::{LazyLock, Mutex, OnceLock};

use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};

use super::bridge::{main_autorelease, require};

/// Vsyncs kept: about four seconds at 120 Hz.
const VSYNCS_KEPT: usize = 512;

/// Presents kept between drains (a reader that falls behind loses the
/// oldest).
const PRESENTS_KEPT: usize = 512;

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    fn CACurrentMediaTime() -> f64;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopCommonModes: *const c_void;
    fn CFRunLoopRun();
}

/// `(timestamp, targetTimestamp)` of each vsync, ms, oldest first.
static VSYNCS: Mutex<VecDeque<(f64, f64)>> = Mutex::new(VecDeque::new());

/// `(committed, shown)` of each present since the last drain, ms.
static PRESENTS: Mutex<VecDeque<(f64, f64)>> = Mutex::new(VecDeque::new());

/// The link's start: `Ok` once it ticks on its thread, `Err` with why not.
static LINK: OnceLock<Result<(), String>> = OnceLock::new();

/// The `CACurrentMediaTime` clock, ms.
pub(crate) fn media_now_ms() -> f64 {
    unsafe { CACurrentMediaTime() * 1000.0 }
}

/// Whether presents are being recorded (the link was started).
pub(crate) fn recording_presents() -> bool {
    LINK.get().is_some_and(Result::is_ok)
}

/// Records one present: `committed` when it was handed to Core Animation,
/// `shown` when Metal reported it on screen (ms, media clock; 0 when it never
/// reached the screen). Any thread.
pub(crate) fn note_present(committed: f64, shown: f64) {
    if let Ok(mut ring) = PRESENTS.lock() {
        if ring.len() == PRESENTS_KEPT {
            ring.pop_front();
        }
        ring.push_back((committed, shown));
    }
}

extern "C" fn vsync_tick(_this: *mut AnyObject, _cmd: Sel, link: *mut AnyObject) {
    if link.is_null() {
        return;
    }
    let (timestamp, target): (f64, f64) =
        unsafe { (msg_send![link, timestamp], msg_send![link, targetTimestamp]) };
    if let Ok(mut ring) = VSYNCS.lock() {
        if ring.len() == VSYNCS_KEPT {
            ring.pop_front();
        }
        ring.push_back((timestamp * 1000.0, target * 1000.0));
    }
}

static VSYNC_TARGET_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreVsyncRing", class!(NSObject))
        .expect("YoreVsyncRing class registration");
    unsafe {
        builder.add_method(
            sel!(tick:),
            vsync_tick as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
        );
    }
    builder.register()
});

/// A retained Objective-C object handed to the link's thread, which owns it
/// from then on (it is never released: the link runs for the process).
struct Owned(*mut AnyObject);
unsafe impl Send for Owned {}

/// Makes the main screen's display link (on the main thread, as AppKit
/// requires) and runs it on a thread of its own, in common modes.
fn start_link() -> Result<(), String> {
    unsafe {
        let screen: *mut AnyObject = msg_send![class!(NSScreen), mainScreen];
        require(!screen.is_null(), "no main screen for the vsync link")?;
        let responds: bool =
            msg_send![screen, respondsToSelector: sel!(displayLinkWithTarget:selector:)];
        require(responds, "NSScreen has no display link (macOS 14 or later)")?;
        let target: *mut AnyObject = msg_send![*VSYNC_TARGET_CLASS, new];
        let link: *mut AnyObject =
            msg_send![screen, displayLinkWithTarget: target, selector: sel!(tick:)];
        require(!link.is_null(), "the vsync link was not made")?;
        // The link retains its target; the thread keeps the link.
        let _: *mut AnyObject = msg_send![link, retain];
        let _: () = msg_send![target, release];
        let owned = Owned(link);
        std::thread::Builder::new()
            .name("yore-vsync".into())
            .spawn(move || {
                let owned = owned;
                let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), currentRunLoop];
                let mode = kCFRunLoopCommonModes as *const AnyObject;
                let _: () = msg_send![owned.0, addToRunLoop: run_loop, forMode: mode];
                CFRunLoopRun();
            })
            .map_err(|error| format!("vsync thread: {error}"))?;
    }
    Ok(())
}

/// Copies the newest vsyncs, oldest first, into `out` as `(timestamp,
/// targetTimestamp)` pairs (ms, `CACurrentMediaTime` clock) and answers how
/// many pairs it wrote. The first call starts the link (main thread), so
/// that call answers 0. -1 when the host has no display link.
///
/// # Safety
/// `out` must be valid for `bytes` bytes of f64 writes (or null when `bytes`
/// is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_vsyncs(out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        LINK.get_or_init(start_link).clone()?;
        let ring = VSYNCS
            .lock()
            .map_err(|_| "vsync ring poisoned".to_string())?;
        let pairs = (bytes / (2 * size_of::<f64>())).min(ring.len());
        let skip = ring.len() - pairs;
        for (index, (timestamp, target)) in ring.iter().skip(skip).enumerate() {
            unsafe {
                *out.add(index * 2) = *timestamp;
                *out.add(index * 2 + 1) = *target;
            }
        }
        Ok(pairs as c_int)
    })
}

/// Moves the presents recorded since the last call, oldest first, into `out`
/// as `(committed, shown)` pairs (ms, media clock) and answers how many pairs
/// it wrote; any that do not fit stay for the next call. 0 until the link
/// runs (`ys_loop_vsyncs` starts it).
///
/// # Safety
/// `out` must be valid for `bytes` bytes of f64 writes (or null when `bytes`
/// is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_presents(out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let mut ring = PRESENTS
            .lock()
            .map_err(|_| "present ring poisoned".to_string())?;
        let pairs = (bytes / (2 * size_of::<f64>())).min(ring.len());
        for (index, (committed, shown)) in ring.drain(..pairs).enumerate() {
            unsafe {
                *out.add(index * 2) = committed;
                *out.add(index * 2 + 1) = shown;
            }
        }
        Ok(pairs as c_int)
    })
}

/// The `CACurrentMediaTime` clock, ms: the clock of the vsync and present
/// rings and of the windows' `nativeNow`.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_now() -> f64 {
    media_now_ms()
}
