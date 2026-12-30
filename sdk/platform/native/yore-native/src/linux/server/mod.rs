//! The desktop's Wayland server: Smithay's protocol state behind a small C
//! ABI, on the thread and GL context the desktop draws with.
//!
//! It keeps no window layout. The desktop maps each toplevel, popup and layer
//! surface to a window of its own, and drives this side with commands: which
//! surface the pointer is over and where, which one has the keyboard, what
//! size it gets. This side answers with events. The desktop draws a surface
//! by taking its layers (`ys_wl_layers`): the textures of its subsurface tree.
//!
//! A surface's origin, everywhere across the ABI, is the corner of its window
//! geometry, in logical pixels: a client's own shadow is outside it.

mod apart;
mod capture;
mod capture_session;
mod clipboard;
mod contained;
mod dialogs;
mod dmabuf;
mod drag;
mod focus;
mod foreign;
mod guards;
mod handlers;
mod idle;
mod ime;
mod layers;
mod pace;
mod pointer;
mod surfaces;
#[cfg(test)]
mod tests;
mod unread;
mod x11;
mod zones;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::{c_int, c_void};
use std::mem::size_of;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::net::UnixStream;
use std::ptr;
use std::rc::Weak;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use smithay::backend::input::{Axis, AxisSource, ButtonState, KeyState, Keycode};
use smithay::desktop::WindowSurfaceType;
use smithay::desktop::utils::{send_frames_surface_tree, under_from_surface_tree};
use smithay::input::keyboard::{FilterResult, KeyboardHandle, KeyboardTarget, Layout, XkbConfig};
use smithay::input::pointer::{AxisFrame, ButtonEvent, MotionEvent, PointerHandle};
use smithay::input::{Seat, SeatState};
use smithay::output::{Mode, Output, PhysicalProperties, Scale, Subpixel};
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::{EventLoop, Interest, LoopHandle, Mode as Trigger, PostAction};
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_toplevel::State as WindowState;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_keyboard_grab_v2::ZwpInputMethodKeyboardGrabV2;
use smithay::reexports::wayland_server::backend::{
    ClientData, ClientId, DisconnectReason, GlobalId, ObjectId,
};
use smithay::reexports::wayland_server::protocol::wl_keyboard::WlKeyboard;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client as WaylandClient, Display, DisplayHandle, Resource,
};
use smithay::utils::{Logical, Point, Rectangle, SERIAL_COUNTER, Serial, Size, Transform};
use smithay::wayland::compositor::{CompositorClientState, CompositorState, get_parent};
use smithay::wayland::cursor_shape::CursorShapeManagerState;
use smithay::wayland::fractional_scale::FractionalScaleManagerState;
use smithay::wayland::idle_inhibit::IdleInhibitManagerState;
use smithay::wayland::idle_notify::IdleNotifierState;
use smithay::wayland::input_method::{InputMethodManagerState, PopupSurface as CandidatesSurface};
use smithay::wayland::output::OutputManagerState;
use smithay::wayland::pointer_constraints::PointerConstraintsState;
use smithay::wayland::presentation::PresentationState;
use smithay::wayland::relative_pointer::RelativePointerManagerState;
use smithay::wayland::security_context::SecurityContextState;
use smithay::wayland::selection::data_device::DataDeviceState;
use smithay::wayland::selection::ext_data_control::DataControlState as ExtDataControlState;
use smithay::wayland::selection::primary_selection::PrimarySelectionState;
use smithay::wayland::selection::wlr_data_control::DataControlState as WlrDataControlState;
use smithay::wayland::shell::kde::decoration::KdeDecorationState;
use smithay::wayland::shell::wlr_layer::{LayerSurface, WlrLayerShellState};
use smithay::wayland::shell::xdg::decoration::XdgDecorationState;
use smithay::wayland::shell::xdg::{PopupSurface, ToplevelSurface, XdgShellState};
use smithay::wayland::shm::ShmState;
use smithay::wayland::single_pixel_buffer::SinglePixelBufferState;
use smithay::wayland::socket::ListeningSocketSource;
use smithay::wayland::text_input::TextInputManagerState;
use smithay::wayland::viewporter::ViewporterState;
use smithay::wayland::virtual_keyboard::VirtualKeyboardManagerState;
use smithay::wayland::xdg_activation::XdgActivationState;

use crate::skia::bridge::*;

use super::gl::Picture;
use super::host::now_ms;
use super::keyboard::Setup;
use super::keys::{self, By, Holder, Keys, REPEAT_DELAY, REPEAT_RATE};
use super::late;
use contained::Contained;
use focus::Focus;
use surfaces::Layer;

/// What an event says (its first value). The rest of the values follow it:
/// `[1]` the surface, `[2]` its client, `[3]` the text's length, `[4..]` the
/// event's own.
#[derive(Clone, Copy)]
#[repr(i32)]
enum Kind {
    /// A toplevel with something to show: `[4]` its client's process.
    Created = 1,
    /// `[4,5]` its size; for a popup `[6]` its parent and `[7,8]` its place
    /// in the parent; `[9..13]` the window geometry inside a buffer of
    /// `[13,14]` that leaves room around it (a client's own shadow).
    Content = 2,
    Title = 3,
    AppId = 4,
    /// Something outside asked for this window to come forward.
    /// `[4]` 0: nothing the user did there gives it the right.
    FocusRequested = 5,
    /// `[4]` 1: the client draws its own frame.
    Decoration = 6,
    Move = 7,
    /// `[4]` 1: maximize, 0: restore.
    Maximize = 8,
    Minimize = 9,
    /// `[4..8]` min width and height, max width and height (0: unbounded).
    Limits = 10,
    /// `[4]` the `xdg_toplevel` edges.
    Resize = 11,
    Destroyed = 12,
    /// The text names a CSS cursor (`none` hides it).
    Cursor = 13,
    /// `[4..8]` width, height and hotspot; the text is its RGBA pixels.
    CursorImage = 14,
    /// The surface's picture changed at the size it already had.
    Drawn = 15,
    /// `[4]` 1: cover the display, 0: go back.
    Fullscreen = 16,
    /// A popup wants a place: answer with `PlacePopup`. `[4]` its parent,
    /// `[5..9]` the place and size it would have in it, were there room.
    PopupPlace = 17,
    /// The titlebar menu, at `[4,5]`.
    WindowMenu = 18,
    /// `[4]` the toplevel it belongs to (0: none).
    Parent = 19,
    /// Something is dragged: `[4]` the surface to show at the pointer (0:
    /// none), `[5]` 1 when it has files.
    DragStarted = 20,
    /// `[4]` 1: a program took it.
    DragEnded = 21,
    /// Files let go on the desktop: `[4]` 1 when they are Yore's, the text is
    /// their list of URIs.
    Dropped = 22,
    /// What a surface outside any window asks (`layers.rs`): `[4]` how high
    /// (0 the background, 3 over everything), `[5]` the edges it holds on to
    /// (1 top, 2 bottom, 4 left, 8 right), `[6]` the room it keeps, `[7..11]`
    /// its margins, `[11]` whether it takes keys (1 always, 2 when pressed),
    /// `[12,13]` its size (0: the desktop's choice), `[14]` its process.
    /// Answer with `SIZE`.
    Layer = 23,
    /// `[4]` 1: the screen stays on while this window shows, 0: no more.
    Inhibit = 24,
    /// A picture of the screen, `[1]` its own number: `[4..8]` which part, in
    /// pixels, `[8]` 1 with the pointer, `[9]` 1 when it waits for the screen
    /// to change. Answer with `ys_wl_captured`.
    Capture = 25,
    /// The clipboard is another program's now: the text is the types it can be
    /// pasted as, a line each. `[4]` 1: the program left, and took it along.
    Copied = 26,
    /// `[4]` 1: a dialog its parent waits for, 0: not (`dialogs.rs`).
    Modal = 27,
    /// `[4..8]` how far past its window's left, top, right and bottom a
    /// toplevel takes the pointer: the edges a client resizes by are in the
    /// shadow it draws.
    Reach = 28,
    /// A program has the pointer: `[4]` 1 it stays in place, 2 it stays in the
    /// part `[5..9]` of the window, 0 it is free (`pointer.rs`).
    Held = 29,
    /// Its program wants it at `[4,5]` of the room windows have (`zones.rs`).
    Zoned = 30,
}

