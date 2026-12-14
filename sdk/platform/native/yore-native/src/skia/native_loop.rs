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

// ---------------------------------------------------------------------------
// The idle wait (`YORE_NATIVE_LOOP=appkit`): the main thread sleeps in
// CFRunLoop instead of the runtime's kqueue, so AppKit's own wakes (input,
// a menu, an expose) reach the app without a poll. One wait serves every
// runtime: Bun calls it through its idle-wait hook (`ys_loop_install`), and
// a runtime without one may call `ys_loop_wait` itself.
//
// The wait returns when the runtime's descriptor is readable, the timeout
// passes, or the app has input waiting (AppKit's queue or SDL's). Any other
// wake (an AppKit timer, a Core Animation commit) goes back to sleep inside
// CFRunLoop without returning to the runtime. JavaScript never runs inside it
// (`macos/script_guard.rs`).

use std::cell::Cell;
use std::ffi::c_char;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::macos::script_guard;

type CFRef = *mut c_void;
type CFFileDescriptorCallBack = extern "C" fn(CFRef, usize, *mut c_void);
type CFRunLoopObserverCallBack = extern "C" fn(CFRef, usize, *mut c_void);
// metal.rs declares the timer calls too; these match its signatures.
type CFRunLoopTimerCallBack = extern "C" fn(*mut c_void, *mut c_void);

#[repr(C)]
struct CFRunLoopTimerContext {
    version: isize,
    info: *mut c_void,
    retain: *const c_void,
    release: *const c_void,
    copy_description: *const c_void,
}

const K_CF_FILE_DESCRIPTOR_READ_CALLBACK: usize = 1;
const K_CF_RUN_LOOP_BEFORE_WAITING: usize = 1 << 5;
const K_CF_RUN_LOOP_AFTER_WAITING: usize = 1 << 6;
const K_CF_RUN_LOOP_RUN_FINISHED: i32 = 1;
const K_CF_RUN_LOOP_RUN_TIMED_OUT: i32 = 3;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopDefaultMode: *const c_void;
    fn CFRunLoopGetMain() -> CFRef;
    fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, after_source: u8) -> i32;
    fn CFRunLoopStop(run_loop: CFRef);
    fn CFRunLoopAddSource(run_loop: CFRef, source: CFRef, mode: *const c_void);
    fn CFRunLoopAddObserver(run_loop: CFRef, observer: CFRef, mode: *const c_void);
    fn CFFileDescriptorCreate(
        allocator: CFRef,
        fd: c_int,
        close_on_invalidate: u8,
        callout: CFFileDescriptorCallBack,
        context: *const c_void,
    ) -> CFRef;
    fn CFFileDescriptorEnableCallBacks(descriptor: CFRef, flags: usize);
    fn CFFileDescriptorCreateRunLoopSource(
        allocator: CFRef,
        descriptor: CFRef,
        order: isize,
    ) -> CFRef;
    fn CFFileDescriptorInvalidate(descriptor: CFRef);
    fn CFRunLoopObserverCreate(
        allocator: CFRef,
        activities: usize,
        repeats: u8,
        order: isize,
        callout: CFRunLoopObserverCallBack,
        context: *const c_void,
    ) -> CFRef;
    fn CFRunLoopTimerCreate(
        allocator: *const c_void,
        fire_date: f64,
        interval: f64,
        flags: usize,
        order: isize,
        callout: CFRunLoopTimerCallBack,
        context: *mut CFRunLoopTimerContext,
    ) -> CFRef;
    fn CFRunLoopTimerSetNextFireDate(timer: CFRef, fire_date: f64);
    fn CFRunLoopAddTimer(run_loop: CFRef, timer: CFRef, mode: *const c_void);
    fn CFAbsoluteTimeGetCurrent() -> f64;
    fn CFRelease(object: *const c_void);
}

