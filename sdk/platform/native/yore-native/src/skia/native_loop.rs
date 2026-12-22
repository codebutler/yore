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

use std::collections::{HashMap, VecDeque};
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
        #[cfg(target_os = "macos")]
        let screen: *mut AnyObject = msg_send![class!(NSScreen), mainScreen];
        #[cfg(target_os = "ios")]
        let screen: *mut AnyObject = msg_send![class!(UIScreen), mainScreen];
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
// passes, a window's display link ticked for a frame JavaScript wants (see
// "Frames from the display link" below), or the app has input JavaScript
// has not read: events in the app's
// own queue (`MetalApp::push_event`, from SDL's pump or a native callback),
// in SDL's queue, or in AppKit's. Any other wake (an AppKit timer, a Core
// Animation commit) goes back to sleep inside CFRunLoop without returning to
// the runtime. JavaScript never runs inside it (`apple/script_guard.rs`).

use std::cell::{Cell, RefCell};
use std::ffi::{CStr, c_char};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use super::sdl::{SDL_AddEventWatch, SDL_Event, SDL_RemoveEventWatch};
use crate::apple::script_guard;
use block2::RcBlock;

type CFRef = *mut c_void;
type CFFileDescriptorCallBack = extern "C" fn(CFRef, usize, *mut c_void);
type CFRunLoopObserverCallBack = extern "C" fn(CFRef, usize, *mut c_void);
const K_CF_FILE_DESCRIPTOR_READ_CALLBACK: usize = 1;
const K_CF_RUN_LOOP_ENTRY: usize = 1;
const K_CF_RUN_LOOP_BEFORE_WAITING: usize = 1 << 5;
const K_CF_RUN_LOOP_AFTER_WAITING: usize = 1 << 6;
const K_CF_RUN_LOOP_EXIT: usize = 1 << 7;
const K_CF_RUN_LOOP_RUN_FINISHED: i32 = 1;

// Gamepads: SDL reads them only when updated, and the wait does not pump.
// A GameController pad announces its changes and costs nothing while still;
// any other kind is polled (`pad_wake.rs`).
use super::pad_wake::{PadReading, PadWake};

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopDefaultMode: *const c_void;
    fn CFRunLoopGetMain() -> CFRef;
    fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, after_source: u8) -> i32;
    fn CFRunLoopStop(run_loop: CFRef);
    fn CFRunLoopAddSource(run_loop: CFRef, source: CFRef, mode: *const c_void);
    fn CFRunLoopRemoveSource(run_loop: CFRef, source: CFRef, mode: *const c_void);
    fn CFRunLoopAddObserver(run_loop: CFRef, observer: CFRef, mode: *const c_void);
    fn CFRunLoopRemoveObserver(run_loop: CFRef, observer: CFRef, mode: *const c_void);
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
    fn CFRunLoopObserverInvalidate(observer: CFRef);
    fn CFRelease(object: *const c_void);
}