/// What the desktop asks (`ys_wl_command`).
mod command {
    pub const MOTION: i32 = 1;
    pub const BUTTON: i32 = 2;
    pub const LEAVE: i32 = 3;
    pub const AXIS: i32 = 4;
    pub const KEY: i32 = 5;
    pub const ACTIVATE: i32 = 6;
    pub const DEACTIVATE: i32 = 7;
    pub const SIZE: i32 = 8;
    pub const CLOSE: i32 = 9;
    pub const FRAME: i32 = 10;
    pub const PLACE_POPUP: i32 = 11;
    pub const DISMISS_POPUPS: i32 = 12;
    pub const STATE: i32 = 13;
    pub const OUTPUT: i32 = 14;
    /// The key `a` is held on, at `b`.
    pub const REPEAT: i32 = 15;
    pub const FLUSH: i32 = 16;
    pub const DROP: i32 = 17;
    pub const ACTIVE_NOW: i32 = 18;
    pub const KEEP_AWAKE: i32 = 19;
    pub const COPY: i32 = 20;
    pub const WENT: i32 = 21;
    pub const HOLD: i32 = 22;
    pub const LET_GO: i32 = 23;
    /// The room windows have.
    pub const ZONE: i32 = 24;
    /// Where a window is in it.
    pub const ZONED: i32 = 25;
    /// The desktop's frame around a window: top, bottom, left, right.
    pub const FRAMED: i32 = 26;
    /// The screen is locked, or open again.
    pub const SHUT: i32 = 27;
}

struct Event {
    values: [f64; 16],
    text: Vec<u8>,
}

static NEXT_CLIENT: AtomicU32 = AtomicU32::new(1);

/// What keeps a client from the rest of the computer.
#[derive(Clone, PartialEq, Eq)]
enum Kept {
    /// Nothing.
    Not,
    /// A sandbox: it came through the socket that one made for it
    /// (`wp_security_context`).
    Sandboxed,
    /// A sandbox of Yore's, for a program the user does not trust (`apart.rs`):
    /// what it is known as, by who started it, and what its user pastes with.
    Apart(Arc<str>, apart::Pastes),
}

struct Client {
    id: u32,
    kept: Kept,
    compositor: CompositorClientState,
    /// Told when it has gone.
    someone_left: Arc<AtomicBool>,
}

impl State {
    /// A program connects.
    fn admit(&mut self, stream: UnixStream, kept: Kept) -> std::io::Result<()> {
        let client = Arc::new(Client {
            id: NEXT_CLIENT.fetch_add(1, Ordering::Relaxed),
            kept,
            compositor: CompositorClientState::default(),
            someone_left: Arc::clone(&self.clipboard.someone_left),
        });
        self.display.insert_client(stream, client).map(drop)
    }
}

/// Whether a client may see what reaches past its own windows: the clipboard
/// without focus, and making sandboxes.
fn unsandboxed(client: &WaylandClient) -> bool {
    client
        .get_data::<Client>()
        .is_some_and(|data| data.kept == Kept::Not)
}

/// How many of the last presses and keys may still answer for a request.
const RECENT_INPUT: usize = 16;

impl ClientData for Client {
    fn initialized(&self, _client: ClientId) {}
    fn disconnected(&self, _client: ClientId, _reason: DisconnectReason) {
        self.someone_left.store(true, Ordering::Relaxed);
    }
}

#[derive(Clone)]
enum Role {
    Toplevel(ToplevelSurface),
    Popup(PopupSurface),
    /// A panel, a launcher or a wallpaper: outside any window.
    Layer(LayerSurface),
    /// What an input method offers for the text being composed.
    Candidates(CandidatesSurface),
    /// What is shown at the pointer while something is dragged.
    Icon,
}

/// A surface the desktop shows in a window of its own.
struct Shown {
    surface: WlSurface,
    role: Role,
    client: u32,
    /// The desktop has been told of it.
    announced: bool,
    /// Its picture's size, as last said.
    size: Size<i32, Logical>,
    /// The popup was asked to be placed.
    placing: bool,
    /// Its place in its parent, as last said.
    place: Point<i32, Logical>,
    /// Its smallest and largest size, as last said.
    limits: (Size<i32, Logical>, Size<i32, Logical>),
    /// How far past its window it takes the pointer, as last said.
    reach: [i32; 4],
    /// Whether the client draws its own frame; none while it has not said.
    own_frame: Option<bool>,
    /// What a layer surface asks, as last said.
    asked: Option<layers::Asked>,
}

pub struct State {
    display: DisplayHandle,
    #[allow(dead_code)]
    handle: LoopHandle<'static, State>,
    /// Skia's context, told whenever GL state was changed beside it.
    skia: *mut c_void,
    events: VecDeque<Event>,
    shown: HashMap<u32, Shown>,
    ids: HashMap<ObjectId, u32>,
    next_id: u32,
    /// Client pictures by the number `ys_wl_layers` gives them.
    pictures: HashMap<u32, Weak<Picture>>,
    next_picture: u32,
    /// Popups holding the keyboard, outermost first.
    grabs: Vec<u32>,
    /// The surface with the keyboard when no popup holds it.
    active: Option<u32>,
    /// The screen is locked: nobody has the keyboard, nor gets it.
    shut: bool,
    /// The last presses and keys sent to clients: what a request made in
    /// answer to the user's input names.
    input: VecDeque<(Serial, u32)>,
    /// Whom the last of them went to, and when.
    last_input: Option<(u32, Instant)>,
    /// Keys whose press went to a client, so its release must too, and whether
    /// `Keys` keeps count of each: as it was when the key went down, whatever
    /// the layout is by now.
    pressed: HashMap<u32, bool>,
    /// Those that `Keys` keeps no count of and that the program with the
    /// keyboard was told are down.
    heard: HashSet<u32>,
    /// The last key that went to a client.
    last_pressed: Option<u32>,
    /// A key that was not sent changed the modifiers: the program in front
    /// hears of them before the next that is.
    modifiers_unsent: bool,
    cursor: Option<WlSurface>,
    pace: pace::Pace,