unsafe extern "C" {
    fn SDL_AddEventWatch(
        filter: extern "C" fn(*mut c_void, *mut c_void) -> bool,
        userdata: *mut c_void,
    ) -> bool;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

/// `RTLD_DEFAULT`: search every image loaded into the process.
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

/// The idle wait's counters: waits, ended by the descriptor, by the timeout,
/// by input, wakes slept through (no reason to return), ms asleep, and ended
/// before sleeping because input was already queued.
#[derive(Clone, Copy, Default)]
struct WaitStats {
    waits: f64,
    descriptor: f64,
    timeout: f64,
    input: f64,
    slept_through: f64,
    asleep_ms: f64,
    pending: f64,
}

thread_local! {
    /// The runtime's descriptor and its run-loop source, made once per fd.
    static SOURCE: Cell<Option<(c_int, CFRef, CFRef)>> = const { Cell::new(None) };
    static OBSERVER: Cell<CFRef> = const { Cell::new(std::ptr::null_mut()) };
    /// Set while `CFRunLoopRunInMode` runs for the wait (the observer acts
    /// only then).
    static RUNNING: Cell<bool> = const { Cell::new(false) };
    static WOKE: Cell<bool> = const { Cell::new(false) };
    static READY: Cell<bool> = const { Cell::new(false) };
    /// The deadline's own run-loop timer, and whether it fired this wait.
    static TIMER: Cell<CFRef> = const { Cell::new(std::ptr::null_mut()) };
    static TIMED: Cell<bool> = const { Cell::new(false) };
    static STATS: Cell<WaitStats> = Cell::new(WaitStats::default());
    /// JavaScript's wake: called by the runtime once the wait returns for
    /// input (Bun's hook) and JavaScript may run.
    static WAKE: Cell<Option<extern "C" fn()>> = const { Cell::new(None) };
}

fn count(update: impl FnOnce(&mut WaitStats)) {
    STATS.with(|cell| {
        let mut stats = cell.get();
        update(&mut stats);
        cell.set(stats);
    });
}

extern "C" fn descriptor_ready(_descriptor: CFRef, _flags: usize, _info: *mut c_void) {
    READY.with(|cell| cell.set(true));
}

/// A distant fire date: the deadline timer, parked between waits.
const PARKED: f64 = 1.0e12;

extern "C" fn deadline_fired(_timer: CFRef, _info: *mut c_void) {
    if RUNNING.with(Cell::get) {
        TIMED.with(|cell| cell.set(true));
        unsafe { CFRunLoopStop(CFRunLoopGetMain()) };
    }
}

/// Whether the deadline is the wait's own run-loop timer (the default) or
/// `CFRunLoopRunInMode`'s timeout (`YORE_NATIVE_LOOP_TIMER=run`), kept to
/// A/B the two when a timer lands late.
fn own_deadline_timer() -> bool {
    thread_local! {
        static OWN: bool = std::env::var_os("YORE_NATIVE_LOOP_TIMER").is_none_or(|value| value != "run");
    }
    OWN.with(|own| *own)
}

/// Any wake ends the run at its next BeforeWaiting, not only a handled
/// source: an event another thread posts only calls `CFRunLoopWakeUp`, which
/// a returnAfterSourceHandled run would sleep through.
extern "C" fn observe(_observer: CFRef, activity: usize, _info: *mut c_void) {
    if !RUNNING.with(Cell::get) {
        return;
    }
    if activity == K_CF_RUN_LOOP_AFTER_WAITING {
        WOKE.with(|cell| cell.set(true));
    } else if activity == K_CF_RUN_LOOP_BEFORE_WAITING && WOKE.with(Cell::get) {
        unsafe { CFRunLoopStop(CFRunLoopGetMain()) };
    }
}

/// Watches `fd` from the main run loop's default mode (re-made when the
/// runtime's descriptor changes) and installs the wake observer once.
unsafe fn prepare(fd: c_int) {
    unsafe {
        let run_loop = CFRunLoopGetMain();
        let current = SOURCE.with(Cell::get);
        let descriptor = match current {
            Some((watched, descriptor, _)) if watched == fd => descriptor,
            _ => {
                if let Some((_, old, old_source)) = current {
                    CFFileDescriptorInvalidate(old);
                    CFRelease(old_source);
                    CFRelease(old);
                }
                let descriptor = CFFileDescriptorCreate(
                    std::ptr::null_mut(),
                    fd,
                    0,
                    descriptor_ready,
                    std::ptr::null(),
                );
                let source =
                    CFFileDescriptorCreateRunLoopSource(std::ptr::null_mut(), descriptor, 0);
                CFRunLoopAddSource(run_loop, source, kCFRunLoopDefaultMode);
                SOURCE.with(|cell| cell.set(Some((fd, descriptor, source))));
                descriptor
            }
        };
        // One-shot: armed again for every wait.
        CFFileDescriptorEnableCallBacks(descriptor, K_CF_FILE_DESCRIPTOR_READ_CALLBACK);
        if OBSERVER.with(Cell::get).is_null() {
            let observer = CFRunLoopObserverCreate(
                std::ptr::null_mut(),
                K_CF_RUN_LOOP_BEFORE_WAITING | K_CF_RUN_LOOP_AFTER_WAITING,
                1,
                0,
                observe,
                std::ptr::null(),
            );
            CFRunLoopAddObserver(run_loop, observer, kCFRunLoopDefaultMode);
            OBSERVER.with(|cell| cell.set(observer));
        }
        if TIMER.with(Cell::get).is_null() {
            // A run-loop timer is a mach timer the main thread itself waits
            // on, with no tolerance, where the run's own timeout is a
            // dispatch timer. Measured in a bare process, the two land
            // equally late (about 3 ms on a 20 ms timer, against 1 ms for
            // the runtime's kevent): process timer coalescing, not the path.
            let timer = CFRunLoopTimerCreate(
                std::ptr::null(),
                PARKED,
                PARKED,
                0,
                0,
                deadline_fired,
                std::ptr::null_mut(),
            );
            CFRunLoopAddTimer(run_loop, timer, kCFRunLoopDefaultMode);
            TIMER.with(|cell| cell.set(timer));
        }
    }
}

/// Set when SDL queues an event (any thread). Cleared as each wait begins:
/// what SDL queued before then, JavaScript's own pump has read.
static SDL_QUEUED: AtomicBool = AtomicBool::new(false);
static SDL_WATCHING: AtomicBool = AtomicBool::new(false);

extern "C" fn sdl_queued(_userdata: *mut c_void, _event: *mut c_void) -> bool {
    SDL_QUEUED.store(true, Ordering::Release);
    true
}

/// Whether input waits for the app that JavaScript has not read: an event
/// SDL queued since the wait began (a window delegate's resize or focus,
/// delivered inside the run loop) or one in AppKit's queue (looked at, not
/// taken). Not SDL's whole queue: events the app never takes out would end
/// every wait at once.
unsafe fn input_waiting() -> bool {
    unsafe {
        if SDL_QUEUED.load(Ordering::Acquire) {
            return true;
        }
        let app = crate::macos::ns_app();
        if app.is_null() {
            return false;
        }
        let past: *mut AnyObject = msg_send![class!(NSDate), distantPast];
        let mode = kCFRunLoopDefaultMode as *const AnyObject;
        let event: *mut AnyObject = msg_send![
            app,
            nextEventMatchingMask: usize::MAX,
            untilDate: past,
            inMode: mode,
            dequeue: false
        ];
        !event.is_null()
    }
}

/// The wait itself (main thread): 1 when it ended for input (JavaScript has
/// work), 0 for the descriptor or the timeout. `timeout_ms` < 0 waits with no
/// deadline.
unsafe fn wait(fd: c_int, timeout_ms: f64) -> c_int {
    let start = media_now_ms();
    let deadline = if timeout_ms < 0.0 {
        f64::INFINITY
    } else {
        start + timeout_ms
    };
    count(|stats| stats.waits += 1.0);
    unsafe { prepare(fd) };
    READY.with(|cell| cell.set(false));
    if !SDL_WATCHING.swap(true, Ordering::AcqRel) {
        unsafe { SDL_AddEventWatch(sdl_queued, std::ptr::null_mut()) };
    }
    SDL_QUEUED.store(false, Ordering::Release);
    script_guard::set_waiting(true);
    let mut result = 0;
    let mut slept = 0u32;
    // Input that reached the app while JavaScript ran (a run of the loop
    // inside the turn queued it) wakes nothing: its mach message is already
    // read. Look before sleeping, or the wait runs to its timeout over it.
    if objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) {
        count(|stats| {
            stats.input += 1.0;
            stats.pending += 1.0;
        });
        script_guard::set_waiting(false);
        debug_wait(start, "pending", 0);
        return 1;
    }
    let own_timer = own_deadline_timer() && deadline.is_finite();
    TIMED.with(|cell| cell.set(false));
    if own_timer {
        let fire = unsafe { CFAbsoluteTimeGetCurrent() } + (deadline - media_now_ms()) / 1000.0;
        unsafe { CFRunLoopTimerSetNextFireDate(TIMER.with(Cell::get), fire) };
    }
    let mut reason = "timeout";
    loop {
        // The descriptor's callback is one-shot and may have run inside an
        // input peek, outside the run below: never sleep over it.
        if READY.with(Cell::get) {
            count(|stats| stats.descriptor += 1.0);
            reason = "descriptor";
            break;
        }
        let left = deadline - media_now_ms();
        if left <= 0.0 {
            count(|stats| stats.timeout += 1.0);
            break;
        }
        WOKE.with(|cell| cell.set(false));
        RUNNING.with(|cell| cell.set(true));
        // A day stands for no deadline: the runtime's own timeout is finite.
        // With the deadline timer the run's timeout only backs it up.
        let backup = if own_timer { 0.05 } else { 0.0 };
        let seconds = (left / 1000.0 + backup).min(86_400.0);
        let ended = unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, 1) };
        RUNNING.with(|cell| cell.set(false));
        if TIMED.with(Cell::get) {
            count(|stats| stats.timeout += 1.0);
            break;
        }
        if READY.with(Cell::get) {
            count(|stats| stats.descriptor += 1.0);
            reason = "descriptor";
            break;
        }
        if ended == K_CF_RUN_LOOP_RUN_TIMED_OUT {
            count(|stats| stats.timeout += 1.0);
            break;
        }
        if ended == K_CF_RUN_LOOP_RUN_FINISHED {
            // No sources at all (cannot happen while the descriptor's is
            // added): treat it as the runtime's own wake.
            reason = "finished";
            break;
        }
        if objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) {
            count(|stats| stats.input += 1.0);
            result = 1;
            reason = "input";
            break;
        }
        slept += 1;
        count(|stats| stats.slept_through += 1.0);
    }
    if own_timer {
        unsafe { CFRunLoopTimerSetNextFireDate(TIMER.with(Cell::get), PARKED) };
    }
    script_guard::set_waiting(false);
    count(|stats| stats.asleep_ms += media_now_ms() - start);
    debug_wait(start, reason, slept);
    result
}