unsafe extern "C" {
    fn SDL_UpdateJoysticks();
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

// --- Input JavaScript has not read -------------------------------------------

/// Bumped by every event queued for the app: each `MetalApp::push_event`
/// (SDL's pump, or a native callback such as VoiceOver's press, a file drop
/// or a quit request) and each event SDL queues (its watch). The wait reports
/// unread input once per value, so a runtime that, once woken, waits for a
/// paced turn before it reads is not woken again for the same input.
static INPUT_GEN: AtomicU64 = AtomicU64::new(0);
/// Bumped by each event SDL queues (`sdl_queued`).
static SDL_GEN: AtomicU64 = AtomicU64::new(0);
/// Set when SDL queues an event; cleared when the app's pump has drained
/// SDL's queue (`sdl_drained`), not before: an event SDL queued after a pump
/// stays unread until the next one.
static SDL_QUEUED: AtomicBool = AtomicBool::new(false);
static SDL_WATCHING: AtomicBool = AtomicBool::new(false);

/// An event was queued for JavaScript (`MetalApp::push_event`, main thread).
pub(crate) fn note_input() {
    INPUT_GEN.fetch_add(1, Ordering::AcqRel);
}

/// Read before the pump's last `SDL_PollEvent`: what `sdl_drained` compares.
pub(crate) fn sdl_generation() -> u64 {
    SDL_GEN.load(Ordering::Acquire)
}

/// The pump found SDL's queue empty after reading `seen`. Watches run before
/// SDL adds their event, so one that ran since `seen` (another thread's)
/// keeps the queue marked unread.
pub(crate) fn sdl_drained(seen: u64) {
    SDL_QUEUED.store(false, Ordering::Release);
    if SDL_GEN.load(Ordering::Acquire) != seen {
        SDL_QUEUED.store(true, Ordering::Release);
    }
}

/// The pump read AppKit's queue too: the next event there is a new one.
pub(crate) fn appkit_drained() {
    REPORTED_EVENT.with(|cell| cell.set(None));
}

/// One idle step of building stored GPU programs, ms (`precompile_programs`).
const PRECOMPILE_STEP_MS: f64 = 6.0;

// --- Gamepads that announce their changes -----------------------------------

/// Set by a GameController value-change handler (main queue, so the main
/// thread); taken by the wait, which then has SDL read the pads.
static PAD_CHANGED: AtomicBool = AtomicBool::new(false);
/// How many changes the handlers announced (the debug line's `fired`).
static PAD_FIRED: AtomicU64 = AtomicU64::new(0);

/// `GCPhysicalInputProfile.valueDidChangeHandler`: (profile, element).
type PadHandler = RcBlock<dyn Fn(*mut AnyObject, *mut AnyObject)>;

thread_local! {
    static PADS: Cell<PadWake> = Cell::new(PadWake::default());
    /// The one handler every watched profile holds (each copies it).
    static PAD_HANDLER: RefCell<Option<PadHandler>> = const { RefCell::new(None) };
    /// How many controllers' profiles hold the handler (the debug line's
    /// `watched`).
    static PADS_WATCHED: Cell<usize> = const { Cell::new(0) };
}

/// A pad announced a change. Its block runs from the main queue, which the
/// wait's run serves: the run then ends at its next BeforeWaiting
/// (`observe`), and the wait updates SDL.
fn pad_changed() {
    PAD_CHANGED.store(true, Ordering::Release);
    PAD_FIRED.fetch_add(1, Ordering::Relaxed);
}

/// Hears every connected GameController pad's changes (main thread). Called
/// when SDL opens a gamepad; setting the handler again is harmless. Returns
/// how many controllers now hold the handler: a pad counts as announcing only
/// when that covers it (`metal.rs`), so a controller this missed is polled
/// rather than left unread.
pub(crate) fn watch_controllers() -> usize {
    let Some(class) = AnyClass::get(c"GCController") else {
        return 0;
    };
    let handler = PAD_HANDLER.with(|cell| {
        cell.borrow_mut()
            .get_or_insert_with(|| {
                RcBlock::new(|_profile: *mut AnyObject, _element: *mut AnyObject| pad_changed())
            })
            .clone()
    });
    let watched = objc2::rc::autoreleasepool(|_| unsafe {
        let mut watched = 0;
        let controllers: *mut AnyObject = msg_send![class, controllers];
        if controllers.is_null() {
            return 0;
        }
        let count: usize = msg_send![controllers, count];
        for index in 0..count {
            let controller: *mut AnyObject = msg_send![controllers, objectAtIndex: index];
            if controller.is_null() {
                continue;
            }
            // `physicalInputProfile`: iOS 14, macOS 11.
            let responds: bool =
                msg_send![controller, respondsToSelector: sel!(physicalInputProfile)];
            if !responds {
                continue;
            }
            let profile: *mut AnyObject = msg_send![controller, physicalInputProfile];
            if profile.is_null() {
                continue;
            }
            let _: () = msg_send![profile, setValueDidChangeHandler: &*handler];
            watched += 1;
        }
        watched
    });
    PADS_WATCHED.with(|cell| cell.set(watched));
    watched
}

/// SDL is quitting, and its event watches go with it.
pub(crate) fn sdl_quitting() {
    SDL_WATCHING.store(false, Ordering::Release);
    SDL_QUEUED.store(false, Ordering::Release);
}

/// SDL's event watch (any thread). The generation moves before the flag is
/// set, so `sdl_drained` never clears a flag for an event it did not see.
unsafe extern "C" fn sdl_queued(_userdata: *mut c_void, _event: *mut SDL_Event) -> bool {
    SDL_GEN.fetch_add(1, Ordering::AcqRel);
    INPUT_GEN.fetch_add(1, Ordering::AcqRel);
    SDL_QUEUED.store(true, Ordering::Release);
    true
}

/// Watches SDL's queue while an app (and so SDL) is live.
fn watch_sdl() {
    if super::metal::live_input().is_some() && !SDL_WATCHING.swap(true, Ordering::AcqRel) {
        unsafe { SDL_AddEventWatch(Some(sdl_queued), std::ptr::null_mut()) };
    }
}

fn unwatch_sdl() {
    if SDL_WATCHING.swap(false, Ordering::AcqRel) {
        unsafe { SDL_RemoveEventWatch(Some(sdl_queued), std::ptr::null_mut()) };
    }
    SDL_QUEUED.store(false, Ordering::Release);
}

thread_local! {
    /// The runtime's descriptor and its run-loop source, made once per fd.
    static SOURCE: Cell<Option<(c_int, CFRef, CFRef)>> = const { Cell::new(None) };
    static OBSERVER: Cell<CFRef> = const { Cell::new(std::ptr::null_mut()) };
    /// Set while `CFRunLoopRunInMode` runs for the wait (the observer acts
    /// only then), and how deep runs are nested inside it: the observer stops
    /// the wait's own run, never one a callback runs inside it.
    static RUNNING: Cell<bool> = const { Cell::new(false) };
    static DEPTH: Cell<u32> = const { Cell::new(0) };
    static WOKE: Cell<bool> = const { Cell::new(false) };
    /// The input generation the wait last reported.
    static REPORTED_GEN: Cell<u64> = const { Cell::new(0) };
    /// The AppKit event the wait last reported: its object, type and
    /// timestamp (several events can share a timestamp: posted events and
    /// SDL's wakeup carry 0).
    static REPORTED_EVENT: Cell<Option<(usize, usize, u64)>> = const { Cell::new(None) };
    static READY: Cell<bool> = const { Cell::new(false) };
    static STATS: Cell<WaitStats> = Cell::new(WaitStats::default());
    /// JavaScript's wake: called by the runtime once the wait returns for
    /// input (Bun's hook) and JavaScript may run.
    static WAKE: Cell<Option<extern "C" fn()>> = const { Cell::new(None) };
    /// Whether the runtime's idle wait is this module's (`ys_loop_install`).
    static INSTALLED: Cell<bool> = const { Cell::new(false) };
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

/// Any wake ends the run at its next BeforeWaiting, not only a handled
/// source: an event another thread posts only calls `CFRunLoopWakeUp`, which
/// a returnAfterSourceHandled run would sleep through. Only the wait's own
/// run: a run a callback nests inside it (depth 2 and over) runs on.
extern "C" fn observe(_observer: CFRef, activity: usize, _info: *mut c_void) {
    if !RUNNING.with(Cell::get) {
        return;
    }
    let depth = DEPTH.with(Cell::get);
    match activity {
        K_CF_RUN_LOOP_ENTRY => DEPTH.with(|cell| cell.set(depth + 1)),
        K_CF_RUN_LOOP_EXIT => DEPTH.with(|cell| cell.set(depth.saturating_sub(1))),
        K_CF_RUN_LOOP_AFTER_WAITING if depth == 1 => WOKE.with(|cell| cell.set(true)),
        K_CF_RUN_LOOP_BEFORE_WAITING if depth == 1 && WOKE.with(Cell::get) => unsafe {
            CFRunLoopStop(CFRunLoopGetMain());
        },
        _ => {}
    }
}

/// Removes the runtime descriptor's source from the main run loop.
unsafe fn drop_source(source: Option<(c_int, CFRef, CFRef)>) {
    if let Some((_, descriptor, run_loop_source)) = source {
        unsafe {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), run_loop_source, kCFRunLoopCommonModes);
            CFFileDescriptorInvalidate(descriptor);
            CFRelease(run_loop_source);
            CFRelease(descriptor);
        }
    }
}