    output: Output,
    output_global: GlobalId,
    seat: Seat<State>,
    keyboard: KeyboardHandle<State>,
    keys: Arc<Keys>,
    /// Those of programs that leave the repeating to the desktop.
    repeated: Vec<WlKeyboard>,
    /// What the input method took the keyboard with.
    method: Option<ZwpInputMethodKeyboardGrabV2>,
    /// The last key it was given, and when.
    asked: Option<(u32, u32)>,
    /// It was told that no text field is active, and did not let go yet.
    method_stopping: bool,
    /// Whose that hold is or was, and whether that program takes the keyboard
    /// anew for each text field.
    method_client: Option<ClientId>,
    method_renews: bool,
    /// What it was handed and did not give back, of the last second.
    unread: Vec<unread::Unread>,
    /// What each virtual keyboard of another program holds.
    virtual_keys: HashMap<ObjectId, unread::Virtual>,
    pointer: PointerHandle<State>,
    hold: pointer::Hold,
    drag: drag::Drag,
    /// The list of the files last dragged from the desktop.
    dragged: Vec<u8>,
    x11: Option<x11::X11>,
    gpu_buffers: Option<dmabuf::GpuBuffers>,

    compositor_state: CompositorState,
    shm_state: ShmState,
    xdg_shell_state: XdgShellState,
    #[allow(dead_code)]
    xdg_decoration_state: XdgDecorationState,
    kde_decoration_state: KdeDecorationState,
    seat_state: SeatState<State>,
    data_device_state: DataDeviceState,
    primary_selection_state: PrimarySelectionState,
    wlr_data_control_state: WlrDataControlState,
    ext_data_control_state: ExtDataControlState,
    xdg_activation_state: XdgActivationState,
    dialogs: dialogs::Dialogs,
    zones: zones::Zones,
    foreign: foreign::Foreign,
    captures: capture::Captures,
    clipboard: clipboard::Clipboard,
    layer_shell_state: WlrLayerShellState,
    idle_notifier_state: IdleNotifierState<State>,
}

struct Server {
    events: EventLoop<'static, State>,
    state: State,
}

thread_local! {
    static SERVER: RefCell<Option<Server>> = const { RefCell::new(None) };
}

/// The server's one descriptor, readable when a client or a timer needs
/// `ys_wl_dispatch`; none while there is no server.
pub fn descriptor() -> Option<RawFd> {
    SERVER.with_borrow(|server| server.as_ref().map(|server| server.events.as_raw_fd()))
}

/// Whether a program has the keyboard, and not the desktop itself.
pub fn has_keyboard() -> bool {
    SERVER.with_borrow(|server| {
        server
            .as_ref()
            .is_some_and(|server| server.state.keyboard.current_focus().is_some())
    })
}

fn output_mode(width: i32, height: i32, scale: f64) -> (Mode, Scale) {
    let pixels = |size: i32| (f64::from(size) * scale).round() as i32;
    let mode = Mode {
        size: (pixels(width), pixels(height)).into(),
        refresh: 60_000,
    };
    let scale = if scale.fract() == 0.0 {
        Scale::Integer(scale as i32)
    } else {
        Scale::Fractional(scale)
    };
    (mode, scale)
}

impl Server {
    fn start(
        skia: *mut c_void,
        size: (i32, i32),
        scale: f64,
        keys: Arc<Keys>,
    ) -> Result<(Self, String), String> {
        let events: EventLoop<'static, State> =
            EventLoop::try_new().map_err(|error| error.to_string())?;
        let handle = events.handle();
        let display: Display<State> = Display::new().map_err(|error| error.to_string())?;
        let dh = display.handle();

        let socket = ListeningSocketSource::new_auto().map_err(|error| error.to_string())?;
        let name = socket.socket_name().to_string_lossy().into_owned();
        let socket = Contained::new(socket, "the desktop's socket", true);
        handle
            .insert_source(socket, |stream, (), state| {
                if let Err(error) = state.admit(stream, Kept::Not) {
                    eprintln!("[wayland] a client could not connect: {error}");
                }
            })
            .map_err(|error| error.to_string())?;
        let mut told = false;
        handle
            .insert_source(
                Generic::new(display, Interest::READ, Trigger::Level),
                move |_, display, state| {
                    // Safety: the display is not dropped here.
                    let heard = unsafe { display.get_mut().dispatch_clients(state) };
                    if let Err(error) = &heard
                        && !told
                    {
                        eprintln!("[wayland] programs were not heard: {error}");
                    }
                    told = heard.is_err();
                    Ok(PostAction::Continue)
                },
            )
            .map_err(|error| error.to_string())?;

        let output = Output::new(
            "Yore-1".into(),
            PhysicalProperties {
                size: (0, 0).into(),
                subpixel: Subpixel::Unknown,
                make: "Yore".into(),
                model: "Desktop".into(),
            },
        );
        let (mode, output_scale) = output_mode(size.0, size.1, scale);
        output.change_current_state(
            Some(mode),
            Some(Transform::Normal),
            Some(output_scale),
            Some((0, 0).into()),
        );
        output.set_preferred(mode);
        OutputManagerState::new_with_xdg_output::<State>(&dh);
        let output_global = output.create_global::<State>(&dh);

        let mut seat_state = SeatState::new();
        let mut seat = seat_state.new_wl_seat(&dh, "seat0");
        let pointer = seat.add_pointer();
        let keyboard = seat
            .add_keyboard(XkbConfig::default(), REPEAT_DELAY, REPEAT_RATE)
            .map_err(|error| format!("no keyboard layout: {error}"))?;
        if let Some(offered) = seat.global() {
            focus::offer_repeats(&dh, offered)?;
        }

        let primary_selection_state = PrimarySelectionState::new::<State>(&dh);
        ViewporterState::new::<State>(&dh);
        SinglePixelBufferState::new::<State>(&dh);
        FractionalScaleManagerState::new::<State>(&dh);
        CursorShapeManagerState::new::<State>(&dh);
        PointerConstraintsState::new::<State>(&dh);
        RelativePointerManagerState::new::<State>(&dh);
        PresentationState::new::<State>(&dh, libc::CLOCK_MONOTONIC as u32);
        SecurityContextState::new::<State, _>(&dh, unsandboxed);
        TextInputManagerState::new::<State>(&dh);
        // What reads every key and types in any window: no sandbox's.
        InputMethodManagerState::new::<State, _>(&dh, unsandboxed);
        VirtualKeyboardManagerState::new::<State, _>(&dh, unsandboxed);
        IdleInhibitManagerState::new::<State>(&dh);
        let gpu_buffers = dmabuf::GpuBuffers::start(&dh)
            .inspect_err(|error| eprintln!("[wayland] programs draw in memory: {error}"))
            .ok();
        let x11 = x11::X11::start(&handle, &name);
        let idle_loop = handle.clone();
        let pace = pace::Pace::start(&handle)?;
        let mut state = State {
            handle,
            skia,
            events: VecDeque::new(),
            shown: HashMap::new(),
            ids: HashMap::new(),
            next_id: 1,
            pictures: HashMap::new(),
            next_picture: 1,
            grabs: Vec::new(),
            active: None,
            shut: false,
            input: VecDeque::new(),
            last_input: None,
            pressed: HashMap::new(),
            heard: HashSet::new(),
            last_pressed: None,
            modifiers_unsent: false,
            cursor: None,
            pace,
            output,
            output_global,
            seat,
            keyboard,
            keys,
            repeated: Vec::new(),
            method: None,
            asked: None,
            method_stopping: false,
            method_client: None,
            method_renews: false,
            unread: Vec::new(),
            virtual_keys: HashMap::new(),
            pointer,
            hold: pointer::Hold::default(),
            drag: drag::Drag::default(),
            dragged: Vec::new(),
            x11,
            gpu_buffers,
            compositor_state: CompositorState::new_v6::<State>(&dh),
            shm_state: ShmState::new::<State>(&dh, vec![]),
            xdg_shell_state: XdgShellState::new::<State>(&dh),
            xdg_decoration_state: XdgDecorationState::new::<State>(&dh),
            kde_decoration_state: KdeDecorationState::new::<State>(
                &dh,
                handlers::KdeDefaultMode::Server,
            ),
            seat_state,
            data_device_state: DataDeviceState::new::<State>(&dh),
            wlr_data_control_state: WlrDataControlState::new::<State, _>(
                &dh,
                Some(&primary_selection_state),
                unsandboxed,
            ),
            ext_data_control_state: ExtDataControlState::new::<State, _>(
                &dh,
                Some(&primary_selection_state),
                unsandboxed,
            ),
            primary_selection_state,
            xdg_activation_state: XdgActivationState::new::<State>(&dh),
            dialogs: dialogs::Dialogs::start(&dh),
            zones: zones::Zones::start(&dh, size),
            foreign: foreign::Foreign::start(&dh),
            captures: capture::Captures::start(&dh),
            clipboard: clipboard::Clipboard::default(),
            // Over or under every window: no sandbox's.
            layer_shell_state: WlrLayerShellState::new_with_filter::<State, _>(&dh, unsandboxed),
            idle_notifier_state: IdleNotifierState::new(&dh, idle_loop),
            display: dh,
        };
        state.await_x11();
        Ok((Self { events, state }, name))
    }

