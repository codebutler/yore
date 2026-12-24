//! The window ABI (`abi.ts`) on Linux: borderless SDL3 windows, each drawn by
//! Skia through one GLES context. A standalone app runs it as a Wayland
//! client; the compositor runs it on the display itself or nested in another
//! session. `skia/metal.rs` is the macOS counterpart, and every call and event
//! number means the same in both.
//!
//! What Wayland decides instead of the client: a toplevel has no global place
//! (`ys_window_set_rect` sizes it, and places a popup in its parent), and the
//! compositor moves and resizes it from the frame's hit regions
//! (`ys_window_set_hit_regions`: SDL answers a press there with
//! `xdg_toplevel.move`/`resize`).
//!
//! A window draws into a texture of its own that outlives the swap, so a frame
//! can repaint only what changed (buffer age 1, `docs/skia-output-damage.md`).

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::mem::size_of;
use std::os::fd::RawFd;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::rc::{Rc, Weak};
use std::sync::Arc;

use crate::input::{
    yore_input_normalize_sdl_modifiers, yore_input_normalize_sdl_pinch, yore_input_sdl_key_location,
};
use crate::skia::bridge::*;
use crate::skia::sdl::*;

use super::accessibility::{Reader, Signal};
use super::display;
use super::dropped::{Answer, Dropped};
use super::gl::{self, Output};
use super::late;
use super::wake::{FdWake, Wake};

const TAG_LINUX_APP: u32 = 1;

const WINDOW_BORDERLESS: c_int = 1 << 0;
const WINDOW_RESIZABLE: c_int = 1 << 1;
const WINDOW_UTILITY: c_int = 1 << 2;
const WINDOW_POPUP_MENU: c_int = 1 << 3;
const WINDOW_TOOLTIP: c_int = 1 << 4;
const WINDOW_HIDDEN: c_int = 1 << 5;
const WINDOW_SEE_THROUGH: c_int = 1 << 6;
const WINDOW_NO_KEYBOARD: c_int = 1 << 7;

// SDL_GLAttr
const GL_RED_SIZE: c_int = 0;
const GL_GREEN_SIZE: c_int = 1;
const GL_BLUE_SIZE: c_int = 2;
const GL_ALPHA_SIZE: c_int = 3;
const GL_DEPTH_SIZE: c_int = 6;
const GL_STENCIL_SIZE: c_int = 7;
const GL_CONTEXT_MAJOR_VERSION: c_int = 17;
const GL_CONTEXT_MINOR_VERSION: c_int = 18;
const GL_CONTEXT_PROFILE_MASK: c_int = 20;
const GL_CONTEXT_PROFILE_ES: c_int = 4;

const SYSTEM_THEME_DARK: c_int = 2;

/// CLOCK_MONOTONIC in ms: the clock of every time this library reports.
pub(super) fn now_ms() -> f64 {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) };
    time.tv_sec as f64 * 1e3 + time.tv_nsec as f64 / 1e6
}

/// How many events wait to be read before some are dropped.
const MOST_EVENTS: usize = 8192;

/// One event as `ys_app_event` gives it (`abi.ts`).
pub(super) struct Event {
    pub values: [f64; 16],
    pub text: Vec<u8>,
}

impl Event {
    pub fn new() -> Self {
        Self {
            values: [0.0; 16],
            text: Vec::new(),
        }
    }

    /// One file of the drop that this ends.
    fn file(&self, path: Vec<u8>) -> Self {
        let mut file = Self::new();
        file.values = self.values;
        file.values[0] = 15.0;
        file.values[4] = 0.0;
        file.text = path;
        file
    }

    /// Says that a drop was let go here, its files and this still to come.
    /// `number`, in both, says that they are the same one.
    fn let_go(&mut self, number: u32) -> Self {
        self.values[5] = f64::from(number);
        let mut held = Self::new();
        held.values = self.values;
        held.values[0] = 43.0;
        held.values[12] = 0.0;
        held
    }

    /// Whether a full queue may do without it: it only begins something, or
    /// the next of its kind says it anew. What ends something (a key or a
    /// button let go, the focus lost), a close, a size and a frame that may be
    /// drawn are said once, and always kept.
    fn may_be_missed(&self) -> bool {
        match self.values[0] as u32 {
            // The pointer moves, presses or scrolls; text.
            2 | 3 | 5 | 8 => true,
            // A key held down says so again. Its press counts: Caps Lock would
            // stay the wrong way round, and Ctrl+C become a "c".
            6 => self.values[9] != 0.0,
            // Text being composed, unless it is over.
            9 => !self.text.is_empty(),
            // A drag's place, a window's place.
            14 | 28 => true,
            // What a screen reader asks for.
            17..=21 => true,
            // A gamepad's button goes down.
            24 => self.values[4] != 0.0,
            // A finger comes down or moves.
            39 => self.values[4] == 1.0 || self.values[4] == 2.0,
            _ => false,
        }
    }
}

struct HitRegion {
    rect: SDL_FRect,
    kind: SDL_HitTestResult,
}

struct CursorState {
    system_cursors: HashMap<c_int, *mut SDL_Cursor>,
    image_cursor: *mut SDL_Cursor,
    image_surface: *mut SDL_Surface,
    image_pixels: Vec<u8>,
}

impl Default for CursorState {
    fn default() -> Self {
        Self {
            system_cursors: HashMap::new(),
            image_cursor: ptr::null_mut(),
            image_surface: ptr::null_mut(),
            image_pixels: Vec::new(),
        }
    }
}

fn live_app() -> Result<Rc<LinuxApp>, String> {
    LIVE_APP
        .with(|cell| cell.borrow().upgrade())
        .ok_or_else(|| "no native app is running".to_string())
}

/// A drag over a window is over.
struct PendingDrop {
    dropped: Dropped,
    named: Vec<Event>,
    /// What says so.
    end: Event,
}

struct LinuxApp {
    /// A many-window app: it hears files and URLs dropped on no window.
    system_requests: bool,
    test_hooks: bool,
    /// Whether windows are placed by the compositor (a Wayland session).
    wayland: bool,
    /// The desktop has the display itself (`display/`): SDL's window is only
    /// the state of one, and its GL, input and frames are the display's.
    owns_display: bool,
    /// The session it was a client of is gone.
    orphaned: Cell<bool>,
    /// The hidden window the GL context is made on, and current on between
    /// frames, so closing a window never closes the current surface.
    anchor: Cell<*mut SDL_Window>,
    gl: Cell<SDL_GLContext>,
    context: Cell<*mut c_void>,
    event_clock_offset: f64,
    events: RefCell<VecDeque<Event>>,
    /// That events were dropped has been said.
    overflowed: Cell<bool>,
    /// The files SDL names of the drop it is telling of.
    named: RefCell<Vec<Event>>,
    /// Drops whose files are not known yet, in the order they were made.
    drops: RefCell<Vec<PendingDrop>>,
    /// The last one's number.
    dropped: Cell<u32>,
    windows: RefCell<HashMap<SDL_WindowID, Weak<LinuxHost>>>,
    cursors: RefCell<CursorState>,
    gamepads: RefCell<HashMap<SDL_JoystickID, *mut SDL_Gamepad>>,
    /// The idle wait, while the caller's loop has one (`ys_loop_install`).
    wake: RefCell<Option<FdWake>>,
    /// A screen reader began or ended, or asked for something; or a window has
    /// something to tell one.
    reader: Arc<Signal>,
}

thread_local! {
    static LIVE_APP: RefCell<Weak<LinuxApp>> = const { RefCell::new(Weak::new()) };
}

#[derive(Default)]
struct HostState {
    width: c_int,
    height: c_int,
    logical_width: c_int,
    logical_height: c_int,
    revision: u32,
    /// The frame handed out and not yet released (0: none).
    active: u32,
    output: u32,
    output_surface: Option<OutputSurface>,
    output_revision: u32,
    /// The output texture holds a whole frame.
    output_complete: bool,
    submitted: u64,
    last_presented: f64,
    skipped: u64,
    fail_acquire: bool,
    mouse: Option<(f64, f64)>,
}

/// The output texture with the Skia surface drawing into it: the surface goes
/// first.
struct OutputSurface {
    surface: *mut c_void,
    picture: Rc<Output>,
}

impl Drop for OutputSurface {
    fn drop(&mut self) {
        unsafe { yore_skia_surface_unref(self.surface) };
    }
}

struct LinuxHost {
    app: Rc<LinuxApp>,
    handle: Cell<u32>,
    window: Cell<*mut SDL_Window>,
    popup: bool,
    parent: RefCell<Weak<LinuxHost>>,
    closed: Cell<bool>,
    /// The app minimized it, and nothing has brought it back.
    minimized: Cell<bool>,
    /// A frame was drawn before the window was on the display.
    owed: Cell<bool>,
    /// Its last frame, until the compositor has shown it.
    unseen: RefCell<Option<Unseen>>,
    hit_regions: RefCell<Vec<HitRegion>>,
    text_input_traits: Cell<c_int>,
    /// What a screen reader is told of it; a popup's is its window's.
    reader: RefCell<Option<Reader>>,
    state: RefCell<HostState>,
}

/// A frame the compositor was given and has not said it showed.
struct Unseen {
    /// Of `client-frames.cc`.
    answer: *mut c_void,
    /// The window's revision then: one of another size is due whatever became
    /// of this one.
    revision: u32,
}

impl Drop for Unseen {
    fn drop(&mut self) {
        unsafe { yore_wayland_frame_end(self.answer) };
    }
}

struct FrameCtx {
    host: Rc<LinuxHost>,
    revision: u32,
    handle: Cell<u32>,
}

impl LinuxApp {
    /// Never fails: whoever sends too much must not end the desktop.
    fn push_event(&self, event: Event) {
        let mut events = self.events.borrow_mut();
        if events.len() >= MOST_EVENTS && event.may_be_missed() {
            if !self.overflowed.replace(true) {
                eprintln!("[input] {MOST_EVENTS} events wait to be read: some are dropped");
            }
            return;
        }
        events.push_back(event);
    }

    fn display_geometry(&self) -> Option<(display::Geometry, u32)> {
        if self.owns_display {
            display::geometry()
        } else {
            None
        }
    }

    fn lookup(&self, id: SDL_WindowID) -> Option<Rc<LinuxHost>> {
        self.windows.borrow().get(&id).and_then(Weak::upgrade)
    }

    fn make_current(&self, window: *mut SDL_Window) -> Result<(), String> {
        if self.owns_display {
            return display::make_current();
        }
        require(
            unsafe { SDL_GL_MakeCurrent(window, self.gl.get()) },
            sdl_error(),
        )
    }

    /// The GL context every window is drawn with, on a hidden window.
    fn create_context(&self) -> Result<(), String> {
        for (attribute, value) in [
            (GL_CONTEXT_PROFILE_MASK, GL_CONTEXT_PROFILE_ES),
            (GL_CONTEXT_MAJOR_VERSION, 3),
            (GL_CONTEXT_MINOR_VERSION, 0),
            (GL_RED_SIZE, 8),
            (GL_GREEN_SIZE, 8),
            (GL_BLUE_SIZE, 8),
            (GL_ALPHA_SIZE, 8),
            (GL_DEPTH_SIZE, 0),
            (GL_STENCIL_SIZE, 0),
        ] {
            require(
                unsafe { SDL_GL_SetAttribute(attribute, value) },
                sdl_error(),
            )?;
        }
        let anchor = unsafe {
            SDL_CreateWindow(
                c"Yore".as_ptr(),
                16,
                16,
                SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN | SDL_WINDOW_BORDERLESS | SDL_WINDOW_UTILITY,
            )
        };
        require(!anchor.is_null(), sdl_error())?;
        self.anchor.set(anchor);
        let context = unsafe { SDL_GL_CreateContext(anchor) };
        require(!context.is_null(), sdl_error())?;
        self.gl.set(context);
        self.make_current(anchor)
    }