/// Watches `fd` (none when < 0) from the main run loop's common modes,
/// re-made when the runtime's descriptor changes, and installs the wake
/// observer and SDL's watch once.
unsafe fn prepare(fd: c_int) {
    unsafe {
        let run_loop = CFRunLoopGetMain();
        if fd >= 0 {
            let current = SOURCE.with(Cell::get);
            let descriptor = match current {
                Some((watched, descriptor, _)) if watched == fd => descriptor,
                _ => {
                    drop_source(current);
                    let descriptor = CFFileDescriptorCreate(
                        std::ptr::null_mut(),
                        fd,
                        0,
                        descriptor_ready,
                        std::ptr::null(),
                    );
                    let source =
                        CFFileDescriptorCreateRunLoopSource(std::ptr::null_mut(), descriptor, 0);
                    // Common modes, so AppKit's own nested loops (event
                    // tracking, a modal panel) serve the runtime too.
                    CFRunLoopAddSource(run_loop, source, kCFRunLoopCommonModes);
                    SOURCE.with(|cell| cell.set(Some((fd, descriptor, source))));
                    descriptor
                }
            };
            // One-shot: armed again for every wait.
            CFFileDescriptorEnableCallBacks(descriptor, K_CF_FILE_DESCRIPTOR_READ_CALLBACK);
        }
        if OBSERVER.with(Cell::get).is_null() {
            let observer = CFRunLoopObserverCreate(
                std::ptr::null_mut(),
                K_CF_RUN_LOOP_ENTRY
                    | K_CF_RUN_LOOP_BEFORE_WAITING
                    | K_CF_RUN_LOOP_AFTER_WAITING
                    | K_CF_RUN_LOOP_EXIT,
                1,
                0,
                observe,
                std::ptr::null(),
            );
            CFRunLoopAddObserver(run_loop, observer, kCFRunLoopDefaultMode);
            OBSERVER.with(|cell| cell.set(observer));
        }
    }
    watch_sdl();
}

/// Takes everything `prepare` added off the main run loop, and SDL's watch.
unsafe fn teardown() {
    unsafe {
        drop_source(SOURCE.with(|cell| cell.replace(None)));
        let observer = OBSERVER.with(|cell| cell.replace(std::ptr::null_mut()));
        if !observer.is_null() {
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, kCFRunLoopDefaultMode);
            CFRunLoopObserverInvalidate(observer);
            CFRelease(observer);
        }
    }
    unwatch_sdl();
}

/// Whether input waits for the app that JavaScript has not read, reported
/// once:
/// - events in the app's own queue or SDL's, once per input generation (a
///   pump inside JavaScript's turn may have moved input there after the turn
///   read the queue: a window's size check pumps, say);
/// - the event at the head of AppKit's queue (looked at, not taken), once
///   per event.
///
/// Once woken, JavaScript may not read until a paced turn's timer fires, and
/// the next wait must not return again for the same input meanwhile (that
/// spun the loop for the rest of the turn).
unsafe fn input_waiting() -> bool {
    let generation = INPUT_GEN.load(Ordering::Acquire);
    if generation != REPORTED_GEN.with(Cell::get) {
        let queued = super::metal::live_input().map_or(0, |(queued, _)| queued);
        let sdl = SDL_QUEUED.load(Ordering::Acquire);
        if queued > 0 || sdl {
            REPORTED_GEN.with(|cell| cell.set(generation));
            INPUT_KIND.with(|cell| cell.set(if queued > 0 { -2 } else { -1 }));
            return true;
        }
    }
    // AppKit's peek turns the run loop, which a held resize must not
    // (`resize_hold`); the pump leaves AppKit's queue alone meanwhile too.
    if super::metal::resize_hold().is_some() {
        return false;
    }
    // UIKit has no event queue to look at: its input reaches SDL's queue
    // from the run loop the wait turns, and is counted there.
    #[cfg(target_os = "ios")]
    return false;
    #[cfg(target_os = "macos")]
    unsafe {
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
        if event.is_null() {
            return false;
        }
        let kind: usize = msg_send![event, type];
        let at: f64 = msg_send![event, timestamp];
        let identity = Some((event as usize, kind, at.to_bits()));
        if REPORTED_EVENT.with(Cell::get) == identity {
            return false;
        }
        REPORTED_EVENT.with(|cell| cell.set(identity));
        INPUT_KIND.with(|cell| cell.set(kind as i64));
        true
    }
}