    fn dispatch(&mut self) -> Result<(), String> {
        self.events
            .dispatch(Some(Duration::ZERO), &mut self.state)
            .map_err(|error| error.to_string())?;
        self.state.look_after_clipboard();
        self.state.look_after_gpu_buffers();
        self.state.look_after_hold();
        self.flush();
        Ok(())
    }

    fn flush(&mut self) {
        if let Err(error) = self.state.display.flush_clients() {
            eprintln!("[wayland] flush: {error}");
        }
    }
}

/// The top of a subsurface tree.
fn root_of(surface: &WlSurface) -> WlSurface {
    let mut root = surface.clone();
    while let Some(parent) = get_parent(&root) {
        root = parent;
    }
    root
}

/// The evdev button a DOM button number stands for.
const fn button_code(button: i32) -> Option<u32> {
    Some(match button {
        0 => 0x110,
        1 => 0x112,
        2 => 0x111,
        3 => 0x113,
        4 => 0x114,
        _ => return None,
    })
}

impl State {
    /// Skia is told that GL calls were made beside it.
    fn drew_beside_skia(&self) {
        unsafe { yore_skia_gl_reset_state(self.skia) };
    }

    /// CLOCK_MONOTONIC in milliseconds, as the devices' own times are: every
    /// time a program is told is of one clock.
    fn time(&self) -> u32 {
        now_ms() as u64 as u32
    }

    fn emit(&mut self, kind: Kind, id: u32, own: &[f64], text: &[u8]) {
        let mut values = [0.0; 16];
        values[0] = f64::from(kind as i32);
        values[1] = f64::from(id);
        values[2] = self
            .shown
            .get(&id)
            .map_or(0.0, |shown| f64::from(shown.client));
        values[3] = text.len() as f64;
        values[4..4 + own.len()].copy_from_slice(own);
        self.events.push_back(Event {
            values,
            text: text.to_vec(),
        });
    }

    fn id_of(&self, surface: &WlSurface) -> Option<u32> {
        self.ids.get(&surface.id()).copied()
    }

    fn client_of(&self, surface: &WlSurface) -> u32 {
        surface
            .client()
            .and_then(|client| client.get_data::<Client>().map(|data| data.id))
            .unwrap_or(0)
    }