thread_local! {
    /// `YORE_NATIVE_LOOP_DEBUG=1`: one stderr line per idle wait.
    static DEBUG: bool = std::env::var_os("YORE_NATIVE_LOOP_DEBUG").is_some_and(|value| value == "1");
}

fn debug_wait(start: f64, reason: &str, slept: u32) {
    if DEBUG.with(|debug| *debug) {
        let now = media_now_ms();
        eprintln!(
            "[native-loop-wait] at={start:.1} ms={:.2} end={reason} slept={slept}",
            now - start
        );
    }
}

/// The shared idle wait, for a runtime that calls it itself: sleeps in the
/// main CFRunLoop until `fd` is readable, `timeout_ms` passes (< 0: none) or
/// input waits. 1 for input, 0 otherwise, -1 off the main thread.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_wait(fd: c_int, timeout_ms: f64) -> c_int {
    main_boundary_raw(|| unsafe { wait(fd, timeout_ms) })
}

/// The main-thread check without the error machinery: the wait runs inside
/// the runtime's tick, where nothing reads the native error.
fn main_boundary_raw(f: impl FnOnce() -> c_int) -> c_int {
    if !unsafe { crate::macos::is_main_thread() } {
        return -1;
    }
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(-1)
}

#[repr(C)]
struct Timespec {
    tv_sec: i64,
    tv_nsec: i64,
}