    /// Takes SDL's queue into ours, in the encoding `metal.rs`'s pump writes.
    fn pump(&self) -> Result<(), String> {
        let mut e: SDL_Event = unsafe { std::mem::zeroed() };
        while unsafe { SDL_PollEvent(&mut e) } {
            let Some(event) = self.translate(&e)? else {
                continue;
            };
            match event.values[0] as u32 {
                15 if self.wayland => self.named.borrow_mut().push(event),
                16 if self.wayland => self.let_go(event),
                _ => self.push_event(event),
            }
        }
        unsafe { yore_wayland_drags_pump() };
        self.hear_drops();
        let windows: Vec<_> = self.windows.borrow().values().cloned().collect();
        for host in windows.iter().filter_map(Weak::upgrade) {
            if host.take_seen() {
                // Its next frame may be drawn.
                let mut event = Event::new();
                event.values[0] = 42.0;
                event.values[1] = now_ms();
                event.values[15] = f64::from(host.handle.get());
                self.push_event(event);
            }
        }
        if self.owns_display {
            self.hear_display()?;
        } else if self.wayland && !self.orphaned.get() && self.session_is_gone() {
            // Every window went with it, and there is nowhere to ask about a
            // document: the app may save what it can, and is gone in a moment.
            self.orphaned.set(true);
            std::thread::spawn(|| {
                std::thread::sleep(std::time::Duration::from_secs(3));
                unsafe { libc::_exit(1) };
            });
            let mut event = Event::new();
            event.values[0] = 37.0;
            event.values[1] = now_ms();
            self.push_event(event);
        }
        self.hear_readers();
        if let Some(wake) = &*self.wake.borrow() {
            wake.arm();
        }
        Ok(())
    }

    /// A drag was let go on a window, or left it (`end`).
    fn let_go(&self, end: Event) {
        let surface = get_host(end.values[15] as u32)
            .map_or(ptr::null_mut(), |host| wayland_surface(host.window.get()));
        let mut drop = PendingDrop {
            dropped: Dropped::Unheard(surface),
            named: self.named.take(),
            end,
        };
        unsafe { yore_wayland_drags_pump() };
        self.hear_drops();
        // (After those before it.)
        drop.dropped.hear();
        let answer = drop.dropped.answer();
        if !matches!(answer, Answer::Waiting) {
            return self.hand_on(drop, answer);
        }
        // What is there now gets them, whatever is there when they come. (0 is
        // no number.)
        let number = self.dropped.get() % u32::MAX + 1;
        self.dropped.set(number);
        self.push_event(drop.end.let_go(number));
        self.drops.borrow_mut().push(drop);
    }

    /// Hands on the drops whose files are known by now: one that waits holds up
    /// no other.
    fn hear_drops(&self) {
        let mut waiting = Vec::new();
        for mut drop in self.drops.take() {
            drop.dropped.hear();
            match drop.dropped.answer() {
                Answer::Waiting => waiting.push(drop),
                answer => self.hand_on(drop, answer),
            }
        }
        self.drops.replace(waiting);
    }

    fn hand_on(&self, PendingDrop { named, mut end, .. }: PendingDrop, answer: Answer) {
        let mut files = named;
        match answer {
            Answer::Never if files.is_empty() => end.text = b"late".to_vec(),
            Answer::Files { paths, own, portal } => {
                end.values[4] = f64::from(u8::from(own));
                // The names the portal gives them are the better ones.
                if !portal || files.is_empty() {
                    files = paths.into_iter().map(|path| end.file(path)).collect();
                }
            }
            _ => {}
        }
        for mut event in files.into_iter().chain([end]) {
            event.values[12] = event.text.len() as f64;
            self.push_event(event);
        }
    }

    /// Tells the screen reader what the windows published, and takes what it
    /// asks for.
    fn hear_readers(&self) {
        // A wait for a frame pumps and reads no events: what is asked meanwhile
        // stays where it is, its signal too, and leaves the queue to the keys.
        let crowded = self.events.borrow().len() >= MOST_EVENTS / 8;
        if !crowded {
            self.reader.take();
        }
        let hosts: Vec<_> = self
            .windows
            .borrow()
            .values()
            .filter_map(Weak::upgrade)
            .collect();
        if hosts.iter().all(|host| host.reader.borrow().is_none()) {
            return;
        }
        let desktop = super::server::descriptor().is_some();
        let keyboard = self.keyboard_window();
        for host in hosts {
            let requests = {
                let mut reader = host.reader.borrow_mut();
                let Some(reader) = reader.as_mut() else {
                    continue;
                };
                let focused = if desktop {
                    (self.owns_display || keyboard == Some(host.handle.get()))
                        && !super::server::has_keyboard()
                } else {
                    keyboard == Some(host.handle.get())
                };
                reader.tell(focused, desktop);
                if crowded {
                    continue;
                }
                reader.requests()
            };
            for request in requests {
                let mut event = Event::new();
                event.values[..5].copy_from_slice(&request.values);
                event.values[12] = request.text.len() as f64;
                event.values[15] = f64::from(host.handle.get());
                event.text = request.text.into_bytes();
                self.push_event(event);
            }
        }
    }

    /// The window with the keyboard: a menu's is the one it opened from.
    fn keyboard_window(&self) -> Option<u32> {
        let window = unsafe { SDL_GetKeyboardFocus() };
        if window.is_null() {
            return None;
        }
        let mut host = self.lookup(unsafe { SDL_GetWindowID(window) })?;
        while host.popup {
            let parent = host.parent.borrow().upgrade()?;
            host = parent;
        }
        Some(host.handle.get())
    }

    /// The seat's own events, to the one window that covers its screens.
    fn hear_display(&self) -> Result<(), String> {
        let events = display::dispatch()?;
        let host = self.windows.borrow().values().find_map(Weak::upgrade);
        let Some(host) = host else { return Ok(()) };
        let typing = unsafe { SDL_TextInputActive(host.window.get()) };
        for mut event in events {
            if event.values[0] == 8.0 && !typing {
                continue;
            }
            if (2.0..=5.0).contains(&event.values[0]) {
                host.state.borrow_mut().mouse = Some((event.values[2], event.values[3]));
            }
            event.values[12] = event.text.len() as f64;
            event.values[15] = f64::from(host.handle.get());
            self.push_event(event);
        }
        Ok(())
    }

    /// Whether the session's compositor ended, or cut this app off.
    fn session_is_gone(&self) -> bool {
        let Ok(display) = self.wayland_display() else {
            return false;
        };
        if unsafe { wl_display_get_error(display) } != 0 {
            return true;
        }
        // The library only learns of a hang-up when it next reads.
        let mut socket = libc::pollfd {
            fd: unsafe { wl_display_get_fd(display) },
            events: 0,
            revents: 0,
        };
        unsafe { libc::poll(&mut socket, 1, 0) > 0 && socket.revents & libc::POLLHUP != 0 }
    }

    fn wayland_display(&self) -> Result<*mut c_void, String> {
        let display = unsafe {
            SDL_GetPointerProperty(
                SDL_GetWindowProperties(self.anchor.get()),
                c"SDL.window.wayland.display".as_ptr(),
                ptr::null_mut(),
            )
        };
        require(!display.is_null(), "not a Wayland session")?;
        Ok(display)
    }

    /// What input arrives on: the session's connection, and the desktop's own
    /// clients'.
    fn watched(&self) -> Result<(Vec<RawFd>, Option<*mut c_void>), String> {
        let (own, display) = if self.owns_display {
            (display::descriptor(), None)
        } else {
            (None, self.wayland_display().ok())
        };
        let mut fds: Vec<_> = own.into_iter().chain(super::server::descriptor()).collect();
        require(
            !fds.is_empty() || display.is_some(),
            "nothing to wait on: not a Wayland session",
        )?;
        fds.push(self.reader.descriptor());
        fds.push(unsafe { yore_wayland_drags_descriptor() });
        Ok((fds, display))
    }