    fn show(&mut self, surface: &WlSurface, role: Role) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        self.ids.insert(surface.id(), id);
        self.shown.insert(
            id,
            Shown {
                surface: surface.clone(),
                role,
                client: self.client_of(surface),
                announced: false,
                size: Size::default(),
                placing: false,
                place: Point::default(),
                limits: (Size::default(), Size::default()),
                reach: [0; 4],
                own_frame: None,
                asked: None,
            },
        );
        id
    }

    /// The surface is gone, or has nothing to show any more.
    fn unshow(&mut self, id: u32) {
        let Some(shown) = self.shown.get(&id) else {
            return;
        };
        if shown.announced {
            self.emit(Kind::Destroyed, id, &[], &[]);
        }
        if let Some(shown) = self.shown.remove(&id) {
            self.ids.remove(&shown.surface.id());
        }
        if self.grabs.contains(&id) {
            self.grabs.retain(|&grab| grab != id);
            self.focus_keyboard();
        }
        if self.active == Some(id) {
            self.active = None;
            self.focus_keyboard();
        }
    }

    /// The keyboard goes to the innermost popup that asked for it, else to
    /// the desktop's active window.
    fn focus_keyboard(&mut self) {
        let surface = self
            .grabs
            .last()
            .copied()
            .or(self.active)
            .and_then(|id| self.shown.get(&id))
            .map(|shown| Focus(shown.surface.clone()));
        let keyboard = self.keyboard.clone();
        if keyboard.current_focus() != surface {
            keyboard.set_focus(self, surface, SERIAL_COUNTER.next_serial());
        }
    }

    /// Tells the popups holding the keyboard that `ends` picks that they are
    /// over, the innermost first. The keyboard leaves them at once: their
    /// programs may be slow to take them down, or never do.
    fn end_grabs(&mut self, ends: impl Fn(&Self, u32) -> bool) {
        let (ended, kept): (Vec<u32>, Vec<u32>) = std::mem::take(&mut self.grabs)
            .into_iter()
            .partition(|&id| ends(self, id));
        self.grabs = kept;
        for id in ended.into_iter().rev() {
            if let Some(Role::Popup(popup)) = self.shown.get(&id).map(|shown| &shown.role) {
                popup.send_popup_done();
            }
        }
        self.focus_keyboard();
    }

    /// The window or panel that popup `id` is opened from, through others or
    /// not.
    fn opened_from(&self, mut id: u32) -> u32 {
        while let Some(Role::Popup(popup)) = self.shown.get(&id).map(|shown| &shown.role)
            && let Some(parent) = popup.get_parent_surface().and_then(|it| self.id_of(&it))
        {
            id = parent;
        }
        id
    }

    /// Whether `client` shows a panel: its menus are of no window.
    fn has_panel(&self, client: u32) -> bool {
        self.shown
            .values()
            .any(|shown| shown.client == client && matches!(shown.role, Role::Layer(_)))
    }

    fn activate(&mut self, id: Option<u32>) {
        let same = self.active == id;
        self.active = id;
        for (&other, shown) in &self.shown {
            let Role::Toplevel(toplevel) = &shown.role else {
                continue;
            };
            let changed = toplevel.with_pending_state(|pending| {
                if Some(other) == id && !pending.states.contains(WindowState::Suspended) {
                    pending.states.set(WindowState::Activated)
                } else {
                    pending.states.unset(WindowState::Activated)
                }
            });
            if changed && toplevel.is_initial_configure_sent() {
                toplevel.send_pending_configure();
            }
        }
        // A menu of another window would hear what is typed in this one.
        self.end_grabs(|state, menu| {
            let client = state.shown.get(&menu).map(|shown| shown.client);
            !same
                && Some(state.opened_from(menu)) != id
                && !client.is_some_and(|client| state.has_panel(client))
        });
    }

    /// Takes the keyboard from everyone, a panel's menu too, until the screen
    /// is open again and the desktop says who is to have it.
    fn shut(&mut self, shut: bool) {
        self.shut = shut;
        if shut {
            self.activate(None);
            self.end_grabs(|_, _| true);
        }
    }

    fn sent_input(&mut self, serial: Serial, to: Option<WlSurface>) {
        let Some(client) = to.map(|surface| self.client_of(&surface)) else {
            return;
        };
        if self.input.len() == RECENT_INPUT {
            self.input.pop_front();
        }
        self.input.push_back((serial, client));
        self.last_input = Some((client, Instant::now()));
    }

    /// Hands on what a virtual keyboard does. An input method is given every key
    /// first, and gives back by one what it has no use for: that is the user's
    /// own input too, under the serials it goes on with, and the key is let go
    /// when the user's is, however late the method says so.
    fn typed_back(
        &mut self,
        client: &WaylandClient,
        evdev: u32,
        down: bool,
        hand_on: impl FnOnce(&mut Self),
    ) {
        let keys = self.keys.clone();
        late::way(|| {
            let to = self.keyboard.current_focus();
            let to = to.and_then(|focus| self.id_of(&focus.0));
            let went = if down { "down" } else { "up" };
            format!("  {evdev} {went} by a program's keyboard, to {to:?}")
        });
        // As it was when it went down: the layout may be another by now.
        let counted = self.pressed.get(&evdev).copied();
        let counted = counted.unwrap_or_else(|| keys.repeats(evdev));
        let by_method = self
            .method()
            .and_then(|method| method.client())
            .is_some_and(|method| method == *client);
        if by_method {
            self.method_read(evdev, down);
        }
        if !counted {
            // The keyboard changed hands since, and who has it knows.
            if by_method && down == self.heard.contains(&evdev) {
                return;
            }
            self.hears(evdev, down);
        }
        let given_back = counted && by_method;
        if given_back && !down {
            keys.told().release_in_program(evdev, self.time());
            return;
        }
        let focus = (self.pressed.contains_key(&evdev) || self.last_pressed == Some(evdev))
            .then(|| self.keyboard.current_focus())
            .flatten()
            .map(|focus| focus.0);
        let before = SERIAL_COUNTER.next_serial();
        hand_on(self);
        if given_back && let Some((_, since)) = self.asked.take_if(|(asked, _)| *asked == evdev) {
            late::say("given back by the input method", evdev, since, self.time());
        }
        if given_back && let Some(focus) = self.keyboard.current_focus() {
            let holder = Holder::Program(self.keyboards(&focus.0));
            keys.told().pressed(evdev, holder, By::Method, self.time());
        }
        let after = SERIAL_COUNTER.next_serial();
        // One for each keyboard its program has.
        let mut serial = u32::from(before).wrapping_add(1);
        while focus.is_some() && serial != u32::from(after) {
            self.sent_input(Serial::from(serial), focus.clone());
            serial = serial.wrapping_add(1);
        }
    }

    /// Whether `serial` is input the user gave `surface`'s client just now. A
    /// program asks for the pointer, the keyboard or the front only in answer
    /// to that.
    fn answers_input(&self, serial: Serial, surface: &WlSurface) -> bool {
        self.input.contains(&(serial, self.client_of(surface)))
            || surface
                .client()
                .is_some_and(|client| self.keys.told().sent(serial.into(), &client.id()))
    }

    /// Whether `client` has the desktop's active window.
    fn is_active_client(&self, client: u32) -> bool {
        self.active
            .and_then(|id| self.shown.get(&id))
            .is_some_and(|shown| shown.client == client)
    }

    fn motion(&mut self, id: u32, x: f64, y: f64) {
        if self.hold.locked_by(id) {
            return;
        }
        let Some(shown) = self.shown.get(&id) else {
            return;
        };
        let location: Point<f64, Logical> = (x, y).into();
        let origin = surfaces::geometry(&shown.surface).loc;
        let under = under_from_surface_tree(
            &shown.surface,
            location,
            (-origin.x, -origin.y),
            WindowSurfaceType::ALL,
        )
        .map(|(surface, at)| (surface, at.to_f64()))
        .filter(|(surface, _)| self.may_hear_drag(surface));
        if let Some((_, start)) = &under {
            self.hold.moved(location, *start);
        }
        let event = MotionEvent {
            location,
            serial: SERIAL_COUNTER.next_serial(),
            time: self.time(),
        };
        let pointer = self.pointer.clone();
        pointer.motion(self, under, &event);
        pointer.frame(self);
    }

    fn leave(&mut self) {
        let event = MotionEvent {
            location: (-1.0, -1.0).into(),
            serial: SERIAL_COUNTER.next_serial(),
            time: self.time(),
        };
        let pointer = self.pointer.clone();
        pointer.motion(self, None, &event);
        pointer.frame(self);
    }

    fn button(&mut self, button: i32, released: bool) {
        let Some(button) = button_code(button) else {
            return;
        };
        let serial = SERIAL_COUNTER.next_serial();
        self.sent_input(serial, self.pointer.current_focus());
        let event = ButtonEvent {
            serial,
            time: self.time(),
            button,
            state: if released {
                ButtonState::Released
            } else {
                ButtonState::Pressed
            },
        };
        let pointer = self.pointer.clone();
        pointer.button(self, &event);
        pointer.frame(self);
    }

    /// `dx, dy` in logical pixels; `steps` in 120ths of a wheel click.
    fn axis(&mut self, (dx, dy): (f64, f64), (steps_x, steps_y): (f64, f64)) {
        let mut frame = AxisFrame::new(self.time()).source(if steps_x != 0.0 || steps_y != 0.0 {
            AxisSource::Wheel
        } else {
            AxisSource::Finger
        });
        for (axis, value, steps) in [
            (Axis::Horizontal, dx, steps_x),
            (Axis::Vertical, dy, steps_y),
        ] {
            if value != 0.0 {
                frame = frame.value(axis, value);
                if steps != 0.0 {
                    frame = frame.v120(axis, steps.round() as i32);
                }
            }
        }
        let pointer = self.pointer.clone();
        pointer.axis(self, frame);
        pointer.frame(self);
    }

    /// Every key of the session comes here, so the modifiers a client is told
    /// are always right; `forward` says whether the focused client gets the
    /// key itself or the desktop kept it. `time` is when it was typed.
    fn key(&mut self, evdev: u32, down: bool, forward: bool, time: u32) {
        let keys = self.keys.clone();
        let was = self.pressed.get(&evdev).copied();
        let counted = was.unwrap_or_else(|| keys.repeats(evdev));
        let mut forward = if down {
            forward && was.is_none()
        } else {
            was.is_some()
        };
        if !down {
            self.pressed.remove(&evdev);
        } else if forward {
            self.pressed.insert(evdev, counted);
        }
        if forward && counted && !down {
            // Whoever held it has heard of it by now, or hears it here.
            keys.told().release(evdev, time);
            forward = false;
        }
        let serial = SERIAL_COUNTER.next_serial();
        let keyboard = self.keyboard.clone();
        let modifiers = keyboard.modifier_state();
        late::way(|| {
            let went = if down { "down" } else { "up" };
            let to = match (forward, self.method()) {
                (false, _) if counted && !down && was.is_some() => "whoever held it",
                (false, _) => "nobody",
                (true, Some(_)) => "the input method",
                (true, None) => "the program",
            };
            let held = modifiers.serialized.depressed;
            format!("{evdev} {went} (modifiers were {held}), for {to}")
        });
        if forward && down {
            self.last_pressed = Some(evdev);
        }
        let focus = keyboard.current_focus().map(|focus| focus.0);
        if forward {
            if std::mem::take(&mut self.modifiers_unsent)
                && let Some(surface) = &focus
            {
                let seat = self.seat.clone();
                surface.modifiers(&seat, self, modifiers, serial);
                if let Some(method) = self.method() {
                    let held = modifiers.serialized;
                    method.modifiers(
                        serial.into(),
                        held.depressed,
                        held.latched,
                        held.locked,
                        held.layout_effective,
                    );
                }
            }
            self.sent_input(serial, focus.clone());
        }
        keyboard.input::<(), _>(
            self,
            Keycode::new(evdev + 8),
            if down {
                KeyState::Pressed
            } else {
                KeyState::Released
            },
            serial,
            time,
            |state, modifiers, key| {
                if forward {
                    if down
                        && let Some(focus) = &focus
                        && apart::pastes(focus, modifiers, &key, evdev, &state.pressed)
                    {
                        state.hand_over(focus);
                    }
                    FilterResult::Forward
                } else {
                    FilterResult::Intercept(())
                }
            },
        );
        if forward && self.method().is_some() {
            self.method_handed(evdev, down, time);
        }
        if forward && counted {
            let now = self.time();
            late::say("handed on", evdev, time, now);
            let holder = match self.method() {
                Some(method) => {
                    self.asked = Some((evdev, now));
                    Holder::Method(method)
                }
                None => Holder::Program(
                    keyboard
                        .current_focus()
                        .map(|focus| self.keyboards(&focus.0))
                        .unwrap_or_default(),
                ),
            };
            keys.told().pressed(evdev, holder, By::Desktop, time);
        }
        self.modifiers_unsent |= !forward && keyboard.modifier_state() != modifiers;
    }

    /// Whoever holds a key lets go of it: it is not theirs any more, though
    /// it may be down for a while yet (the screen was locked).
    fn let_go(&mut self) {
        let time = self.time();
        self.keys.told().release_all(time);
        self.forget_unread();
    }

    fn set_keyboard(&mut self, setup: &Setup) -> Result<(), String> {
        let keyboard = self.keyboard.clone();
        let before = keyboard.modifier_state();
        keyboard
            .set_xkb_config(self, setup.config())
            .map_err(|error| error.to_string())?;
        // It begins with nothing locked.
        let mut locked = keyboard.modifier_state();
        (locked.caps_lock, locked.num_lock) = (before.caps_lock, before.num_lock);
        keyboard.set_modifier_state(locked);
        self.modifiers_unsent = true;
        keyboard.change_repeat_info(setup.rate as i32, setup.delay as i32);
        self.say_who_repeats();
        self.keyboard_layout(Some(setup.active));
        Ok(())
    }

    fn keyboard_layout(&mut self, index: Option<u32>) -> u32 {
        let keyboard = self.keyboard.clone();
        keyboard.with_xkb_state(self, |mut xkb| {
            let there_is = |index: &u32| {
                xkb.xkb()
                    .lock()
                    .unwrap()
                    .layouts()
                    .any(|each| each.0 == *index)
            };
            if let Some(index) = index.filter(there_is) {
                xkb.set_layout(Layout(index));
            }
            xkb.xkb().lock().unwrap().active_layout().0
        })
    }

    fn resize(&mut self, id: u32, size: (i32, i32), resizing: bool) {
        let toplevel = match self.shown.get(&id).map(|shown| &shown.role) {
            Some(Role::Toplevel(toplevel)) => toplevel,
            Some(Role::Layer(layer)) => {
                layer.with_pending_state(|pending| pending.size = Some(size.into()));
                // One that shows nothing waits to be told, whatever it was before.
                if self.shown.get(&id).is_some_and(|shown| shown.announced) {
                    layer.send_pending_configure();
                } else {
                    layer.send_configure();
                }
                return;
            }
            _ => return,
        };
        toplevel.with_pending_state(|pending| {
            pending.size = (size.0 > 0 && size.1 > 0).then(|| size.into());
            if resizing {
                pending.states.set(WindowState::Resizing);
            } else {
                pending.states.unset(WindowState::Resizing);
            }
        });
        toplevel.send_pending_configure();
    }

    /// What the window is now, however it came to be: bit 0 maximized,
    /// bit 1 fullscreen, bit 2 out of sight.
    /// One out of sight is not the active one: SDL takes being activated for
    /// being restored.
    fn window_state(&mut self, id: u32, bits: i32) {
        let active = self.active == Some(id) && bits & 4 == 0;
        let Some(Role::Toplevel(toplevel)) = self.shown.get(&id).map(|shown| &shown.role) else {
            return;
        };
        toplevel.with_pending_state(|pending| {
            for (on, state) in [
                (bits & 1 != 0, WindowState::Maximized),
                (bits & 2 != 0, WindowState::Fullscreen),
                (bits & 4 != 0, WindowState::Suspended),
                (active, WindowState::Activated),
            ] {
                if on {
                    pending.states.set(state);
                } else {
                    pending.states.unset(state);
                }
            }
        });
        if toplevel.is_initial_configure_sent() {
            toplevel.send_pending_configure();
        }
    }

    fn close(&mut self, id: u32) {
        match self.shown.get(&id).map(|shown| shown.role.clone()) {
            Some(Role::Toplevel(toplevel)) => toplevel.send_close(),
            Some(Role::Popup(_)) if self.grabs.contains(&id) => {
                // And the menus opened from it.
                let from = self.grabs.iter().position(|&menu| menu == id);
                let ends = self.grabs[from.unwrap_or(0)..].to_vec();
                self.end_grabs(|_, menu| ends.contains(&menu));
            }
            Some(Role::Popup(popup)) => popup.send_popup_done(),
            Some(Role::Layer(layer)) => layer.send_close(),
            Some(Role::Candidates(_) | Role::Icon) | None => {}
        }
    }

    /// The desktop has shown the surface's last picture: its client may draw
    /// the next.
    fn presented(&mut self, id: u32) {
        if let Some(shown) = self.shown.get(&id) {
            self.send_frames(&shown.surface);
        }
    }

    fn send_frames(&self, surface: &WlSurface) {
        let output = self.output.clone();
        send_frames_surface_tree(
            surface,
            &self.output,
            Duration::from_millis(u64::from(self.time())),
            None,
            |_, _| Some(output.clone()),
        );
    }

    /// Places a popup within `room`, the part of its parent's coordinates it
    /// may use, and tells its client.
    fn place_popup(&mut self, id: u32, room: Rectangle<i32, Logical>) {
        let popup = match self.shown.get(&id).map(|shown| shown.role.clone()) {
            Some(Role::Popup(popup)) => popup,
            Some(Role::Candidates(popup)) => {
                self.place_candidates(id, &popup, room);
                return;
            }
            _ => return,
        };
        popup.with_pending_state(|pending| {
            pending.geometry = pending.positioner.get_unconstrained_geometry(room);
        });
        if popup.is_initial_configure_sent() {
            let _ = popup.send_pending_configure();
        } else if let Err(error) = popup.send_configure() {
            eprintln!("[wayland] popup configure: {error}");
        }
    }

    /// Takes down every popup that holds input, but those of the client whose
    /// surface `inside` was pressed: it takes down its own.
    fn dismiss_popups(&mut self, inside: u32) {
        let client = self.shown.get(&inside).map(|shown| shown.client);
        self.end_grabs(|state, menu| state.shown.get(&menu).map(|shown| shown.client) != client);
    }

    fn set_output(&mut self, width: i32, height: i32, scale: f64) {
        let (mode, scale) = output_mode(width, height, scale);
        self.output
            .change_current_state(Some(mode), None, Some(scale), None);
        self.output.set_preferred(mode);
        self.capture_sizes();
        // The output's own word is not enough: a program draws each surface as
        // sharp as it is told for that one.
        for shown in self.shown.values().filter(|shown| shown.announced) {
            self.enter_output(&shown.surface);
        }
    }

    fn command(&mut self, op: i32, id: u32, [a, b, c, d]: [f64; 4]) -> Result<(), String> {
        match op {
            command::MOTION => self.motion(id, a, b),
            command::BUTTON => self.button(a as i32, b != 0.0),
            command::LEAVE => self.leave(),
            command::AXIS => self.axis((a, b), (c, d)),
            command::KEY => self.key(a as u32, b != 0.0, c != 0.0, d as u64 as u32),
            command::REPEAT => self.keys.told().repeat(a as u32, b as u64 as u32),
            command::LET_GO => self.let_go(),
            command::ACTIVATE => self.activate(Some(id)),
            command::DEACTIVATE => self.activate(None),
            command::SHUT => self.shut(a != 0.0),
            command::SIZE => self.resize(id, (a as i32, b as i32), c != 0.0),
            command::CLOSE => self.close(id),
            command::FRAME => self.presented(id),
            command::PLACE_POPUP => self.place_popup(
                id,
                Rectangle::new((a as i32, b as i32).into(), (c as i32, d as i32).into()),
            ),
            command::DISMISS_POPUPS => self.dismiss_popups(id),
            command::STATE => self.window_state(id, a as i32),
            command::OUTPUT => self.set_output(a as i32, b as i32, c),
            command::DROP => self.drop_here()?,
            command::ACTIVE_NOW => self.active_now(),
            command::COPY => self.copy(),
            command::KEEP_AWAKE => self.keep_awake(a != 0.0),
            command::WENT => self.went(a, b),
            command::HOLD => self.allow_hold(id),
            command::ZONE => self.set_zone((a as i32, b as i32)),
            command::ZONED => self.zoned(id, (a as i32, b as i32)),
            command::FRAMED => self.framed(id, [a, b, c, d].map(|side| side as i32)),
            _ => return Err(format!("unknown Wayland command {op}")),
        }
        self.look_after_hold();
        Ok(())
    }
}