type IdleWait = extern "C" fn(*mut c_void, c_int, *const Timespec) -> c_int;
type IdleWake = extern "C" fn(*mut c_void);
type SetIdleWait = unsafe extern "C" fn(Option<IdleWait>, Option<IdleWake>, *mut c_void);

extern "C" fn bun_wait(_ctx: *mut c_void, fd: c_int, timeout: *const Timespec) -> c_int {
    let timeout_ms = if timeout.is_null() {
        -1.0
    } else {
        let timeout = unsafe { &*timeout };
        timeout.tv_sec as f64 * 1000.0 + timeout.tv_nsec as f64 / 1e6
    };
    main_boundary_raw(|| unsafe { wait(fd, timeout_ms) }).max(0)
}

extern "C" fn bun_wake(_ctx: *mut c_void) {
    if let Some(wake) = WAKE.with(Cell::get) {
        wake();
    }
}

/// The runtime's idle-wait hook (`us_loop_set_idle_wait`, a symbol of the
/// codebutler/bun fork), or why there is none.
fn idle_wait_hook() -> Result<SetIdleWait, String> {
    let symbol = unsafe { dlsym(RTLD_DEFAULT, c"us_loop_set_idle_wait".as_ptr()) };
    require(
        !symbol.is_null(),
        "this runtime has no us_loop_set_idle_wait (a stock Bun; the codebutler/bun fork has it)",
    )?;
    Ok(unsafe { std::mem::transmute::<*mut c_void, SetIdleWait>(symbol) })
}