#[repr(C)]
struct PollFd {
    fd: c_int,
    events: i16,
    revents: i16,
}

const POLLIN: i16 = 0x1;

unsafe extern "C" {
    fn poll(fds: *mut PollFd, count: u32, timeout_ms: c_int) -> c_int;
}

/// Sleeps until `fd` is readable (true) or `ms` passes, without the run
/// loop. `fd` < 0 only sleeps.
unsafe fn readable(fd: c_int, ms: f64) -> bool {
    let timeout = ms.ceil().clamp(0.0, f64::from(c_int::MAX)) as c_int;
    let mut entry = PollFd {
        fd,
        events: POLLIN,
        revents: 0,
    };
    let (fds, count) = if fd < 0 {
        (std::ptr::null_mut(), 0)
    } else {
        (&raw mut entry, 1)
    };
    unsafe { poll(fds, count, timeout) > 0 && entry.revents & POLLIN != 0 }
}

/// Marks the thread as inside the wait for its lifetime: the guard refuses
/// calls into JavaScript, and the observer acts on the wait's runs. Dropped
/// on every way out, a panic included.
struct Waiting;

impl Waiting {
    fn enter() -> Self {
        script_guard::set_waiting(true);
        Waiting
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        RUNNING.with(|cell| cell.set(false));
        DEPTH.with(|cell| cell.set(0));
        script_guard::set_waiting(false);
    }
}

/// The wait itself (main thread): 1 when it ended for input (JavaScript has
/// work), 0 for the descriptor or the timeout. `fd` < 0 watches no
/// descriptor; `timeout_ms` < 0 waits with no deadline.
unsafe fn wait(fd: c_int, timeout_ms: f64) -> c_int {
    let start = media_now_ms();
    let deadline = if timeout_ms < 0.0 {
        f64::INFINITY
    } else {
        start + timeout_ms
    };
    count(|stats| stats.waits += 1.0);
    let _waiting = Waiting::enter();
    unsafe { prepare(fd) };
    READY.with(|cell| cell.set(false));
    let queued = super::metal::live_input().map_or(0, |(queued, _)| queued);
    // Input that reached the app while JavaScript ran (a run of the loop
    // inside the turn queued it) wakes nothing: its mach message is already
    // read. Look before sleeping, or the wait runs to its timeout over it.
    if objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) || frame_waiting() {
        count(|stats| {
            stats.input += 1.0;
            stats.pending += 1.0;
        });
        debug_wait(start, "pending", 0, queued);
        return 1;
    }
    let mut reason = "timeout";
    let mut slept = 0u32;
    loop {
        // The descriptor's callback is one-shot and may have run inside an
        // input peek, outside the run below: never sleep over it.
        if READY.with(Cell::get) {
            reason = "descriptor";
            break;
        }
        let left = deadline - media_now_ms();
        if left <= 0.0 {
            break;
        }
        let pads = super::metal::live_input().map_or(PadReading::None, |(_, pads)| pads);
        // A change announced outside a run (while JavaScript ran) is read now.
        if PAD_CHANGED.swap(false, Ordering::AcqRel) && pads != PadReading::None {
            PADS.with(|cell| {
                let mut wake = cell.get();
                wake.changed(media_now_ms());
                cell.set(wake);
            });
            unsafe { SDL_UpdateJoysticks() };
            if objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) {
                reason = "input";
                break;
            }
        }
        // Stored GPU programs are built while idle, a short step at a time
        // with input checked between steps, so no frame meets them unbuilt
        // (#2905). While any are left the run below only turns the loop.
        // Launch has already warmed Metal's cache for them on background
        // threads (`ProgramCache::warm`, bindings.cc, #2927), so each step
        // is cheap; until that warm-up ends a step does nothing.
        let programs_left = super::metal::precompile_programs(PRECOMPILE_STEP_MS);
        if programs_left > 0 && objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) {
            reason = "input";
            break;
        }
        // The app's own deadlines (a quit request's expiry) are kept here,
        // not at JavaScript's next turn.
        let expiry = super::metal::native_expiries()
            .map_or(f64::INFINITY, |at| (at - media_now_ms()).max(0.0));
        let pad_limit = PADS
            .with(Cell::get)
            .run_limit(pads, media_now_ms())
            .unwrap_or(f64::INFINITY);
        let run_ms = left.min(expiry).min(pad_limit).min(if programs_left > 0 {
            0.0
        } else {
            f64::INFINITY
        });
        let polling = run_ms < left;
        if let Some(hold_ends) = super::metal::resize_hold() {
            // A window owes the frame of a held resize: turning the run loop
            // now could let AppKit's animation apply its next step under
            // that frame (`MetalApp::pump`). Sleep on the descriptor alone,
            // as the runtime's own wait does, until the hold expires; the
            // frame's present ends it sooner, from JavaScript's turn.
            let ms = run_ms.min((hold_ends - media_now_ms()).max(0.0));
            if unsafe { readable(fd, ms) } {
                reason = "descriptor";
                break;
            }
            if unsafe { input_waiting() } || frame_waiting() {
                reason = "input";
                break;
            }
            continue;
        }
        WOKE.with(|cell| cell.set(false));
        DEPTH.with(|cell| cell.set(0));
        RUNNING.with(|cell| cell.set(true));
        // A day stands for no deadline: the runtime's own timeout is finite.
        let seconds = (run_ms / 1000.0).min(86_400.0);
        let ended = unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, 1) };
        RUNNING.with(|cell| cell.set(false));
        let announced = PAD_CHANGED.swap(false, Ordering::AcqRel);
        let now = media_now_ms();
        if PADS.with(Cell::get).should_update(pads, now, announced) {
            if announced {
                PADS.with(|cell| {
                    let mut wake = cell.get();
                    wake.changed(now);
                    cell.set(wake);
                });
            }
            // Their events reach SDL's queue, and so its watch.
            unsafe { SDL_UpdateJoysticks() };
        }
        if READY.with(Cell::get) {
            reason = "descriptor";
            break;
        }
        if objc2::rc::autoreleasepool(|_| unsafe { input_waiting() }) || frame_waiting() {
            reason = "input";
            break;
        }
        if ended == K_CF_RUN_LOOP_RUN_FINISHED {
            // No sources at all (cannot happen while the descriptor's is
            // added): treat it as the runtime's own wake.
            reason = "finished";
            break;
        }
        if media_now_ms() >= deadline {
            break;
        }
        // A wake with nothing for the runtime, not the end of a run cut
        // short for gamepads or an expiry.
        if !polling || WOKE.with(Cell::get) {
            slept += 1;
            count(|stats| stats.slept_through += 1.0);
        }
    }
    // Every way out looks once more: what the run's last callout queued (an
    // SDL window event, a native push) must not wait for the next wait.
    let result = if reason == "input"
        || objc2::rc::autoreleasepool(|_| unsafe { input_waiting() })
        || frame_waiting()
    {
        count(|stats| stats.input += 1.0);
        1
    } else {
        0
    };
    match reason {
        "descriptor" => count(|stats| stats.descriptor += 1.0),
        "timeout" => count(|stats| stats.timeout += 1.0),
        _ => {}
    }
    count(|stats| stats.asleep_ms += media_now_ms() - start);
    if result == 1 && reason != "input" {
        debug_wait(start, &format!("{reason}+input"), slept, queued);
    } else {
        debug_wait(start, reason, slept, queued);
    }
    result
}