/// Sets what programs' keys type, if any program is served.
pub fn set_keyboard(setup: &Setup) -> Result<bool, String> {
    if SERVER.with_borrow(Option::is_none) {
        return Ok(false);
    }
    with_server(|server| server.state.set_keyboard(setup).map(|()| true))
}

/// Takes a layout, if one is asked for, and returns the one in use.
pub fn keyboard_layout(index: Option<u32>) -> Option<u32> {
    with_server(|server| Ok(server.state.keyboard_layout(index))).ok()
}

fn with_server<T>(run: impl FnOnce(&mut Server) -> Result<T, String>) -> Result<T, String> {
    SERVER.with_borrow_mut(|server| {
        run(server
            .as_mut()
            .ok_or_else(|| "no Wayland server is running".to_string())?)
    })
}

/// Starts the server for a display of `width × height` logical pixels, drawing
/// with `host`'s GL context. Writes the socket's name to `out` and returns its
/// length.
///
/// # Safety
/// `out` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_start(
    width: c_int,
    height: c_int,
    scale: f64,
    out: *mut u8,
    bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        require(width > 0 && height > 0 && scale > 0.0, "invalid display")?;
        require(
            SERVER.with_borrow(Option::is_none),
            "a Wayland server is already running",
        )?;
        let (server, name) = Server::start(
            super::host::skia_context()?,
            (width, height),
            scale,
            keys::shared(),
        )?;
        require(!out.is_null() && bytes >= name.len(), "short socket name")?;
        unsafe { ptr::copy_nonoverlapping(name.as_ptr(), out, name.len()) };
        SERVER.with_borrow_mut(|cell| *cell = Some(server));
        Ok(name.len() as c_int)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_stop() -> c_int {
    main_boundary(-1, || {
        let server = SERVER.with_borrow_mut(Option::take);
        if let Some(server) = &server {
            let dh = &server.state.display;
            dh.remove_global::<State>(server.state.output_global.clone());
        }
        drop(server);
        Ok(1)
    })
}