    fn translate(&self, e: &SDL_Event) -> Result<Option<Event>, String> {
        let mut out = Event::new();
        let kind = unsafe { e.event_type };
        out.values[1] = unsafe { e.common.timestamp } as f64 / 1e6 + self.event_clock_offset;
        let mut target = None;
        let id = event_window(e);
        if id != 0 {
            let Some(found) = self.lookup(id) else {
                return Ok(None);
            };
            out.values[15] = f64::from(found.handle.get());
            target = Some(found);
        }
        if kind == SDL_EVENT_WINDOW_EXPOSED
            && let Some(target) = &target
        {
            // It is to be drawn, whatever became of its last frame.
            drop(target.unseen.take());
        }
        match kind {
            SDL_EVENT_GAMEPAD_ADDED => {
                let which = unsafe { e.gdevice.which };
                if self.gamepads.borrow().contains_key(&which) {
                    return Ok(None);
                }
                let pad = unsafe { SDL_OpenGamepad(which) };
                if pad.is_null() {
                    return Ok(None);
                }
                self.gamepads.borrow_mut().insert(which, pad);
                out.values[0] = 22.0;
                out.values[2] = f64::from(which);
            }
            SDL_EVENT_GAMEPAD_REMOVED => {
                let which = unsafe { e.gdevice.which };
                if let Some(pad) = self.gamepads.borrow_mut().remove(&which) {
                    unsafe { SDL_CloseGamepad(pad) };
                }
                out.values[0] = 23.0;
                out.values[2] = f64::from(which);
            }
            SDL_EVENT_GAMEPAD_BUTTON_DOWN | SDL_EVENT_GAMEPAD_BUTTON_UP => {
                let b = unsafe { e.gbutton };
                out.values[0] = 24.0;
                out.values[2] = b.which as f64;
                out.values[3] = b.button as f64;
                out.values[4] = f64::from(u8::from(kind == SDL_EVENT_GAMEPAD_BUTTON_DOWN));
            }
            SDL_EVENT_GAMEPAD_AXIS_MOTION => {
                let a = unsafe { e.gaxis };
                out.values[0] = 25.0;
                out.values[2] = a.which as f64;
                out.values[3] = a.axis as f64;
                out.values[4] = a.value as f64;
            }
            SDL_EVENT_QUIT | SDL_EVENT_WINDOW_CLOSE_REQUESTED => out.values[0] = 1.0,
            SDL_EVENT_MOUSE_MOTION => {
                let m = unsafe { e.motion };
                if let Some(t) = &target {
                    t.state.borrow_mut().mouse = Some((f64::from(m.x), f64::from(m.y)));
                }
                out.values[0] = 2.0;
                out.values[2] = f64::from(m.x);
                out.values[3] = f64::from(m.y);
                out.values[5] = m.state as f64;
                out.values[6] = f64::from(m.xrel);
                out.values[7] = f64::from(m.yrel);
            }
            SDL_EVENT_MOUSE_BUTTON_DOWN | SDL_EVENT_MOUSE_BUTTON_UP => {
                let b = unsafe { e.button };
                out.values[0] = if kind == SDL_EVENT_MOUSE_BUTTON_DOWN {
                    3.0
                } else {
                    4.0
                };
                out.values[2] = f64::from(b.x);
                out.values[3] = f64::from(b.y);
                out.values[4] = b.button as f64;
            }
            SDL_EVENT_FINGER_DOWN
            | SDL_EVENT_FINGER_MOTION
            | SDL_EVENT_FINGER_UP
            | SDL_EVENT_FINGER_CANCELED => {
                let f = unsafe { e.tfinger };
                let Some(t) = &target else { return Ok(None) };
                let (w, h) = {
                    let st = t.state.borrow();
                    (st.logical_width, st.logical_height)
                };
                out.values[0] = 39.0;
                out.values[2] = f64::from(f.x) * f64::from(w);
                out.values[3] = f64::from(f.y) * f64::from(h);
                out.values[4] = match kind {
                    SDL_EVENT_FINGER_DOWN => 1.0,
                    SDL_EVENT_FINGER_MOTION => 2.0,
                    SDL_EVENT_FINGER_UP => 3.0,
                    _ => 4.0,
                };
                out.values[5] = (f.finger_id & ((1 << 53) - 1)) as f64;
                out.values[6] = f64::from(f.pressure);
            }
            SDL_EVENT_MOUSE_WHEEL => {
                let w = unsafe { e.wheel };
                out.values[0] = 5.0;
                out.values[2] = f64::from(w.mouse_x);
                out.values[3] = f64::from(w.mouse_y);
                out.values[10] = f64::from(w.x);
                out.values[11] = f64::from(w.y);
            }
            SDL_EVENT_PINCH_UPDATE => {
                let p = unsafe { e.pinch };
                let Some(t) = target.clone().or_else(|| {
                    let focus = unsafe { SDL_GetMouseFocus() };
                    if focus.is_null() {
                        None
                    } else {
                        self.lookup(unsafe { SDL_GetWindowID(focus) })
                    }
                }) else {
                    return Ok(None);
                };
                let mut delta = 0.0_f64;
                if !unsafe { yore_input_normalize_sdl_pinch(f64::from(p.scale), &mut delta) } {
                    return Ok(None);
                }
                let (x, y) = t.state.borrow().mouse.unwrap_or((0.0, 0.0));
                out.values[0] = 5.0;
                out.values[2] = x;
                out.values[3] = y;
                out.values[11] = delta;
                out.values[14] = 1.0;
                out.values[15] = f64::from(t.handle.get());
            }
            SDL_EVENT_KEY_DOWN | SDL_EVENT_KEY_UP => {
                let k = unsafe { e.key };
                out.values[0] = if kind == SDL_EVENT_KEY_DOWN { 6.0 } else { 7.0 };
                out.values[6] = f64::from(typed_key(&k));
                out.values[7] = f64::from(k.scancode);
                out.values[8] = modifiers(k.mod_)?;
                out.values[13] = k.raw as f64;
                out.values[14] = f64::from(u32::from(yore_input_sdl_key_location(k.scancode)));
                out.values[9] = f64::from(u8::from(k.repeat));
                out.text = copy_text(unsafe { SDL_GetKeyName(k.key) });
                late::way(|| {
                    let went = if k.down { "down" } else { "up" };
                    let (window, held) = (k.window_id, out.values[8]);
                    format!("window {window} hears {} {went} with {held}", k.raw)
                });
            }
            SDL_EVENT_TEXT_INPUT => {
                out.values[0] = 8.0;
                out.text = copy_text(unsafe { e.text.text });
            }
            SDL_EVENT_TEXT_EDITING => {
                let edit = unsafe { e.edit };
                out.values[0] = 9.0;
                out.text = copy_text(edit.text);
                out.values[13] = f64::from(edit.start);
                out.values[14] = f64::from(edit.length);
            }
            SDL_EVENT_DROP_BEGIN
            | SDL_EVENT_DROP_POSITION
            | SDL_EVENT_DROP_FILE
            | SDL_EVENT_DROP_COMPLETE => {
                let d = unsafe { e.drop };
                let text = if kind == SDL_EVENT_DROP_FILE {
                    copy_text(d.data)
                } else {
                    Vec::new()
                };
                if d.window_id == 0 && self.system_requests {
                    let Some(first) = text.first() else {
                        return Ok(None);
                    };
                    out.values[0] = if *first == b'/' { 35.0 } else { 36.0 };
                } else {
                    out.values[0] = match kind {
                        SDL_EVENT_DROP_BEGIN => 13.0,
                        SDL_EVENT_DROP_POSITION => 14.0,
                        SDL_EVENT_DROP_FILE => 15.0,
                        _ => 16.0,
                    };
                    out.values[2] = f64::from(d.x);
                    out.values[3] = f64::from(d.y);
                }
                out.text = text;
            }
            SDL_EVENT_WINDOW_MOUSE_LEAVE => out.values[0] = 44.0,
            SDL_EVENT_WINDOW_FOCUS_LOST => out.values[0] = 10.0,
            SDL_EVENT_WINDOW_FOCUS_GAINED => out.values[0] = 11.0,
            SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED | SDL_EVENT_WINDOW_RESIZED => out.values[0] = 12.0,
            SDL_EVENT_WINDOW_MOVED => {
                let w = unsafe { e.window };
                out.values[0] = 28.0;
                out.values[2] = f64::from(w.data1);
                out.values[3] = f64::from(w.data2);
            }
            SDL_EVENT_WINDOW_MINIMIZED => out.values[0] = 29.0,
            SDL_EVENT_WINDOW_MAXIMIZED => out.values[0] = 30.0,
            SDL_EVENT_WINDOW_RESTORED => out.values[0] = 31.0,
            SDL_EVENT_WINDOW_SHOWN => out.values[0] = 32.0,
            SDL_EVENT_WINDOW_HIDDEN => out.values[0] = 33.0,
            // On the display at last (`waits_for_parent`): its frame is due.
            SDL_EVENT_WINDOW_EXPOSED if target.as_ref().is_some_and(|t| t.owed.take()) => {
                out.values[0] = 32.0;
            }
            // While the desktop resizes a window, SDL gives it a new size only
            // with the frame callback of its next frame: an idle one has to
            // draw for that (`handle_xdg_surface_configure`).
            SDL_EVENT_WINDOW_EXPOSED
                if self.wayland && target.as_ref().is_some_and(|t| !t.popup) =>
            {
                out.values[0] = 40.0;
            }
            // xdg-toplevel's `suspended`: nobody can see it. EXPOSED ends it.
            SDL_EVENT_WINDOW_OCCLUDED if self.wayland => out.values[0] = 41.0,
            SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED => out.values[0] = 34.0,
            _ => return Ok(None),
        }
        out.values[12] = out.text.len() as f64;
        if (2.0..=5.0).contains(&out.values[0]) {
            out.values[8] = modifiers(unsafe { SDL_GetModState() })?;
        }
        Ok(Some(out))
    }
}

fn modifiers(state: SDL_Keymod) -> Result<f64, String> {
    let mut out: u32 = 0;
    require(
        unsafe { yore_input_normalize_sdl_modifiers(state, &mut out) },
        "unsupported SDL modifiers",
    )?;
    Ok(f64::from(out))
}

fn copy_text(text: *const c_char) -> Vec<u8> {
    if text.is_null() {
        Vec::new()
    } else {
        unsafe { CStr::from_ptr(text) }.to_bytes().to_vec()
    }
}

impl Drop for LinuxApp {
    fn drop(&mut self) {
        // Its thread reads the connection that ends here.
        self.wake.get_mut().take();
        for (_, pad) in self.gamepads.get_mut().drain() {
            unsafe { SDL_CloseGamepad(pad) };
        }
        let cursors = self.cursors.get_mut();
        unsafe {
            SDL_SetCursor(SDL_GetDefaultCursor());
            if !cursors.image_cursor.is_null() {
                SDL_DestroyCursor(cursors.image_cursor);
            }
            if !cursors.image_surface.is_null() {
                SDL_DestroySurface(cursors.image_surface);
            }
            for (_, cursor) in cursors.system_cursors.drain() {
                SDL_DestroyCursor(cursor);
            }
        }
        let anchor = self.anchor.get();
        if self.owns_display || !self.gl.get().is_null() {
            let _ = self.make_current(anchor);
        }
        let context = self.context.replace(ptr::null_mut());
        if !context.is_null() {
            unsafe { yore_skia_gpu_context_destroy(context) };
        }
        if self.owns_display {
            display::close();
        }
        unsafe {
            if !self.gl.get().is_null() {
                SDL_GL_DestroyContext(self.gl.get());
            }
            if !anchor.is_null() {
                SDL_DestroyWindow(anchor);
            }
            SDL_Quit();
        }
    }
}

fn event_window(e: &SDL_Event) -> SDL_WindowID {
    unsafe {
        match e.event_type {
            SDL_EVENT_MOUSE_MOTION => e.motion.window_id,
            SDL_EVENT_MOUSE_BUTTON_DOWN | SDL_EVENT_MOUSE_BUTTON_UP => e.button.window_id,
            SDL_EVENT_MOUSE_WHEEL => e.wheel.window_id,
            SDL_EVENT_FINGER_DOWN
            | SDL_EVENT_FINGER_MOTION
            | SDL_EVENT_FINGER_UP
            | SDL_EVENT_FINGER_CANCELED => e.tfinger.window_id,
            SDL_EVENT_PINCH_BEGIN | SDL_EVENT_PINCH_UPDATE | SDL_EVENT_PINCH_END => {
                e.pinch.window_id
            }
            SDL_EVENT_KEY_DOWN | SDL_EVENT_KEY_UP => e.key.window_id,
            SDL_EVENT_TEXT_INPUT => e.text.window_id,
            SDL_EVENT_TEXT_EDITING => e.edit.window_id,
            SDL_EVENT_DROP_BEGIN
            | SDL_EVENT_DROP_POSITION
            | SDL_EVENT_DROP_FILE
            | SDL_EVENT_DROP_COMPLETE => e.drop.window_id,
            t if (SDL_EVENT_WINDOW_FIRST..=SDL_EVENT_WINDOW_LAST).contains(&t) => {
                e.window.window_id
            }
            _ => 0,
        }
    }
}

impl LinuxHost {
    fn hit_test(&self, x: f32, y: f32) -> SDL_HitTestResult {
        self.hit_regions
            .borrow()
            .iter()
            .find(|region| {
                let r = region.rect;
                x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h
            })
            .map_or(SDL_HITTEST_NORMAL, |region| region.kind)
    }