thread_local! {
    /// `YORE_NATIVE_LOOP_DEBUG=1`: one stderr line per idle wait, naming the
    /// input that ended it (an NSEventType; -1 SDL's queue, -2 the app's own,
    /// -3 a display-link tick)
    /// and how many events waited in the app's queue as it began and ended.
    static DEBUG: bool = std::env::var_os("YORE_NATIVE_LOOP_DEBUG").is_some_and(|value| value == "1");
    static INPUT_KIND: Cell<i64> = const { Cell::new(0) };
}

fn debug_wait(start: f64, reason: &str, slept: u32, queued_at_start: usize) {
    if DEBUG.with(|debug| *debug) {
        let now = media_now_ms();
        let (queued, pads) = super::metal::live_input().unwrap_or((0, PadReading::None));
        eprintln!(
            "[native-loop-wait] at={start:.1} ms={:.2} end={reason} slept={slept} input={} events={queued_at_start}/{queued} sdl={} pads={} watched={} fired={}",
            now - start,
            INPUT_KIND.with(Cell::get),
            u8::from(SDL_QUEUED.load(Ordering::Acquire)),
            pads.label(),
            PADS_WATCHED.with(Cell::get),
            PAD_FIRED.load(Ordering::Relaxed),
        );
    }
    INPUT_KIND.with(|cell| cell.set(0));
}

/// The shared idle wait, for a runtime that calls it itself: sleeps in the
/// main CFRunLoop until `fd` is readable (none when < 0), `timeout_ms` passes
/// (< 0: none) or input waits. 1 for input, 0 otherwise, -1 off the main
/// thread or when the wait failed.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_wait(fd: c_int, timeout_ms: f64) -> c_int {
    main_boundary_raw(|| unsafe { wait(fd, timeout_ms) })
}

/// The main-thread check without the error machinery: the wait runs inside
/// the runtime's tick, where nothing reads the native error.
fn main_boundary_raw(f: impl FnOnce() -> c_int) -> c_int {
    if !unsafe { crate::apple::is_main_thread() } {
        return -1;
    }
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or(-1)
}

#[repr(C)]
struct Timespec {
    tv_sec: i64,
    tv_nsec: i64,
}

// The runtime's hook, version 2 (codebutler/bun: `us_loop_set_idle_wait_v2`
// in packages/bun-usockets/src/libusockets.h). The version is in the name: a
// runtime whose hook has another signature has no symbol of this name.
type IdleWait = extern "C" fn(*mut c_void, *mut c_void, c_int, *const Timespec) -> c_int;
type IdleWake = extern "C" fn(*mut c_void, *mut c_void);
type SetIdleWait = unsafe extern "C" fn(Option<IdleWait>, Option<IdleWake>, *mut c_void) -> c_int;
const HOOK: &CStr = c"us_loop_set_idle_wait_v2";
/// The first version's name, which only says why a runtime is refused.
const HOOK_V1: &CStr = c"us_loop_set_idle_wait";