/// Reads what clients sent and returns how many events wait.
#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_dispatch() -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            server.dispatch()?;
            Ok(c_int::try_from(server.state.events.len()).unwrap_or(c_int::MAX))
        })
    })
}

/// The next event: 1 and it is taken, 2 and `text` was too short for it
/// (its length is in `[3]`), 0 for none.
///
/// # Safety
/// `out` must be valid for 16 doubles and `text` for `length` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_event(
    out: *mut f64,
    bytes: usize,
    text: *mut u8,
    length: usize,
) -> c_int {
    main_boundary(-1, || {
        require(
            !out.is_null() && bytes >= 16 * size_of::<f64>(),
            "short event result",
        )?;
        with_server(|server| {
            let events = &mut server.state.events;
            let Some(front) = events.front() else {
                return Ok(0);
            };
            unsafe { ptr::copy_nonoverlapping(front.values.as_ptr(), out, 16) };
            if length < front.text.len() {
                return Ok(2);
            }
            if !front.text.is_empty() {
                require(!text.is_null(), "missing event text buffer")?;
                unsafe { ptr::copy_nonoverlapping(front.text.as_ptr(), text, front.text.len()) };
            }
            events.pop_front();
            Ok(1)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_command(op: c_int, id: u32, a: f64, b: f64, c: f64, d: f64) -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            if op == command::FLUSH {
                server.flush();
            } else {
                server.state.command(op, id, [a, b, c, d])?;
            }
            Ok(1)
        })
    })
}