    /// Reads the window's size; a change is a new geometry revision.
    fn geometry(&self) -> Result<(), String> {
        require(!self.closed.get(), "window closed")?;
        if let Some((geometry, revision)) = self.app.display_geometry() {
            let (width, height) = geometry.pixels();
            let mut st = self.state.borrow_mut();
            st.width = width;
            st.height = height;
            st.logical_width = geometry.width;
            st.logical_height = geometry.height;
            st.revision = revision;
            return Ok(());
        }
        let window = self.window.get();
        let (mut w, mut h, mut lw, mut lh) = (0, 0, 0, 0);
        require(
            unsafe { SDL_GetWindowSizeInPixels(window, &mut w, &mut h) },
            sdl_error(),
        )?;
        require(
            unsafe { SDL_GetWindowSize(window, &mut lw, &mut lh) },
            sdl_error(),
        )?;
        let mut st = self.state.borrow_mut();
        if (w, h, lw, lh) != (st.width, st.height, st.logical_width, st.logical_height) {
            st.width = w;
            st.height = h;
            st.logical_width = lw;
            st.logical_height = lh;
            st.revision += 1;
        }
        Ok(())
    }

    /// Whether SDL holds the window back until its parent's first frame is on
    /// the display: what is drawn meanwhile is thrown away as it is shown.
    fn waits_for_parent(&self) -> bool {
        let window = self.window.get();
        self.app.wayland
            && unsafe { SDL_GetWindowFlags(window) } & SDL_WINDOW_HIDDEN == 0
            && unsafe {
                SDL_GetPointerProperty(
                    SDL_GetWindowProperties(window),
                    c"SDL.window.wayland.xdg_surface".as_ptr(),
                    ptr::null_mut(),
                )
            }
            .is_null()
    }

    /// Asks to be told when the frame about to be swapped is shown.
    fn ask_seen(&self, revision: u32) {
        let surface = wayland_surface(self.window.get());
        let unseen = (self.app.wayland && !surface.is_null()).then(|| Unseen {
            answer: unsafe { yore_wayland_frame_ask(surface) },
            revision,
        });
        drop(self.unseen.replace(unseen));
    }

    /// Whether the frame waited for has been shown since.
    fn take_seen(&self) -> bool {
        let mut unseen = self.unseen.borrow_mut();
        let seen = unseen
            .as_ref()
            .is_some_and(|unseen| unsafe { yore_wayland_frame_shown(unseen.answer) } != 0);
        if seen {
            *unseen = None;
        }
        seen
    }

    /// Whether the next frame is to wait: the compositor has yet to show the
    /// last one of this size.
    fn waits_to_be_seen(&self, revision: u32) -> bool {
        self.unseen
            .borrow()
            .as_ref()
            .is_some_and(|unseen| unseen.revision == revision)
    }

    fn poll(&self) -> Result<(), String> {
        self.app.pump()?;
        self.geometry()
    }

    fn flush_surface(&self, surface: *mut c_void) {
        let context = self.app.context.get();
        if !context.is_null() {
            unsafe { yore_skia_gpu_context_flush_surface(context, surface) };
        }
    }

    fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        drop(self.unseen.take());
        self.reader.take();
        let window = self.window.replace(ptr::null_mut());
        // The output's texture goes with the context current, on the anchor.
        let _ = self.app.make_current(self.app.anchor.get());
        let output = {
            let mut st = self.state.borrow_mut();
            st.output = 0;
            st.output_surface.take()
        };
        drop(output);
        if !window.is_null() {
            let id = unsafe { SDL_GetWindowID(window) };
            self.app.windows.borrow_mut().remove(&id);
            let gone = f64::from(self.handle.get());
            self.app
                .events
                .borrow_mut()
                .retain(|event| event.values[15] != gone);
            self.app
                .drops
                .borrow_mut()
                .retain(|drop| drop.end.values[15] != gone);
            unsafe {
                yore_wayland_drags_forget(wayland_surface(window));
                SDL_SetWindowHitTest(window, None, ptr::null_mut());
                SDL_DestroyWindow(window);
            }
        }
        let context = self.app.context.get();
        if !context.is_null() {
            unsafe { yore_skia_gl_reset_state(context) };
        }
    }
}

impl Drop for LinuxHost {
    fn drop(&mut self) {
        self.close();
    }
}

unsafe extern "C" fn frame_on_end(ctx: *mut c_void) {
    if ctx.is_null() {
        return;
    }
    let frame = unsafe { &*ctx.cast::<FrameCtx>() };
    let mut st = frame.host.state.borrow_mut();
    if st.active == frame.handle.get() {
        st.active = 0;
    }
}

unsafe extern "C" fn frame_on_drop(ctx: *mut c_void) {
    if !ctx.is_null() {
        unsafe { drop(Box::from_raw(ctx.cast::<FrameCtx>())) };
    }
}

unsafe extern "C" fn drop_app(app: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !app.is_null() {
            unsafe { drop(Rc::from_raw(app.cast::<LinuxApp>())) };
        }
    }));
}

unsafe extern "C" fn drop_host(host: *mut c_void) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !host.is_null() {
            unsafe { drop(Rc::from_raw(host.cast::<LinuxHost>())) };
        }
    }));
}

unsafe extern "C" fn flush_host(host: *mut c_void, surface: *mut c_void) {
    if !host.is_null() {
        unsafe { (*host.cast::<LinuxHost>()).flush_surface(surface) };
    }
}

unsafe fn retained<T>(raw: *mut c_void) -> Result<Rc<T>, String> {
    if raw.is_null() {
        return Err(last_error_already_set());
    }
    unsafe {
        Rc::increment_strong_count(raw.cast::<T>());
        Ok(Rc::from_raw(raw.cast::<T>()))
    }
}

fn get_app(h: u32) -> Result<Rc<LinuxApp>, String> {
    unsafe { retained(yore_skia_foreign_get(h, TAG_LINUX_APP)) }
}

/// The live app's Skia context, for what draws beside its windows.
pub fn skia_context() -> Result<*mut c_void, String> {
    let app = live_app()?;
    app.make_current(app.anchor.get())?;
    Ok(app.context.get())
}

fn get_host(h: u32) -> Result<Rc<LinuxHost>, String> {
    unsafe { retained(yore_skia_host_get(h)) }
}

/// A window's `wl_surface`; null outside a Wayland session.
fn wayland_surface(window: *mut SDL_Window) -> *mut c_void {
    unsafe {
        SDL_GetPointerProperty(
            SDL_GetWindowProperties(window),
            c"SDL.window.wayland.surface".as_ptr(),
            ptr::null_mut(),
        )
    }
}

/// Whether a keycode is a character a key types, not a key's own number.
fn is_character(key: SDL_Keycode) -> bool {
    key > 0x20 && key != 0x7f && key <= 0x10_ffff
}

/// The key as a browser names it: the character it types with the Shift, Caps
/// Lock and AltGr held (Shift+8 is "*"). SDL's events say it without them.
fn typed_key(k: &SDL_KeyboardEvent) -> SDL_Keycode {
    let held = k.mod_ & (SDL_KMOD_SHIFT | SDL_KMOD_CAPS | SDL_KMOD_MODE);
    if held == 0 || !is_character(k.key) {
        return k.key;
    }
    let typed = unsafe { SDL_GetKeyFromScancode(k.scancode, held, false) };
    if is_character(typed) { typed } else { k.key }
}

fn hint(name: &CStr, value: &CStr, priority: SDL_HintPriority) {
    unsafe { SDL_SetHintWithPriority(name.as_ptr(), value.as_ptr(), priority) };
}

fn make_app(fail_stage: c_int, system_requests: bool) -> Result<Rc<LinuxApp>, String> {
    require(
        LIVE_APP.with(|cell| cell.borrow().upgrade().is_none()),
        "one SDL app per process",
    )?;
    hint(SDL_HINT_KEYCODE_OPTIONS, c"none", SDL_HINT_OVERRIDE);
    hint(SDL_HINT_TOUCH_MOUSE_EVENTS, c"0", SDL_HINT_OVERRIDE);
    // Yore draws its own frame: SDL adds no client-side decorations.
    hint(c"SDL_VIDEO_WAYLAND_ALLOW_LIBDECOR", c"0", SDL_HINT_OVERRIDE);
    hint(c"SDL_VIDEO_FORCE_EGL", c"1", SDL_HINT_OVERRIDE);
    // A click on a window that is not in front acts on what it hits, as it
    // does on every Linux desktop; SDL would drop it.
    hint(c"SDL_MOUSE_FOCUS_CLICKTHROUGH", c"1", SDL_HINT_OVERRIDE);
    // Mouse capture is the frame's own (popups grab through Wayland).
    hint(c"SDL_MOUSE_AUTO_CAPTURE", c"0", SDL_HINT_OVERRIDE);
    // SDL is made for games and keeps the screen on for every window; an app
    // that shows a film says so itself.
    hint(c"SDL_VIDEO_ALLOW_SCREENSAVER", c"1", SDL_HINT_OVERRIDE);
    // Raising a window asks for activation, as every app's window does.
    hint(c"SDL_WINDOW_ACTIVATE_WHEN_RAISED", c"1", SDL_HINT_DEFAULT);
    let owns_display = display::is_open();
    if owns_display {
        // SDL has no windows to open: the display is taken.
        hint(c"SDL_VIDEO_DRIVER", c"dummy", SDL_HINT_OVERRIDE);
    }
    require(fail_stage != 1, "injected SDL initialization failure")?;
    require(
        unsafe { SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD) },
        sdl_error(),
    )?;
    let driver = unsafe { SDL_GetCurrentVideoDriver() };
    let wayland = !driver.is_null() && unsafe { CStr::from_ptr(driver) } == c"wayland";
    let app = Rc::new(LinuxApp {
        system_requests,
        test_hooks: std::env::var_os("YORE_NATIVE_TEST_HOOKS").is_some(),
        wayland,
        owns_display,
        orphaned: Cell::new(false),
        anchor: Cell::new(ptr::null_mut()),
        gl: Cell::new(ptr::null_mut()),
        context: Cell::new(ptr::null_mut()),
        event_clock_offset: now_ms() - unsafe { SDL_GetTicksNS() } as f64 / 1e6,
        events: RefCell::new(VecDeque::new()),
        overflowed: Cell::new(false),
        named: RefCell::default(),
        drops: RefCell::default(),
        dropped: Cell::default(),
        windows: RefCell::new(HashMap::new()),
        cursors: RefCell::new(CursorState::default()),
        gamepads: RefCell::new(HashMap::new()),
        wake: RefCell::new(None),
        reader: Signal::new()?,
    });
    if owns_display {
        app.make_current(ptr::null_mut())?;
    } else {
        app.create_context()?;
        if app.wayland {
            unsafe { yore_wayland_drags_start(app.wayland_display()?) };
        }
    }
    require(fail_stage != 3, "injected GPU initialization failure")?;
    let skia = unsafe { yore_skia_gl_context_create() };
    if skia.is_null() {
        return Err(last_error_already_set());
    }
    app.context.set(skia);
    if std::env::var_os("YORE_NATIVE_GPU_DEBUG").is_some() {
        eprintln!("[native-gpu] {}", gl::renderer());
    }
    LIVE_APP.with(|cell| *cell.borrow_mut() = Rc::downgrade(&app));
    Ok(app)
}