/// Bun's wait for the loop it installed this on (the thread's own: the hook
/// never calls it for another loop, such as `spawnSync`'s).
extern "C" fn bun_wait(
    _ctx: *mut c_void,
    _loop: *mut c_void,
    fd: c_int,
    timeout: *const Timespec,
) -> c_int {
    let timeout_ms = if timeout.is_null() {
        -1.0
    } else {
        let timeout = unsafe { &*timeout };
        timeout.tv_sec as f64 * 1000.0 + timeout.tv_nsec as f64 / 1e6
    };
    let result = main_boundary_raw(|| unsafe { wait(fd, timeout_ms) });
    if result < 0 {
        // Never return at once again and again (a spin): give the wait back
        // to the runtime, whose own kqueue wait sleeps, and say so once.
        degrade("the idle wait failed");
        return 0;
    }
    result
}

extern "C" fn bun_wake(_ctx: *mut c_void, _loop: *mut c_void) {
    if let Some(wake) = WAKE.with(Cell::get) {
        wake();
    }
}

/// The runtime's idle-wait hook, or why there is none.
fn idle_wait_hook() -> Result<SetIdleWait, String> {
    let symbol = unsafe { dlsym(RTLD_DEFAULT, HOOK.as_ptr()) };
    if symbol.is_null() {
        let older = unsafe { dlsym(RTLD_DEFAULT, HOOK_V1.as_ptr()) };
        return Err(if older.is_null() {
            "this runtime has no us_loop_set_idle_wait_v2 (a stock Bun; the codebutler/bun fork has it)".to_string()
        } else {
            "this runtime's idle-wait hook is an older version (us_loop_set_idle_wait); this build needs us_loop_set_idle_wait_v2".to_string()
        });
    }
    Ok(unsafe { std::mem::transmute::<*mut c_void, SetIdleWait>(symbol) })
}

/// Gives the idle wait back to the runtime after a failure.
fn degrade(why: &str) {
    if !INSTALLED.with(|cell| cell.replace(false)) {
        return;
    }
    if let Ok(set) = idle_wait_hook() {
        unsafe { set(None, None, std::ptr::null_mut()) };
    }
    WAKE.with(|cell| cell.set(None));
    eprintln!("[native-loop] polling: {why}; the runtime's own wait takes over");
}

/// Makes the main thread's idle wait this module's, through the runtime's
/// hook; `wake` is called (by the runtime, where JavaScript may run) after a
/// wait that ended for input. 1 on success; 0 with the error set when the
/// runtime has no hook of this version.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_install(wake: Option<extern "C" fn()>) -> c_int {
    main_autorelease(0, || {
        let set = idle_wait_hook()?;
        require(wake.is_some(), "the idle wait needs a wake callback")?;
        WAKE.with(|cell| cell.set(wake));
        let installed = unsafe { set(Some(bun_wait), Some(bun_wake), std::ptr::null_mut()) };
        if installed != 1 {
            WAKE.with(|cell| cell.set(None));
            return Err("the runtime has no event loop on this thread".to_string());
        }
        INSTALLED.with(|cell| cell.set(true));
        watch_sdl();
        Ok(1)
    })
}

/// Gives the main thread's idle wait back to the runtime and takes the wait's
/// run-loop source, observer and SDL watch away. 1 on success.
#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_uninstall() -> c_int {
    main_autorelease(0, || {
        if INSTALLED.with(|cell| cell.replace(false)) {
            let set = idle_wait_hook()?;
            unsafe { set(None, None, std::ptr::null_mut()) };
        }
        WAKE.with(|cell| cell.set(None));
        unsafe { teardown() };
        Ok(1)
    })
}

/// The idle wait's counters, into `out` (f64s): waits, ended by the
/// descriptor, by the timeout, by input, wakes slept through, ms asleep,
/// calls into JavaScript refused inside the wait, waits that ended before
/// sleeping for input already queued, 1 while the runtime's idle wait is
/// this module's (0 once it failed and gave it back), display-link ticks
/// received, and waits that ended for a tick. How many it wrote.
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
            if INSTALLED.with(Cell::get) { 1.0 } else { 0.0 },
            FRAME_TICKS.with(Cell::get),
            FRAME_WAKES.with(Cell::get),
        ];
        let written = (bytes / size_of::<f64>()).min(values.len());
        for (index, value) in values.iter().take(written).enumerate() {
            unsafe { *out.add(index) = *value };
        }
        Ok(written as c_int)
    })
}

// ---------------------------------------------------------------------------
// Frames from the display link (slice 3, `YORE_NATIVE_LOOP=appkit`): each
// window has a display link of its own (`NSView` `displayLinkWithTarget:
// selector:`, macOS 14), on the main run loop in the common modes, paused
// unless JavaScript wants frames (`ys_window_frame_rate`). A tick only
// records its vsync and target and counts a new generation; the idle wait
// returns for a generation it has not reported (as for input), so the
// runtime wakes JavaScript, which reads the newest tick (`ys_loop_frame`)
// and draws the frame for its target. Ticks of several windows for one
// vsync are one generation. Windows on screens out of phase, or at
// different rates, tick at different times, and each such tick wakes the
// loop: every link keeps its own newest tick (`ys_window_frame`), and a turn
// draws only the windows whose own screen has a vsync they have not
// committed for (frame-due.ts). Nothing here calls JavaScript: a tick may
// fire inside the wait, or inside a pump that turns the run loop.