/// The surface's pictures, lowest first: 16 numbers each (the picture, 1 when
/// it is opaque, its size in pixels, the part of it shown, where on the
/// surface, and the part that changed since they were last taken). `take`
/// takes them, when there is room for all. Returns how many there are.
///
/// # Safety
/// `out` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_layers(id: u32, take: c_int, out: *mut f64, bytes: usize) -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            let state = &mut server.state;
            let Some(shown) = state.shown.get(&id) else {
                return Ok(0);
            };
            let surface = shown.surface.clone();
            let layers = surfaces::layers(&surface, state);
            let room = bytes / (Layer::VALUES * size_of::<f64>());
            if take != 0 && layers.len() <= room {
                surfaces::taken(&surface);
            }
            for (index, layer) in layers.iter().take(room).enumerate() {
                let values = layer.values();
                unsafe {
                    ptr::copy_nonoverlapping(
                        values.as_ptr(),
                        out.add(index * Layer::VALUES),
                        Layer::VALUES,
                    );
                }
            }
            Ok(layers.len() as c_int)
        })
    })
}

/// A layer's picture as an image of `host`'s Skia context.
#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_image(host: u32, picture: u32, opaque: c_int) -> u32 {
    main_boundary(0, || {
        with_server(|server| {
            let picture = server
                .state
                .pictures
                .get(&picture)
                .and_then(Weak::upgrade)
                .ok_or_else(|| "the client picture is gone".to_string())?;
            super::shared::image_of(host, picture, opaque)
        })
    })
}

/// Whether the processor draws in place of a GPU.
#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_software() -> c_int {
    main_boundary(-1, || {
        with_server(|_| Ok(c_int::from(super::gl::is_software())))
    })
}

/// The number of the display X11 programs find; -2 where they cannot run.
#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_x11() -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            Ok(server
                .state
                .x11
                .as_ref()
                .map_or(-2, |x11| x11.number as c_int))
        })
    })
}

/// The process every X11 program's windows are of; 0 when there is none.
#[unsafe(no_mangle)]
pub extern "C" fn ys_wl_x11_speaker() -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            Ok(server
                .state
                .x11
                .as_ref()
                .map_or(0, |x11| x11.speaker as c_int))
        })
    })
}

/// Drags files of the desktop's own, from where the pointer is: `list` is
/// their URIs, a line each.
///
/// # Safety
/// `list` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_drag(list: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!list.is_null() && bytes > 0, "nothing to drag")?;
        let list = unsafe { std::slice::from_raw_parts(list, bytes) };
        with_server(|server| {
            server.state.drag_files(list);
            Ok(1)
        })
    })
}

/// Writes text no key makes in the text field the keyboard is on; 0 when the
/// program there has not said that it has one.
///
/// # Safety
/// `text` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_write(text: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!text.is_null() && bytes > 0, "nothing to write")?;
        let text = unsafe { std::slice::from_raw_parts(text, bytes) };
        let text = std::str::from_utf8(text).map_err(|error| error.to_string())?;
        with_server(|server| Ok(c_int::from(server.state.write_text(text))))
    })
}

/// The kernel's highest key (`KEY_MAX`).
const HIGHEST_KEY: u32 = 0x2ff;

/// Writes `text`, which the key `evdev` typed on another keyboard, where it
/// types something else here; 0 when the key is to be pressed instead.
///
/// # Safety
/// `text` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_write_key(evdev: u32, text: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!text.is_null() && bytes > 0, "nothing to write")?;
        require(evdev <= HIGHEST_KEY, "no such key")?;
        let text = unsafe { std::slice::from_raw_parts(text, bytes) };
        let text = std::str::from_utf8(text).map_err(|error| error.to_string())?;
        with_server(|server| Ok(c_int::from(server.state.write_key(evdev, text))))
    })
}

/// The window a program named with `handle` (`xdg_foreign`), told to the
/// desktop by another way than Wayland: a portal's `parent_window`. 0: none.
///
/// # Safety
/// `handle` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_exported(handle: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!handle.is_null(), "no handle")?;
        let handle = unsafe { std::slice::from_raw_parts(handle, bytes) };
        with_server(|server| {
            let state = &server.state;
            Ok(std::str::from_utf8(handle)
                .ok()
                .and_then(|handle| state.foreign.named(handle))
                .and_then(|surface| state.id_of(surface))
                .map_or(0, |id| id as c_int))
        })
    })
}

/// Picture `id` of the screen (`Kind::Capture`), as RGBA; null: there is none.
///
/// # Safety
/// `pixels` must be null or valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_captured(id: u32, pixels: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let pixels = (!pixels.is_null() && bytes > 0)
            .then(|| unsafe { std::slice::from_raw_parts(pixels, bytes) });
        with_server(|server| {
            server.state.captured(id, pixels);
            server.flush();
            Ok(1)
        })
    })
}

/// One more form of what `COPY` puts on the clipboard.
///
/// # Safety
/// `mime` and `data` must be valid for their bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_copy_next(
    mime: *const u8,
    mime_bytes: usize,
    data: *const u8,
    bytes: usize,
) -> c_int {
    main_boundary(-1, || {
        require(!mime.is_null() && !data.is_null(), "nothing to copy")?;
        let mime = unsafe { std::slice::from_raw_parts(mime, mime_bytes) };
        let data = unsafe { std::slice::from_raw_parts(data, bytes) };
        let mime = String::from_utf8(mime.to_vec()).map_err(|error| error.to_string())?;
        with_server(|server| {
            server.state.copy_next(mime, data);
            Ok(1)
        })
    })
}

/// The types the clipboard can be pasted as, a line each; how many bytes
/// that is, which may be more than there is room for.
///
/// # Safety
/// `out` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_clipboard(out: *mut u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!out.is_null(), "no room")?;
        with_server(|server| {
            let types = server.state.clipboard_types();
            if types.len() <= bytes {
                unsafe { ptr::copy_nonoverlapping(types.as_ptr(), out, types.len()) };
            }
            Ok(types.len() as c_int)
        })
    })
}

/// A descriptor the clipboard's data of type `mime` is read from, which never
/// waits; the caller closes it. -2: there is no such data.
///
/// # Safety
/// `mime` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_paste(mime: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!mime.is_null(), "no type")?;
        let mime = unsafe { std::slice::from_raw_parts(mime, bytes) };
        let mime = std::str::from_utf8(mime).map_err(|error| error.to_string())?;
        with_server(|server| {
            let from = server.state.paste(mime)?;
            server.flush();
            Ok(from.unwrap_or(-2))
        })
    })
}

/// A token a program started by the desktop may use once to come forward.
///
/// # Safety
/// `out` must be valid for `bytes` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_wl_activation_token(out: *mut u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        with_server(|server| {
            let activation = &mut server.state.xdg_activation_state;
            activation.retain_tokens(|_, data| data.timestamp.elapsed().as_secs() < 60);
            let token = activation.create_external_token(None).0.as_str().to_owned();
            require(!out.is_null() && bytes >= token.len(), "short token")?;
            unsafe { ptr::copy_nonoverlapping(token.as_ptr(), out, token.len()) };
            Ok(token.len() as c_int)
        })
    })
}