fn make_window(
    app: &Rc<LinuxApp>,
    (w, h): (c_int, c_int),
    flags: c_int,
    parent: Option<&Rc<LinuxHost>>,
    (offset_x, offset_y): (c_int, c_int),
) -> Result<u32, String> {
    require(w > 0 && h > 0, "invalid window dimensions")?;
    require((flags & !0xff) == 0, "unknown window flags")?;
    let popup = (flags & (WINDOW_POPUP_MENU | WINDOW_TOOLTIP)) != 0;
    require(
        (flags & WINDOW_POPUP_MENU) == 0 || (flags & WINDOW_TOOLTIP) == 0,
        "a window is a menu or a tooltip",
    )?;
    require(!popup || parent.is_some(), "a popup window needs a parent")?;
    require(
        !app.owns_display || app.windows.borrow().is_empty(),
        "the display has one window",
    )?;
    let mut sdl_flags = SDL_WINDOW_HIGH_PIXEL_DENSITY;
    if !app.owns_display {
        sdl_flags |= SDL_WINDOW_OPENGL;
    }
    for (flag, sdl) in [
        (WINDOW_BORDERLESS, SDL_WINDOW_BORDERLESS),
        (WINDOW_RESIZABLE, SDL_WINDOW_RESIZABLE),
        (WINDOW_POPUP_MENU, SDL_WINDOW_POPUP_MENU),
        (WINDOW_TOOLTIP, SDL_WINDOW_TOOLTIP),
        (WINDOW_HIDDEN, SDL_WINDOW_HIDDEN),
        (WINDOW_SEE_THROUGH, SDL_WINDOW_TRANSPARENT),
        (WINDOW_NO_KEYBOARD, SDL_WINDOW_NOT_FOCUSABLE),
    ] {
        if (flags & flag) != 0 {
            sdl_flags |= sdl;
        }
    }
    // Wayland has no utility toplevels: a tool window is one with a parent.
    if (flags & WINDOW_UTILITY) != 0 && !app.wayland {
        sdl_flags |= SDL_WINDOW_UTILITY;
    }
    let window = match parent {
        Some(p) if popup => unsafe {
            SDL_CreatePopupWindow(p.window.get(), offset_x, offset_y, w, h, sdl_flags)
        },
        _ => unsafe { SDL_CreateWindow(c"Yore".as_ptr(), w, h, sdl_flags) },
    };
    require(!window.is_null(), sdl_error())?;
    let host = Rc::new(LinuxHost {
        app: Rc::clone(app),
        handle: Cell::new(0),
        window: Cell::new(window),
        popup,
        parent: RefCell::new(parent.map_or_else(Weak::new, Rc::downgrade)),
        closed: Cell::new(false),
        minimized: Cell::new(false),
        owed: Cell::new(false),
        unseen: RefCell::new(None),
        hit_regions: RefCell::new(Vec::new()),
        text_input_traits: Cell::new(0),
        reader: RefCell::new(None),
        state: RefCell::new(HostState::default()),
    });
    if let Some(p) = parent
        && !popup
    {
        require(
            unsafe { SDL_SetWindowParent(window, p.window.get()) },
            sdl_error(),
        )?;
    }
    host.geometry()?;
    let id = unsafe { SDL_GetWindowID(window) };
    require(id != 0, sdl_error())?;
    app.windows.borrow_mut().insert(id, Rc::downgrade(&host));
    let raw = Rc::into_raw(Rc::clone(&host)) as *mut c_void;
    let handle =
        unsafe { yore_skia_host_put(raw, Some(drop_host), app.context.get(), 1, Some(flush_host)) };
    if handle == 0 {
        return Err(last_error_already_set());
    }
    host.handle.set(handle);
    Ok(handle)
}

fn close_window(h: u32) -> Result<c_int, String> {
    let host = get_host(h)?;
    require(host.state.borrow().active == 0, "host has active frame")?;
    require(
        unsafe { yore_skia_host_use_count(h) } == 1,
        "host has live GPU resources",
    )?;
    host.close();
    unsafe { yore_skia_handle_erase(h) };
    Ok(1)
}