/// `CAFrameRateRange`: the rates a display link may tick at, Hz.
#[repr(C)]
#[derive(Clone, Copy)]
struct FrameRateRange {
    minimum: f32,
    maximum: f32,
    preferred: f32,
}

unsafe impl objc2::Encode for FrameRateRange {
    const ENCODING: objc2::Encoding = objc2::Encoding::Struct(
        "CAFrameRateRange",
        &[f32::ENCODING, f32::ENCODING, f32::ENCODING],
    );
}

/// Bumped by each tick for a vsync later than the newest one recorded.
static FRAME_GEN: AtomicU64 = AtomicU64::new(0);

thread_local! {
    /// The newest tick: its vsync (`timestamp`) and the vsync a frame drawn
    /// now is shown at (`targetTimestamp`), ms on the media clock. With
    /// screens at different rates, a later tick's target may be earlier than
    /// this one's (the loop's scheduler only moves forward).
    static FRAME_TICK: Cell<(f64, f64)> = const { Cell::new((0.0, 0.0)) };
    /// The frame generation the wait last reported.
    static REPORTED_FRAME: Cell<u64> = const { Cell::new(0) };
    /// Ticks received (any window's, each vsync's repeats included), and
    /// waits that ended for a tick.
    static FRAME_TICKS: Cell<f64> = const { Cell::new(0.0) };
    static FRAME_WAKES: Cell<f64> = const { Cell::new(0.0) };
    /// Each link's own newest tick (by the link's address): its vsync and
    /// target, ms. Windows on screens out of phase, or at different rates,
    /// tick at different times; a window is drawn for its own screen's
    /// vsync (`ys_window_frame`), not for whichever tick woke the loop.
    static LINK_TICKS: RefCell<HashMap<usize, (f64, f64)>> = RefCell::new(HashMap::new());
}

/// The newest tick of `link` (`make_frame_link`): its vsync and target, ms
/// on the media clock, or zeros before its first.
pub(crate) fn link_tick(link: *mut AnyObject) -> (f64, f64) {
    LINK_TICKS.with(|ticks| {
        ticks
            .borrow()
            .get(&(link as usize))
            .copied()
            .unwrap_or((0.0, 0.0))
    })
}

extern "C" fn frame_tick(_this: *mut AnyObject, _cmd: Sel, link: *mut AnyObject) {
    if link.is_null() {
        return;
    }
    let (timestamp, target): (f64, f64) =
        unsafe { (msg_send![link, timestamp], msg_send![link, targetTimestamp]) };
    let (timestamp, target) = (timestamp * 1000.0, target * 1000.0);
    FRAME_TICKS.with(|cell| cell.set(cell.get() + 1.0));
    LINK_TICKS.with(|ticks| {
        ticks
            .borrow_mut()
            .insert(link as usize, (timestamp, target));
    });
    let (newest, _) = FRAME_TICK.with(Cell::get);
    if !new_vsync(newest, timestamp) {
        return;
    }
    FRAME_TICK.with(|cell| cell.set((timestamp, target)));
    FRAME_GEN.fetch_add(1, Ordering::AcqRel);
}

/// Whether a tick for `vsync` is a new frame, after the newest vsync a tick
/// was recorded for (ms). Another window's tick for the same vsync (one
/// screen) is the same frame. A tick for a later vsync of another screen is a
/// new frame even when its target is not after the newest target: a 60 Hz
/// screen's target lies a whole 16.7 ms ahead, and compared by target a
/// 120 Hz screen's ticks before it would be dropped, halving that screen.
fn new_vsync(newest: f64, vsync: f64) -> bool {
    vsync > newest + 0.5
}

static FRAME_TARGET_CLASS: LazyLock<&'static AnyClass> = LazyLock::new(|| {
    let mut builder = ClassBuilder::new(c"YoreFrameLink", class!(NSObject))
        .expect("YoreFrameLink class registration");
    unsafe {
        builder.add_method(
            sel!(tick:),
            frame_tick as extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
        );
    }
    builder.register()
});

/// Whether a tick waits that the wait has not reported, reported once: a
/// runtime that, once woken, is not ready to draw yet is not woken again
/// for the same frame.
fn frame_waiting() -> bool {
    let generation = FRAME_GEN.load(Ordering::Acquire);
    if generation == REPORTED_FRAME.with(Cell::get) {
        return false;
    }
    REPORTED_FRAME.with(|cell| cell.set(generation));
    INPUT_KIND.with(|cell| cell.set(-3));
    FRAME_WAKES.with(|cell| cell.set(cell.get() + 1.0));
    true
}