/// Makes the main thread's idle wait this module's, through the runtime's
/// hook; `wake` is called (by the runtime, where JavaScript may run) after a
/// wait that ended for input. 1 on success; 0 with the error set when the
/// runtime has no hook.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_install(wake: Option<extern "C" fn()>) -> c_int {
    main_autorelease(0, || {
        let set = idle_wait_hook()?;
        require(wake.is_some(), "the idle wait needs a wake callback")?;
        WAKE.with(|cell| cell.set(wake));
        unsafe { set(Some(bun_wait), Some(bun_wake), std::ptr::null_mut()) };
        Ok(1)
    })
}

/// Gives the main thread's idle wait back to the runtime. 1 on success.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_uninstall() -> c_int {
    main_autorelease(0, || {
        let set = idle_wait_hook()?;
        unsafe { set(None, None, std::ptr::null_mut()) };
        WAKE.with(|cell| cell.set(None));
        Ok(1)
    })
}

/// The idle wait's counters, into `out` (f64s): waits, ended by the
/// descriptor, by the timeout, by input, wakes slept through, ms asleep,
/// calls into JavaScript refused inside the wait, waits that ended before
/// sleeping for input already queued. How many it wrote.
///
/// # Safety
/// `out` must be valid for `bytes` bytes of f64 writes (or null when `bytes`
/// is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_stats(out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let stats = STATS.with(Cell::get);
        let values = [
            stats.waits,
            stats.descriptor,
            stats.timeout,
            stats.input,
            stats.slept_through,
            stats.asleep_ms,
            script_guard::refusals() as f64,
            stats.pending,
        ];
        let written = (bytes / size_of::<f64>()).min(values.len());
        for (index, value) in values.iter().take(written).enumerate() {
            unsafe { *out.add(index) = *value };
        }
        Ok(written as c_int)
    })
}