fn take_event(
    app: &LinuxApp,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> Result<c_int, String> {
    let mut events = app.events.borrow_mut();
    let Some(front) = events.front() else {
        return Ok(0);
    };
    require(
        !out.is_null() && n >= 16 * size_of::<f64>(),
        "short event result",
    )?;
    unsafe {
        ptr::copy_nonoverlapping(front.values.as_ptr(), out, 16);
        *out.add(12) = front.text.len() as f64;
    }
    if length < front.text.len() {
        return Ok(2);
    }
    if !front.text.is_empty() {
        require(!text.is_null(), "missing event text buffer")?;
        unsafe { ptr::copy_nonoverlapping(front.text.as_ptr(), text, front.text.len()) };
    }
    events.pop_front();
    Ok(1)
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_create(w: c_int, h: c_int, fail_stage: c_int, _flags: c_int) -> u32 {
    main_boundary(0, || {
        let app = make_app(fail_stage, false)?;
        make_window(&app, (w, h), WINDOW_RESIZABLE, None, (0, 0))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_create(fail_stage: c_int, _flags: c_int) -> u32 {
    main_boundary(0, || {
        let app = make_app(fail_stage, true)?;
        let raw = Rc::into_raw(app) as *mut c_void;
        let handle = unsafe { yore_skia_foreign_put(TAG_LINUX_APP, raw, Some(drop_app), None) };
        if handle == 0 {
            Err(last_error_already_set())
        } else {
            Ok(handle)
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_close(app: u32) -> c_int {
    main_boundary(-1, || {
        get_app(app)?;
        unsafe { yore_skia_handle_erase(app) };
        Ok(1)
    })
}

/// A session asks an app to end by closing its windows, so there is never a
/// terminate request to answer.
#[unsafe(no_mangle)]
pub extern "C" fn ys_app_reply_terminate(app: u32, _allow: c_int) -> c_int {
    main_boundary(-1, || get_app(app).map(|_| 0))
}

/// There is no system menu bar: an app's commands are in its title palette.
///
/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_set_menu(app: u32, _json: *const u8, _bytes: usize) -> c_int {
    main_boundary(-1, || get_app(app).map(|_| 1))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_menu_test(
    _app: u32,
    _op: c_int,
    _input: *const u8,
    _in_bytes: usize,
    _out: *mut u8,
    _out_bytes: usize,
) -> c_int {
    boundary(-1, || Err("Linux has no menu bar".to_string()))
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_create(
    app: u32,
    w: c_int,
    h: c_int,
    flags: c_int,
    parent: u32,
    offset_x: c_int,
    offset_y: c_int,
) -> u32 {
    main_boundary(0, || {
        let owner = get_app(app)?;
        let parent = if parent == 0 {
            None
        } else {
            Some(get_host(parent)?)
        };
        make_window(&owner, (w, h), flags, parent.as_ref(), (offset_x, offset_y))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_destroy(window: u32) -> c_int {
    main_boundary(-1, || close_window(window))
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_close(h: u32) -> c_int {
    main_boundary(-1, || close_window(h))
}

fn dark() -> f64 {
    f64::from(u8::from(
        unsafe { SDL_GetSystemTheme() } == SYSTEM_THEME_DARK,
    ))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_poll(app: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 3 * size_of::<f64>(),
            "short app status",
        )?;
        get_app(app)?.pump()?;
        let active = if display::is_open() {
            display::is_shown()
        } else {
            !unsafe { SDL_GetKeyboardFocus() }.is_null()
        };
        unsafe {
            *out = dark();
            *out.add(1) = 0.0;
            *out.add(2) = f64::from(u8::from(active));
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_app_pending(app: u32) -> c_int {
    main_boundary(-1, || {
        let owner = get_app(app)?;
        owner.pump()?;
        let count = owner.events.borrow().len();
        Ok(c_int::try_from(count).unwrap_or(c_int::MAX))
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_cursor(
    app: u32,
    system: c_int,
    rgba: *const u8,
    bytes: usize,
    width: c_int,
    height: c_int,
    hot_x: c_int,
    hot_y: c_int,
) -> c_int {
    main_boundary(-1, || {
        let owner = get_app(app)?;
        if bytes == 0 {
            if system < 0 && owner.owns_display {
                display::set_cursor(None);
                return Ok(1);
            }
            // The display has no cursors of its own: the caller draws them.
            require(!owner.owns_display, "the display has no system cursors")?;
            if system < 0 {
                require(unsafe { SDL_HideCursor() }, sdl_error())?;
                return Ok(1);
            }
            require(system < SDL_SYSTEM_CURSOR_COUNT, "unknown system cursor")?;
            let cursor = {
                let mut cursors = owner.cursors.borrow_mut();
                if let Some(&existing) = cursors.system_cursors.get(&system) {
                    existing
                } else {
                    let created = unsafe { SDL_CreateSystemCursor(system) };
                    require(!created.is_null(), sdl_error())?;
                    cursors.system_cursors.insert(system, created);
                    created
                }
            };
            require(unsafe { SDL_ShowCursor() }, sdl_error())?;
            require(unsafe { SDL_SetCursor(cursor) }, sdl_error())?;
            return Ok(if unsafe { SDL_GetCursor() } == cursor {
                1
            } else {
                0
            });
        }
        require(!rgba.is_null(), "missing cursor pixels")?;
        require(
            width > 0 && height > 0 && width <= 256 && height <= 256,
            "invalid cursor size",
        )?;
        require(
            bytes == (width as usize) * (height as usize) * 4,
            "cursor pixels do not match its size",
        )?;
        require(
            hot_x >= 0 && hot_x < width && hot_y >= 0 && hot_y < height,
            "cursor hotspot outside it",
        )?;
        let mut pixels = unsafe { std::slice::from_raw_parts(rgba, bytes) }.to_vec();
        if owner.owns_display {
            display::set_cursor(Some((&pixels, width, height, (hot_x, hot_y))));
            return Ok(1);
        }
        let surface = unsafe {
            SDL_CreateSurfaceFrom(
                width,
                height,
                SDL_PIXELFORMAT_ABGR8888,
                pixels.as_mut_ptr().cast(),
                width * 4,
            )
        };
        require(!surface.is_null(), sdl_error())?;
        let cursor = unsafe { SDL_CreateColorCursor(surface, hot_x, hot_y) };
        if cursor.is_null() {
            unsafe { SDL_DestroySurface(surface) };
            return Err(sdl_error());
        }
        if !unsafe { SDL_ShowCursor() } {
            unsafe {
                SDL_DestroyCursor(cursor);
                SDL_DestroySurface(surface);
            }
            return Err(sdl_error());
        }
        if !unsafe { SDL_SetCursor(cursor) } {
            unsafe {
                SDL_DestroyCursor(cursor);
                SDL_DestroySurface(surface);
            }
            return Err(sdl_error());
        }
        let mut cursors = owner.cursors.borrow_mut();
        if !cursors.image_cursor.is_null() {
            unsafe { SDL_DestroyCursor(cursors.image_cursor) };
        }
        if !cursors.image_surface.is_null() {
            unsafe { SDL_DestroySurface(cursors.image_surface) };
        }
        cursors.image_cursor = cursor;
        cursors.image_surface = surface;
        cursors.image_pixels = pixels;
        Ok(if unsafe { SDL_GetCursor() } == cursor {
            1
        } else {
            0
        })
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_app_event(
    app: u32,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> c_int {
    main_boundary(-1, || {
        let owner = get_app(app)?;
        if owner.events.borrow().is_empty() {
            owner.pump()?;
        }
        take_event(&owner, out, n, text, length)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_event(
    h: u32,
    out: *mut f64,
    n: usize,
    text: *mut u8,
    length: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        if host.app.events.borrow().is_empty() {
            host.app.pump()?;
        }
        take_event(&host.app, out, n, text, length)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_poll(h: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 25 * size_of::<f64>(),
            "short host status",
        )?;
        let host = get_host(h)?;
        host.poll()?;
        let flags = unsafe { SDL_GetWindowFlags(host.window.get()) };
        let st = host.state.borrow();
        let owned = host.app.owns_display;
        let flag = |mask: SDL_WindowFlags| f64::from(u8::from((flags & mask) != 0));
        let shown = display::is_shown();
        let scale = host
            .app
            .display_geometry()
            .map_or(0.0, |(geometry, _)| geometry.scale);
        // The next frame waits until every screen has the last.
        let waiting = owned && display::in_flight();
        let presented = st.submitted - u64::from(waiting);
        let values = [
            f64::from(st.width),
            f64::from(st.height),
            f64::from(st.revision),
            st.submitted as f64,
            presented as f64,
            if waiting { 2.0 } else { 0.0 },
            f64::from(st.logical_width),
            f64::from(st.logical_height),
            st.last_presented,
            presented as f64,
            now_ms(),
            dark(),
            0.0,
            if owned {
                f64::from(u8::from(!shown))
            } else {
                flag(SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)
            },
            if owned {
                f64::from(u8::from(shown))
            } else {
                flag(SDL_WINDOW_INPUT_FOCUS)
            },
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
            st.skipped as f64,
            1.0,
            0.0,
            scale,
            f64::from(u8::from(!owned && host.waits_to_be_seen(st.revision))),
        ];
        let count = (bytes / size_of::<f64>()).min(values.len());
        unsafe { ptr::copy_nonoverlapping(values.as_ptr(), out, count) };
        Ok(1)
    })
}

/// GL reports no per-frame GPU times here: always none.
///
/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_gpu_frames(h: u32, _out: *mut f64, _bytes: usize) -> c_int {
    main_boundary(-1, || get_host(h).map(|_| 0))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_gpu_time_replay(
    _spans: *const f64,
    _span_bytes: usize,
    _frames: u32,
    _out: *mut f64,
    _bytes: usize,
) -> c_int {
    boundary(-1, || {
        Err("GPU frame times are measured on Metal only".to_string())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_resize(h: u32, w: c_int, height: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        require(
            unsafe { SDL_SetWindowSize(host.window.get(), w, height) },
            sdl_error(),
        )?;
        host.geometry()?;
        Ok(1)
    })
}

/// The pointer stays with the window a button went down in until it is let go:
/// Wayland's own implicit grab. There is nothing to ask for, and SDL's Wayland
/// driver refuses `SDL_CaptureMouse`.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_capture(h: u32, _capture: c_int) -> c_int {
    main_boundary(-1, || get_host(h).map(|_| 1))
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_relative_mouse(h: u32, enabled: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        if host.app.owns_display {
            display::set_relative(enabled != 0);
            return Ok(1);
        }
        require(
            unsafe { SDL_SetWindowRelativeMouseMode(host.window.get(), enabled != 0) },
            sdl_error(),
        )?;
        Ok(1)
    })
}

/// Test-only faults (`metal.rs` `ys_host_test`): 2 fails the next acquire, 3
/// abandons the context, 5 answers the hit region at a point.
///
/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_test(
    h: u32,
    op: c_int,
    x: c_int,
    y: c_int,
    out: *mut u8,
    bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        require(host.app.test_hooks, "test hooks are off")?;
        match op {
            2 => host.state.borrow_mut().fail_acquire = true,
            3 => unsafe { yore_skia_gpu_context_abandon(host.app.context.get()) },
            5 => {
                require(!out.is_null() && bytes >= 1, "short hit test")?;
                unsafe { *out = host.hit_test(x as f32, y as f32) as u8 };
            }
            _ => return Err("unknown test hook on Linux".to_string()),
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_frame_acquire(
    h: u32,
    revision: u32,
    info: *mut i32,
    bytes: usize,
) -> u32 {
    main_boundary(0, || {
        require(
            !info.is_null() && bytes >= 2 * size_of::<i32>(),
            "short frame info",
        )?;
        let host = get_host(h)?;
        host.poll()?;
        let (width, height) = {
            let mut st = host.state.borrow_mut();
            require(st.revision == revision, "stale geometry")?;
            require(st.active == 0, "active frame exists")?;
            require(
                !std::mem::take(&mut st.fail_acquire),
                "injected acquire failure",
            )?;
            (st.width, st.height)
        };
        let context = host.app.context.get();
        require(
            unsafe { yore_skia_gpu_context_abandoned(context) } == 0,
            "GPU context lost",
        )?;
        host.app.make_current(host.window.get())?;
        let mut st = host.state.borrow_mut();
        if st.output_revision != revision || st.output_surface.is_none() {
            if st.output != 0 {
                unsafe { yore_skia_surface_end_if_present(st.output) };
                st.output = 0;
            }
            st.output_surface = None;
            let picture = Rc::new(Output::new(width, height)?);
            unsafe { yore_skia_gl_reset_state(context) };
            let surface =
                unsafe { yore_skia_gl_wrap_texture(context, picture.texture, width, height) };
            if surface.is_null() {
                return Err(last_error_already_set());
            }
            st.output_surface = Some(OutputSurface { surface, picture });
            st.output_revision = revision;
            st.output_complete = false;
        }
        let surface = st
            .output_surface
            .as_ref()
            .map_or(ptr::null_mut(), |output| output.surface);
        if st.output == 0 || unsafe { yore_skia_surface_is_live(st.output, surface) } == 0 {
            st.output =
                unsafe { yore_skia_surface_put(h, surface, 0, ptr::null_mut(), None, None) };
            if st.output == 0 {
                return Err(last_error_already_set());
            }
            st.output_complete = false;
        }
        let ctx = Box::into_raw(Box::new(FrameCtx {
            host: Rc::clone(&host),
            revision,
            handle: Cell::new(0),
        }));
        let frame = unsafe {
            yore_skia_surface_put(
                h,
                surface,
                1,
                ctx.cast::<c_void>(),
                Some(frame_on_end),
                Some(frame_on_drop),
            )
        };
        if frame == 0 {
            return Err(last_error_already_set());
        }
        unsafe { (*ctx).handle.set(frame) };
        st.active = frame;
        unsafe {
            *info = i32::from(st.output_complete);
            *info.add(1) = st.output as i32;
        }
        Ok(frame)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_frame_present(
    h: u32,
    rects: *const i32,
    bytes: usize,
    count: i32,
) -> c_int {
    main_boundary(-1, || {
        require(count >= -1, "invalid damage count")?;
        require(
            count <= 0 || (!rects.is_null() && bytes >= (count as usize) * 4 * size_of::<i32>()),
            "short damage rectangles",
        )?;
        let (mut ctx, mut surface) = (ptr::null_mut(), ptr::null_mut());
        let (mut ended, mut presented) = (0, 0);
        if unsafe { yore_skia_frame_inspect(h, &mut ctx, &mut surface, &mut ended, &mut presented) }
            == 0
        {
            return Err(last_error_already_set());
        }
        require(
            ended == 0 && presented == 0 && !ctx.is_null(),
            "invalid frame receipt",
        )?;
        let frame = unsafe { &*ctx.cast::<FrameCtx>() };
        let host = Rc::clone(&frame.host);
        host.geometry()?;
        {
            let st = host.state.borrow();
            require(
                st.active == h && st.revision == frame.revision,
                "stale frame identity",
            )?;
        }
        if count == 0 {
            unsafe { yore_skia_frame_set_presented(h) };
            return Ok(1);
        }
        let context = host.app.context.get();
        require(
            unsafe { yore_skia_gpu_context_abandoned(context) } == 0,
            "GPU context lost",
        )?;
        let window = host.window.get();
        host.app.make_current(window)?;
        host.state.borrow_mut().output_complete = false;
        host.flush_surface(surface);
        let mut st = host.state.borrow_mut();
        if host.app.owns_display {
            let output = st
                .output_surface
                .as_ref()
                .ok_or("output texture unavailable")?;
            let shown = display::present(&output.picture, context);
            unsafe { yore_skia_gl_reset_state(context) };
            st.output_complete = true;
            unsafe { yore_skia_frame_set_presented(h) };
            if !shown? {
                st.skipped += 1;
                return Ok(2);
            }
            st.submitted += 1;
            st.last_presented = now_ms();
            return Ok(1);
        }
        if host.app.wayland && host.app.session_is_gone() {
            // Mesa's swap reads a buffer that a dead connection never gave it.
            unsafe { yore_skia_frame_set_presented(h) };
            st.skipped += 1;
            return Ok(2);
        }
        if host.waits_for_parent() {
            host.owed.set(true);
            unsafe { yore_skia_frame_set_presented(h) };
            st.skipped += 1;
            return Ok(2);
        }
        // Never waits for the display: a hidden window's swap would wait for
        // a frame callback that does not come.
        unsafe { SDL_GL_SetSwapInterval(0) };
        let (width, height) = (st.width, st.height);
        let Some(output) = &st.output_surface else {
            return Err("output texture unavailable".to_string());
        };
        output.picture.blit(0, false)?;
        // A buffer EGL handed out before the window changed its size keeps the
        // old one until it is shown: that goes first, and all of the picture
        // into the next.
        let stale = host.app.wayland
            && unsafe {
                gl::buffer_size(
                    SDL_EGL_GetCurrentDisplay(),
                    SDL_EGL_GetWindowSurface(window),
                )
            }
            .is_some_and(|size| size != (width, height));
        if stale {
            unsafe { SDL_GL_SwapWindow(window) };
            output.picture.blit(0, false)?;
        }
        unsafe { yore_skia_gl_reset_state(context) };
        st.output_complete = true;
        unsafe { yore_skia_frame_set_presented(h) };
        host.ask_seen(st.revision);
        // EGL's damage has its origin at the bottom left.
        let damage: Vec<c_int> = if count > 0 && !stale {
            unsafe { std::slice::from_raw_parts(rects, count as usize * 4) }
                .chunks_exact(4)
                .flat_map(|r| [r[0], height - r[3], r[2] - r[0], r[3] - r[1]])
                .collect()
        } else {
            Vec::new()
        };
        let swapped = match gl::swap_with_damage() {
            Some(swap) if host.app.wayland && !damage.is_empty() => unsafe {
                swap(
                    SDL_EGL_GetCurrentDisplay(),
                    SDL_EGL_GetWindowSurface(window),
                    damage.as_ptr(),
                    count,
                ) != 0
            },
            _ => unsafe { SDL_GL_SwapWindow(window) },
        };
        if !swapped {
            drop(host.unseen.take());
            st.skipped += 1;
            return Ok(2);
        }
        st.submitted += 1;
        st.last_presented = now_ms();
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_window_info(
    h: u32,
    out: *mut f64,
    n: usize,
    title: *mut u8,
    title_bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        require(
            !out.is_null() && n >= 4 * size_of::<f64>(),
            "short window info",
        )?;
        let window = host.window.get();
        let text = copy_text(unsafe { SDL_GetWindowTitle(window) });
        let (mut x, mut y) = (0, 0);
        unsafe {
            SDL_GetWindowPosition(window, &mut x, &mut y);
            *out = f64::from(SDL_GetWindowID(window));
            *out.add(1) = f64::from(x);
            *out.add(2) = f64::from(y);
            *out.add(3) = text.len() as f64;
            if !text.is_empty() && title_bytes >= text.len() {
                require(!title.is_null(), "missing window title buffer")?;
                ptr::copy_nonoverlapping(text.as_ptr(), title, text.len());
            }
        }
        Ok(1)
    })
}

unsafe extern "C" fn sdl_hit_test_cb(
    _win: *mut SDL_Window,
    point: *const SDL_Point,
    data: *mut c_void,
) -> SDL_HitTestResult {
    catch_unwind(AssertUnwindSafe(|| {
        if point.is_null() || data.is_null() {
            return SDL_HITTEST_NORMAL;
        }
        let host = unsafe { &*data.cast::<LinuxHost>() };
        let pt = unsafe { *point };
        host.hit_test(pt.x as f32, pt.y as f32)
    }))
    .unwrap_or(SDL_HITTEST_NORMAL)
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_set_hit_regions(
    w: u32,
    rects: *const f32,
    rect_bytes: usize,
    kinds: *const i32,
    kind_bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(w)?;
        let count = kind_bytes / size_of::<i32>();
        require(
            kind_bytes.is_multiple_of(size_of::<i32>())
                && rect_bytes == count * 4 * size_of::<f32>(),
            "hit regions and kinds disagree",
        )?;
        require(
            count == 0 || (!rects.is_null() && !kinds.is_null()),
            "missing hit regions",
        )?;
        let mut regions = Vec::with_capacity(count);
        for i in 0..count {
            let r = unsafe { std::slice::from_raw_parts(rects.add(i * 4), 4) };
            for &v in r {
                require(v.is_finite(), "invalid hit region")?;
            }
            require(r[2] >= 0.0 && r[3] >= 0.0, "invalid hit region size")?;
            let kind = unsafe { *kinds.add(i) };
            require(
                (SDL_HITTEST_NORMAL..=SDL_HITTEST_RESIZE_LEFT).contains(&kind),
                "invalid hit region kind",
            )?;
            regions.push(HitRegion {
                rect: SDL_FRect {
                    x: r[0],
                    y: r[1],
                    w: r[2],
                    h: r[3],
                },
                kind,
            });
        }
        let empty = regions.is_empty();
        *host.hit_regions.borrow_mut() = regions;
        if empty {
            require(
                unsafe { SDL_SetWindowHitTest(host.window.get(), None, ptr::null_mut()) },
                sdl_error(),
            )?;
        } else {
            require(
                unsafe {
                    SDL_SetWindowHitTest(
                        host.window.get(),
                        Some(sdl_hit_test_cb),
                        Rc::as_ptr(&host) as *mut c_void,
                    )
                },
                sdl_error(),
            )?;
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_op(w: u32, op: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(w)?;
        let window = host.window.get();
        // One taken off the display is told nothing more of its last frame.
        drop(host.unseen.take());
        let done = unsafe {
            let hidden = SDL_GetWindowFlags(window) & SDL_WINDOW_HIDDEN != 0;
            match op {
                // A window not on screen yet only remembers it: mapped and
                // minimized, it could never be brought back (below).
                0 => {
                    host.minimized.set(true);
                    hidden || SDL_MinimizeWindow(window)
                }
                1 => SDL_MaximizeWindow(window),
                // A client has no request to leave the minimized state, so a
                // minimized window is put on screen again as a new one.
                2..=4 | 6 if host.minimized.take() => {
                    (hidden || SDL_HideWindow(window)) && SDL_ShowWindow(window)
                }
                2 => SDL_RestoreWindow(window),
                3 | 6 => SDL_RaiseWindow(window),
                4 => SDL_ShowWindow(window),
                5 => SDL_HideWindow(window),
                _ => return Err("unknown window operation".to_string()),
            }
        };
        // A client cannot raise itself without an activation token: refused,
        // it stays where it is.
        require(done || op == 3 || op == 6, sdl_error())?;
        Ok(1)
    })
}

/// Linux windows have no display link: the caller's loop paces their frames.
#[unsafe(no_mangle)]
pub extern "C" fn ys_window_frame_rate(w: u32, _level: c_int) -> c_int {
    main_boundary(-1, || get_host(w).map(|_| 0))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_frame(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let committed = get_host(w).map_or(0.0, |host| host.state.borrow().last_presented);
        let values = [0.0, 0.0, committed, 0.0, committed, 0.0, committed, 0.0];
        let count = (bytes / size_of::<f64>()).min(values.len());
        unsafe { ptr::copy_nonoverlapping(values.as_ptr(), out, count) };
        Ok(count as c_int)
    })
}

/// Sizes the window, and places it where the session lets a client: a popup
/// in its parent, or any window outside Wayland.
#[unsafe(no_mangle)]
pub extern "C" fn ys_window_set_rect(
    w: u32,
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
) -> c_int {
    main_boundary(-1, || {
        require(width > 0 && height > 0, "invalid window size")?;
        let host = get_host(w)?;
        let window = host.window.get();
        // The size first: a popup asks for its place with the size it has then,
        // and takes the size of the answer.
        require(
            unsafe { SDL_SetWindowSize(window, width, height) },
            sdl_error(),
        )?;
        if host.popup || !host.app.wayland {
            require(unsafe { SDL_SetWindowPosition(window, x, y) }, sdl_error())?;
        }
        host.geometry()?;
        Ok(1)
    })
}

/// The compositor animates a maximize; a client takes its rect at once.
#[unsafe(no_mangle)]
pub extern "C" fn ys_window_animate_rect(
    w: u32,
    x: c_int,
    y: c_int,
    width: c_int,
    height: c_int,
) -> c_int {
    ys_window_set_rect(w, x, y, width, height)
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_rect(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 4 * size_of::<f64>(),
            "short window rect",
        )?;
        let host = get_host(w)?;
        let window = host.window.get();
        let (mut x, mut y, mut width, mut height) = (0, 0, 0, 0);
        unsafe { SDL_GetWindowPosition(window, &mut x, &mut y) };
        require(
            unsafe { SDL_GetWindowSize(window, &mut width, &mut height) },
            sdl_error(),
        )?;
        for (i, value) in [x, y, width, height].into_iter().enumerate() {
            unsafe { *out.add(i) = f64::from(value) };
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_display(w: u32, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 9 * size_of::<f64>(),
            "short window display",
        )?;
        let host = get_host(w)?;
        if let Some((g, _)) = host.app.display_geometry() {
            let bounds = [0.0, 0.0, f64::from(g.width), f64::from(g.height)];
            let mut values = [bounds, bounds].concat();
            values.extend([g.scale, g.hz]);
            values.extend(bounds);
            let count = (bytes / size_of::<f64>()).min(values.len());
            unsafe { ptr::copy_nonoverlapping(values.as_ptr(), out, count) };
            return Ok(1);
        }
        let window = host.window.get();
        let display = unsafe { SDL_GetDisplayForWindow(window) };
        require(display != 0, sdl_error())?;
        let (mut bounds, mut usable) = (SDL_Rect::default(), SDL_Rect::default());
        let mut safe = SDL_Rect::default();
        require(
            unsafe {
                SDL_GetDisplayBounds(display, &mut bounds)
                    && SDL_GetDisplayUsableBounds(display, &mut usable)
                    && SDL_GetWindowSafeArea(window, &mut safe)
            },
            sdl_error(),
        )?;
        let scale = unsafe { SDL_GetWindowDisplayScale(window) };
        require(scale > 0.0, sdl_error())?;
        let mode = unsafe { SDL_GetCurrentDisplayMode(display) };
        let hz = if mode.is_null() {
            0.0
        } else {
            f64::from(unsafe { (*mode).refresh_rate })
        };
        let mut values = Vec::with_capacity(14);
        for rect in [bounds, usable] {
            values.extend([rect.x, rect.y, rect.w, rect.h].map(f64::from));
        }
        values.extend([f64::from(scale), hz]);
        values.extend([safe.x, safe.y, safe.w, safe.h].map(f64::from));
        let count = (bytes / size_of::<f64>()).min(values.len());
        unsafe { ptr::copy_nonoverlapping(values.as_ptr(), out, count) };
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_window_set_title(w: u32, title: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!title.is_null() || bytes == 0, "missing window title")?;
        let slice = if bytes == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(title, bytes) }
        };
        require(!slice.contains(&0), "window title contains NUL")?;
        let cstr = CString::new(slice).map_err(|_| "window title contains NUL".to_string())?;
        let host = get_host(w)?;
        require(
            unsafe { SDL_SetWindowTitle(host.window.get(), cstr.as_ptr()) },
            sdl_error(),
        )?;
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_window_set_parent(w: u32, parent: u32, modal: c_int) -> c_int {
    main_boundary(-1, || {
        let host = get_host(w)?;
        let owner = if parent == 0 {
            None
        } else {
            Some(get_host(parent)?)
        };
        require(
            modal == 0 || owner.is_some(),
            "a modal window needs a parent",
        )?;
        let mut above = owner.clone();
        while let Some(each) = above {
            require(
                !Rc::ptr_eq(&each, &host),
                "a window cannot be parented under itself",
            )?;
            above = each.parent.borrow().upgrade();
        }
        let window = host.window.get();
        if modal == 0 {
            require(unsafe { SDL_SetWindowModal(window, false) }, sdl_error())?;
        }
        let parent = owner.as_ref().map_or(ptr::null_mut(), |o| o.window.get());
        require(unsafe { SDL_SetWindowParent(window, parent) }, sdl_error())?;
        *host.parent.borrow_mut() = owner.as_ref().map_or_else(Weak::new, Rc::downgrade);
        if modal != 0 {
            require(unsafe { SDL_SetWindowModal(window, true) }, sdl_error())?;
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_text_input_active(h: u32) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        Ok(if unsafe { SDL_TextInputActive(host.window.get()) } {
            1
        } else {
            0
        })
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_text_input(
    h: u32,
    enabled: c_int,
    values: *const f64,
    n: usize,
) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let win = host.window.get();
        if enabled == 0 {
            host.text_input_traits.set(0);
            if unsafe { SDL_TextInputActive(win) } {
                require(unsafe { SDL_StopTextInput(win) }, sdl_error())?;
            }
            return Ok(1);
        }
        if n == 0 {
            require(
                unsafe { SDL_SetTextInputArea(win, ptr::null(), 0) },
                sdl_error(),
            )?;
        } else {
            require(
                !values.is_null() && n >= 4 * size_of::<f64>(),
                "short text input rectangle",
            )?;
            let v = unsafe { std::slice::from_raw_parts(values, 4) };
            let rect = SDL_Rect {
                x: v[0] as c_int,
                y: v[1] as c_int,
                w: (v[2] as c_int).max(1),
                h: (v[3] as c_int).max(1),
            };
            require(unsafe { SDL_SetTextInputArea(win, &rect, 0) }, sdl_error())?;
        }
        // Started again only when it is stopped or its traits change: on iOS
        // a restart re-adds the keyboard's text field.
        if !unsafe { SDL_TextInputActive(win) } || host.text_input_traits.get() != enabled {
            start_text_input(win, enabled)?;
            host.text_input_traits.set(enabled);
        }
        Ok(1)
    })
}

/// Starts (or restarts) text input with the keyboard traits packed in
/// `word` (`packTextEntry` in `renderer/text-entry.ts`, documented at
/// `ys_host_text_input` in `abi.h`): bit 1 autocorrect off, bits 2–3
/// capitalization (0 sentences, 1 none, 2 words, 3 characters), bit 4 a
/// hidden password. A plain 1 is prose: SDL's defaults, as before traits.
fn start_text_input(win: *mut SDL_Window, word: c_int) -> Result<(), String> {
    if word == 1 {
        return require(unsafe { SDL_StartTextInput(win) }, sdl_error());
    }
    let props = unsafe { SDL_CreateProperties() };
    require(props != 0, sdl_error())?;
    let capitalization = match (word >> 2) & 3 {
        1 => SDL_CAPITALIZE_NONE,
        2 => SDL_CAPITALIZE_WORDS,
        3 => SDL_CAPITALIZE_LETTERS,
        _ => SDL_CAPITALIZE_SENTENCES,
    };
    let kind = if word & 16 != 0 {
        SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_HIDDEN
    } else {
        SDL_TEXTINPUT_TYPE_TEXT
    };
    let started = unsafe {
        SDL_SetNumberProperty(props, SDL_PROP_TEXTINPUT_TYPE_NUMBER.as_ptr(), kind)
            && SDL_SetNumberProperty(
                props,
                SDL_PROP_TEXTINPUT_CAPITALIZATION_NUMBER.as_ptr(),
                capitalization,
            )
            && SDL_SetBooleanProperty(
                props,
                SDL_PROP_TEXTINPUT_AUTOCORRECT_BOOLEAN.as_ptr(),
                word & 2 == 0,
            )
            && SDL_StartTextInputWithProperties(win, props)
    };
    let error = if started { None } else { Some(sdl_error()) };
    unsafe { SDL_DestroyProperties(props) };
    match error {
        None => Ok(()),
        Some(error) => Err(error),
    }
}

// ---------------------------------------------------------------------------
// What macOS does natively and a Linux session does over D-Bus or files: the
// root binds those in TypeScript (`shell/platforms/linux-app/`), and these
// say so to a caller that reached for the native call.
// ---------------------------------------------------------------------------

fn elsewhere<T>(what: &str) -> Result<T, String> {
    Err(format!("{what} is not a native call on Linux"))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_export(
    _h: u32,
    _name: *const u8,
    _name_bytes: usize,
    _data: *const u8,
    _data_bytes: usize,
) -> c_int {
    boundary(-1, || elsewhere("File export"))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_files_export(
    _h: u32,
    _meta: *const u8,
    _meta_bytes: usize,
    _data: *const u8,
    _data_bytes: usize,
) -> c_int {
    boundary(-1, || elsewhere("File export"))
}

/// Drags files out of the window: `list` is their URIs, a line each. 0 when
/// no button is held, or this is no Wayland session's window.
///
/// # Safety
/// `list` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_files_drag(h: u32, list: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        require(!list.is_null() && bytes > 0, "nothing to drag")?;
        let surface = wayland_surface(host.window.get());
        if surface.is_null() {
            return Ok(0);
        }
        Ok(unsafe { yore_wayland_drags_begin(surface, list, bytes) })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_file_export_pending(h: u32) -> c_int {
    main_boundary(-1, || get_host(h).map(|_| 0))
}

/// Writes the document to `destination`. A printer is the Print dialog's, which
/// speaks to CUPS itself (shell/platforms/linux-app/print.ts).
///
/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_print_pdf(
    h: u32,
    pdf: *const u8,
    pdf_bytes: usize,
    _title: *const u8,
    _title_bytes: usize,
    destination: *const u8,
    destination_bytes: usize,
    _landscape: c_int,
) -> c_int {
    main_boundary(-1, || {
        get_host(h)?;
        let bytes = |data: *const u8, count: usize| -> &[u8] {
            if data.is_null() || count == 0 {
                &[]
            } else {
                unsafe { std::slice::from_raw_parts(data, count) }
            }
        };
        let document = bytes(pdf, pdf_bytes);
        require(!document.is_empty(), "empty print document")?;
        let path = String::from_utf8_lossy(bytes(destination, destination_bytes));
        let path = path.trim_end_matches('\0');
        if !path.is_empty() {
            std::fs::write(path, document).map_err(|error| error.to_string())?;
            return Ok(1);
        }
        elsewhere("Printing")
    })
}

/// A print is finished when `ys_host_print_pdf` returns.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_print_status(h: u32) -> c_int {
    main_boundary(-1, || get_host(h).map(|_| 1))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_panel_open(
    _h: u32,
    _json: *const u8,
    _bytes: usize,
) -> c_int {
    boundary(-1, || elsewhere("A file panel"))
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_file_panel_status(_out: *mut u8, _bytes: usize) -> c_int {
    boundary(-1, || elsewhere("A file panel"))
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_file_panel_cancel() -> c_int {
    0
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_trash(
    _path: *const u8,
    _path_bytes: usize,
    _out: *mut u8,
    _bytes: usize,
) -> c_int {
    boundary(-1, || elsewhere("Moving to the Trash"))
}

/// Where characters are drawn is not told: a reader reads without it, a
/// magnifier cannot follow the caret.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_text_geometry(h: u32, _callback: *const c_void) -> c_int {
    main_boundary(-1, || get_host(h).map(|_| 1))
}

/// The window has a tree to tell, or none any more. Its elements' places are in
/// the tree: they are not asked for one by one.
#[unsafe(no_mangle)]
pub extern "C" fn ys_host_accessibility_frames(h: u32, callback: *const c_void) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let mut reader = host.reader.borrow_mut();
        if callback.is_null() {
            reader.take();
        } else if reader.is_none() {
            *reader = Some(Reader::new(&host.app.reader));
        }
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_host_accessibility_wanted(h: u32) -> c_int {
    main_boundary(-1, || {
        let host = get_host(h)?;
        let reader = host.reader.borrow();
        Ok(reader.as_ref().map_or(0, Reader::wanted))
    })
}

fn to_reader(
    h: u32,
    bytes: *const u8,
    count: usize,
    publish: impl FnOnce(&mut Reader, &[u8]) -> Result<(), String>,
) -> c_int {
    main_boundary(-1, || {
        require(!bytes.is_null() || count == 0, "missing accessible text")?;
        let json = if count == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(bytes, count) }
        };
        if let Some(reader) = get_host(h)?.reader.borrow_mut().as_mut() {
            publish(reader, json)?;
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_accessibility_tree(
    h: u32,
    bytes: *const u8,
    count: usize,
) -> c_int {
    to_reader(h, bytes, count, Reader::publish_tree)
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_host_text_accessibility(
    h: u32,
    bytes: *const u8,
    count: usize,
) -> c_int {
    to_reader(h, bytes, count, Reader::publish_text)
}

// ---------------------------------------------------------------------------
// The caller's loop: a timer paces its frames (there are no display links
// here), and it can have input wake it from an idle wait (`wake.rs`).
// ---------------------------------------------------------------------------

#[link(name = "wayland-client")]
unsafe extern "C" {
    fn wl_display_get_fd(display: *mut c_void) -> c_int;
    fn wl_display_get_error(display: *mut c_void) -> c_int;
}

// client-frames.cc
unsafe extern "C" {
    fn yore_wayland_frame_ask(surface: *mut c_void) -> *mut c_void;
    fn yore_wayland_frame_shown(frame: *const c_void) -> c_int;
    fn yore_wayland_frame_end(frame: *mut c_void);
}

// client-drag.cc
unsafe extern "C" {
    fn yore_wayland_drags_start(display: *mut c_void);
    fn yore_wayland_drags_pump();
    fn yore_wayland_drags_forget(surface: *const c_void);
    fn yore_wayland_drags_descriptor() -> c_int;
    fn yore_wayland_drags_begin(surface: *mut c_void, list: *const u8, bytes: usize) -> c_int;
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_vsyncs(_out: *mut f64, _bytes: usize) -> c_int {
    0
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_presents(_out: *mut f64, _bytes: usize) -> c_int {
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_now() -> f64 {
    now_ms()
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_install(wake: Option<Wake>) -> c_int {
    main_boundary(0, || {
        let wake = wake.ok_or("no wake to call")?;
        let app = live_app()?;
        require(app.wake.borrow().is_none(), "the idle wait is installed")?;
        let (fds, display) = app.watched()?;
        let watch = FdWake::start(fds, display, wake)?;
        *app.wake.borrow_mut() = Some(watch);
        Ok(1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_uninstall() -> c_int {
    main_boundary(-1, || {
        if let Ok(app) = live_app() {
            app.wake.borrow_mut().take();
        }
        Ok(1)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_stats(out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let wakes = live_app()
            .ok()
            .and_then(|app| app.wake.borrow().as_ref().map(FdWake::wakes));
        // Waits that ended for input at 3, and whether it is installed at 8.
        let mut values = [0.0; 9];
        values[3] = wakes.unwrap_or(0) as f64;
        values[8] = f64::from(u8::from(wakes.is_some()));
        require(
            !out.is_null() && bytes >= size_of_val(&values),
            "short loop stats",
        )?;
        unsafe { ptr::copy_nonoverlapping(values.as_ptr(), out, values.len()) };
        Ok(values.len() as c_int)
    })
}

/// # Safety
/// Caller must pass valid pointers for the specified byte lengths (or null when empty).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_loop_frame(_out: *mut f64, _bytes: usize) -> c_int {
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_loop_wait(_flags: c_int, _seconds: f64) -> c_int {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: u32, state: f64, text: &str) -> Event {
        let mut event = Event::new();
        event.values[0] = f64::from(kind);
        event.values[4] = state;
        event.text = text.as_bytes().to_vec();
        event
    }

    #[test]
    fn a_drop_and_what_says_that_it_was_let_go_have_one_number() {
        let mut end = event(16, 1.0, "late");
        end.values[2] = 40.0;
        end.values[15] = 3.0;
        let held = end.let_go(7);
        assert_eq!((held.values[0], held.values[5]), (43.0, 7.0));
        assert_eq!((held.values[2], held.values[15]), (40.0, 3.0));
        assert_eq!((end.values[0], end.values[5]), (16.0, 7.0));
        assert!(held.text.is_empty() && !held.may_be_missed());
    }

    #[test]
    fn a_full_queue_misses_beginnings_and_no_ends() {
        for (kind, state, text) in [
            (2, 0.0, ""),
            (3, 1.0, ""),
            (8, 0.0, "a"),
            (9, 0.0, "ka"),
            (20, 0.0, ""),
            (24, 1.0, ""),
            (39, 2.0, ""),
        ] {
            assert!(event(kind, state, text).may_be_missed(), "{kind}");
        }
        for (kind, state) in [
            (1, 0.0),
            (4, 1.0),
            (6, 0.0),
            (7, 0.0),
            (9, 0.0),
            (10, 0.0),
            (12, 0.0),
            (16, 0.0),
            (24, 0.0),
            (37, 0.0),
            (39, 3.0),
            (39, 4.0),
            (42, 0.0),
        ] {
            assert!(!event(kind, state, "").may_be_missed(), "{kind}");
        }
        let mut held = event(6, 0.0, "A");
        held.values[9] = 1.0;
        assert!(held.may_be_missed());
    }
}