/// A paused display link for `ns_window`'s content view, retained (released
/// by `drop_frame_link`), or null when the view has none (before macOS 14).
/// Main thread.
///
/// On iOS the link is `CADisplayLink`'s own, on the main screen (an iOS
/// window has no other).
pub(crate) unsafe fn make_frame_link(ns_window: *mut AnyObject) -> *mut AnyObject {
    unsafe {
        #[cfg(target_os = "macos")]
        let view: *mut AnyObject = msg_send![ns_window, contentView];
        #[cfg(target_os = "ios")]
        let view: *mut AnyObject = {
            let _ = ns_window;
            class!(CADisplayLink) as *const AnyClass as *mut AnyObject
        };
        if view.is_null() {
            return std::ptr::null_mut();
        }
        let responds: bool =
            msg_send![view, respondsToSelector: sel!(displayLinkWithTarget:selector:)];
        if !responds {
            return std::ptr::null_mut();
        }
        let target: *mut AnyObject = msg_send![*FRAME_TARGET_CLASS, new];
        let link: *mut AnyObject =
            msg_send![view, displayLinkWithTarget: target, selector: sel!(tick:)];
        // The link retains its target.
        let _: () = msg_send![target, release];
        if link.is_null() {
            return std::ptr::null_mut();
        }
        let _: *mut AnyObject = msg_send![link, retain];
        let _: () = msg_send![link, setPaused: true];
        let run_loop: *mut AnyObject = msg_send![class!(NSRunLoop), mainRunLoop];
        // Common modes: AppKit's own loops (a menu, a live resize) keep it
        // ticking, for slice 4 to draw there.
        let mode = kCFRunLoopCommonModes as *const AnyObject;
        let _: () = msg_send![link, addToRunLoop: run_loop, forMode: mode];
        link
    }
}

/// Stops and releases a link `make_frame_link` made.
pub(crate) unsafe fn drop_frame_link(link: *mut AnyObject) {
    if link.is_null() {
        return;
    }
    LINK_TICKS.with(|ticks| {
        ticks.borrow_mut().remove(&(link as usize));
    });
    unsafe {
        let _: () = msg_send![link, invalidate];
        let _: () = msg_send![link, release];
    }
}

/// Pauses a frame link (`level` 0) or runs it at the display's fastest rate
/// (`max_hz`: ProMotion's 120 Hz), which the loop only asks for while
/// something needs frames. AppKit picks the rate within the range the
/// display can give.
pub(crate) unsafe fn set_frame_link_rate(link: *mut AnyObject, level: c_int, max_hz: f64) {
    if link.is_null() {
        return;
    }
    unsafe {
        if level <= 0 {
            let _: () = msg_send![link, setPaused: true];
            return;
        }
        let max = if max_hz > 0.0 { max_hz as f32 } else { 60.0 };
        let range = FrameRateRange {
            minimum: max.min(80.0),
            maximum: max,
            preferred: max,
        };
        let _: () = msg_send![link, setPreferredFrameRateRange: range];
        let _: () = msg_send![link, setPaused: false];
    }
}

/// The preferred maximum rate of `link`'s range (Hz), or 0 for no link.
/// Main thread.
pub(crate) fn frame_link_max_hz(link: *mut AnyObject) -> f64 {
    if link.is_null() {
        return 0.0;
    }
    let range: FrameRateRange = unsafe { msg_send![link, preferredFrameRateRange] };
    f64::from(range.maximum)
}

/// The newest display-link tick, into `out` (f64s): its generation (it
/// moves once per new vsync; JavaScript compares it with the last one it
/// drew for), its vsync and its target (ms, media clock), and 1 while a
/// window owes the frame of a held resize (no tick comes until that frame
/// is drawn: the wait does not turn the run loop meanwhile, `resize_hold`).
/// How many it wrote.
///
/// # Safety
/// `out` must be valid for `bytes` bytes of f64 writes (or null when `bytes`
/// is 0).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_frame(out: *mut f64, bytes: usize) -> c_int {
    main_autorelease(-1, || {
        let (timestamp, target) = FRAME_TICK.with(Cell::get);
        let held = super::metal::resize_hold().is_some();
        let values = [
            FRAME_GEN.load(Ordering::Acquire) as f64,
            timestamp,
            target,
            if held { 1.0 } else { 0.0 },
        ];
        let written = (bytes / size_of::<f64>()).min(values.len());
        for (index, value) in values.iter().take(written).enumerate() {
            unsafe { *out.add(index) = *value };
        }
        Ok(written as c_int)
    })
}

#[cfg(test)]
mod frame_tests {
    use super::new_vsync;

    // Every tick of a 120 Hz screen (from 0) and a 60 Hz one (from 3), in
    // arrival order: each screen's vsyncs are each a new frame.
    #[test]
    fn mixed_rates_each_wake_for_every_vsync_of_their_own() {
        let mut ticks: Vec<(f64, char)> = Vec::new();
        for n in 0..24 {
            ticks.push((n as f64 * 1000.0 / 120.0, 'a'));
        }
        for n in 0..12 {
            ticks.push((3.0 + n as f64 * 1000.0 / 60.0, 'b'));
        }
        ticks.sort_by(|x, y| x.0.total_cmp(&y.0));
        let mut newest = -1.0;
        let (mut a, mut b) = (0, 0);
        for (vsync, screen) in ticks {
            if new_vsync(newest, vsync) {
                newest = vsync;
                if screen == 'a' {
                    a += 1;
                } else {
                    b += 1;
                }
            }
        }
        assert_eq!((a, b), (24, 12));
    }

    // Two windows on one screen tick for the same vsync: one frame.
    #[test]
    fn one_screen_two_windows_is_one_frame() {
        assert!(new_vsync(-1.0, 100.0));
        assert!(!new_vsync(100.0, 100.0));
        assert!(!new_vsync(100.0, 100.2));
        assert!(new_vsync(100.0, 108.3));
    }
}
