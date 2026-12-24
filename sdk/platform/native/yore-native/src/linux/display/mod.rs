//! The display itself, when the desktop is not a window of another session:
//! the seat (libseat), the GPU and its screens (DRM/KMS, GBM), and the seat's
//! devices (libinput, which `devices.rs` reads), all on one event loop.
//! `host.rs` asks this instead of SDL for the desktop window's GL context,
//! geometry, input and presentation; the ABI and its events stay the same.
//!
//! The desktop draws one picture over every screen, at the sharpest one's
//! scale. Each screen shows its part of it, and the next frame waits until
//! every screen has the last.

mod devices;
mod egl;
pub(super) mod heard;
mod input;
mod layout;
mod leaving;
mod pointer;
mod pointing;
mod scancodes;
mod screen;
mod strangers;
mod trouble;
mod turn;

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{c_int, c_void};
use std::os::fd::{AsRawFd, RawFd};
use std::ptr;
use std::rc::{Rc, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;
use smithay::backend::drm::{DrmDevice, DrmDeviceFd, DrmEvent, DrmNode, NodeType};
use smithay::backend::session::libseat::LibSeatSession;
use smithay::backend::session::{Event as SeatEvent, Session};
use smithay::backend::udev::{UdevBackend, UdevEvent, all_gpus, primary_gpu};
use smithay::input::keyboard::xkb;
use smithay::reexports::calloop::EventLoop;
use smithay::reexports::calloop::channel::Event as Asked;
use smithay::reexports::drm::control::{Device as ControlDevice, Mode as DrmMode, connector, crtc};
use smithay::reexports::gbm::{AsRaw, Device as GbmDevice};
use smithay::reexports::rustix::fs::OFlags;
use smithay::utils::DeviceFd;

use crate::skia::bridge::*;

use self::devices::Devices;
use self::egl::Egl;
use self::input::{Asks, Input};
use self::layout::{
    Choice, Choices, MAX_SCALE, MIN_SCALE, Panel, Place, arrange, default_scale, extent,
    named_scale,
};
use self::pointer::{Cursor, Painter};
pub(super) use self::scancodes::scancode;
use self::screen::{Monitor, News, Screen, goes_on, is_covered, lit_by, refresh};
use self::trouble::Answer;
pub use self::turn::Turn;
use super::gl::Output;
use super::host::{Event, now_ms};
use super::keyboard::Setup;
use super::keys;

pub use self::egl::proc_address;

/// The desktop window's size and place, as the screens make it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geometry {
    /// In logical pixels.
    pub width: c_int,
    pub height: c_int,
    pub scale: f64,
    /// The first screen's rate, in hertz.
    pub hz: f64,
}

impl Geometry {
    /// The picture's size, with room for all of it.
    pub fn pixels(&self) -> (c_int, c_int) {
        let pixels = |size: c_int| (f64::from(size) * self.scale - 1e-6).ceil() as c_int;
        (pixels(self.width), pixels(self.height))
    }
}

/// The GPU, in the order it is let go: the screens, EGL, GBM, then DRM.
struct Gpu {
    screens: Vec<Screen>,
    egl: Box<Egl>,
    gbm: GbmDevice<DrmDeviceFd>,
    drm: DrmDevice,
}

/// What a scan lit the screens from; the same again changes nothing.
#[derive(PartialEq)]
struct Found(Vec<(connector::Handle, Vec<DrmMode>)>, Choices);

struct State {
    session: LibSeatSession,
    devices: Devices,
    gpu: Gpu,
    /// Connected screens the user turned off, or no CRTC is left for.
    dark: Vec<Monitor>,
    choices: Choices,
    /// The modes the hardware refused, by the screen's name, and the last one
    /// it took.
    refused: HashMap<String, Vec<DrmMode>>,
    worked: HashMap<String, DrmMode>,
    found: Option<Found>,
    /// When the connectors were last asked what is on them.
    asked: Option<Instant>,
    /// The screens may be lit as another program left them.
    inherited: bool,
    /// The picture stays on the screens when they are let go.
    stays: bool,
    /// The device is open for a while after that.
    held: bool,
    input: Input,
    events: Vec<Event>,
    cursor: Option<Cursor>,
    cursor_revision: u32,
    /// The hardware has no plane for the pointer.
    no_plane: bool,
    /// The pointer is drawn into the screens' pictures.
    drawn: bool,
    /// What draws it, once it is needed; the reason, if it cannot.
    painter: Option<Result<Painter, String>>,
    painter_failed: bool,
    /// The desktop's picture, and the Skia context it was drawn with.
    picture: Weak<Output>,
    context: *mut c_void,
    /// The seat is this session's.
    active: bool,
    /// The screens are off to save power.
    asleep: bool,
    geometry: Geometry,
    /// Every frame since this has the whole picture (a screen that comes on
    /// has nothing to start from).
    revision: u32,
}

struct Display {
    // The state holds what the loop's sources were made from.
    state: State,
    events: EventLoop<'static, State>,
}

thread_local! {
    static DISPLAY: RefCell<Option<Display>> = const { RefCell::new(None) };
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn event(kind: f64) -> Event {
    let mut event = Event::new();
    event.values[0] = kind;
    event.values[1] = now_ms();
    event
}

impl Display {
    fn open() -> Result<Self, String> {
        let events: EventLoop<'static, State> = EventLoop::try_new().map_err(text)?;
        let handle = events.handle();
        let (mut session, seat) =
            LibSeatSession::new().map_err(|error| format!("no seat: {error}"))?;
        handle
            .insert_source(seat, |event, (), state| match event {
                SeatEvent::PauseSession => state.pause(),
                SeatEvent::ActivateSession => state.resume(),
            })
            .map_err(text)?;
        let name = session.seat();

        let node = primary_gpu(&name)
            .map_err(text)?
            .or_else(|| all_gpus(&name).ok()?.into_iter().next())
            .ok_or("no GPU on this seat")?;
        let flags = OFlags::RDWR | OFlags::CLOEXEC | OFlags::NOCTTY | OFlags::NONBLOCK;
        let opened = session
            .open(&node, flags)
            .map_err(|error| format!("{}: {error}", node.display()))?;
        let device = DrmDeviceFd::new(DeviceFd::from(opened));
        // What is on the screens stays until there is a first frame.
        let (drm, flips) = DrmDevice::new(device.clone(), false)
            .map_err(|error| format!("{}: {error}", node.display()))?;
        let gbm = GbmDevice::new(device).map_err(text)?;
        // Safety: `Gpu` drops EGL before the GBM device.
        let egl = Box::new(unsafe { Egl::new(gbm.as_raw_mut().cast()) }?);
        handle
            .insert_source(flips, |event, _, state| match event {
                DrmEvent::VBlank(crtc) => state.shown(crtc),
                DrmEvent::Error(error) => eprintln!("[display] {error}"),
            })
            .map_err(text)?;

        let (devices, heard, asked) = Devices::open(&mut session, keys::shared())?;
        handle
            .insert_source(heard, |_, (), state| state.hear())
            .map_err(text)?;
        handle
            .insert_source(asked, |ask, (), state| {
                if let Asked::Msg(ask) = ask {
                    ask.answer(&mut state.session);
                }
            })
            .map_err(text)?;

        let gpu_id = drm.device_id();
        handle
            .insert_source(
                UdevBackend::new(&name).map_err(text)?,
                move |event, (), state| {
                    if let UdevEvent::Changed { device_id } = event
                        && device_id == gpu_id
                    {
                        state.changed();
                    }
                },
            )
            .map_err(text)?;

        let mut state = State {
            active: session.is_active(),
            session,
            devices,
            gpu: Gpu {
                screens: Vec::new(),
                egl,
                gbm,
                drm,
            },
            dark: Vec::new(),
            choices: Choices::new(),
            refused: HashMap::new(),
            worked: HashMap::new(),
            found: None,
            asked: None,
            inherited: true,
            stays: false,
            held: false,
            input: Input::new()?,
            events: Vec::new(),
            cursor: None,
            cursor_revision: 0,
            no_plane: false,
            drawn: false,
            painter: None,
            painter_failed: false,
            picture: Weak::new(),
            context: ptr::null_mut(),
            asleep: false,
            geometry: Geometry {
                width: 0,
                height: 0,
                scale: 1.0,
                hz: 60.0,
            },
            revision: 0,
        };
        state.scan(true);
        let at = state.gpu.screens.first().map(|screen| screen.place.clone());
        if let Some(place) = at {
            state.input.x = f64::from(place.x) + f64::from(place.width) / 2.0;
            state.input.y = f64::from(place.y) + f64::from(place.height) / 2.0;
        }
        Ok(Self { state, events })
    }

    fn dispatch(&mut self) -> Result<Vec<Event>, String> {
        self.events
            .dispatch(Some(Duration::ZERO), &mut self.state)
            .map_err(text)?;
        Ok(std::mem::take(&mut self.state.events))
    }

    /// Waits for what was sent to the screens to be on them, for `limit` at
    /// most; what else comes meanwhile is heard later.
    fn settle(&mut self, limit: Duration) -> Result<(), String> {
        let end = Instant::now() + limit;
        let is_sent = |state: &State| {
            state.active
                && state
                    .gpu
                    .screens
                    .iter()
                    .any(|screen| screen.flips.is_sent())
        };
        while is_sent(&self.state) {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            self.events
                .dispatch(Some(left), &mut self.state)
                .map_err(text)?;
        }
        Ok(())
    }

    /// Has the last picture stay until the next program shows one. The console
    /// comes over it once, now, and the picture over that again: nothing that
    /// happens to the console later brings it back (`leaving.rs`).
    fn stay(&mut self) -> Result<(), String> {
        self.state.stays = true;
        let can_show =
            |state: &State| state.active && !state.asleep && state.picture.strong_count() > 0;
        if self.state.held || !can_show(&self.state) {
            return Ok(());
        }
        leaving::hold(self.state.gpu.drm.device_fd())
            .map_err(|error| format!("the display is not held: {error}"))?;
        self.state.held = true;
        self.settle(SETTLE)?;
        if !can_show(&self.state)
            || !leaving::turn_to_text().map_err(|error| format!("the console: {error}"))?
        {
            return Ok(());
        }
        // Not asking the screens what they are: that can take a while.
        self.state.start_over(false);
        // A second time when the hardware could not go on from the console.
        for _ in 0..2 {
            for screen in &mut self.state.gpu.screens {
                screen.flips.owe(News::Picture);
            }
            self.state.show_pointer()?;
            self.settle(SETTLE)?;
            if !self.state.gpu.screens.iter().any(|screen| screen.is_new) {
                break;
            }
        }
        Ok(())
    }
}

/// How long a frame may take to reach a screen that is about to be given away.
const SETTLE: Duration = Duration::from_millis(300);

/// How soon after the connectors were asked an event is only that echoing.
const ECHO: Duration = Duration::from_millis(500);

impl State {
    fn places(&self) -> Vec<Place> {
        self.gpu
            .screens
            .iter()
            .map(|screen| screen.place.clone())
            .collect()
    }

    /// The screen that is touched: the computer's own, or the first.
    fn touched(&self) -> Option<Place> {
        let screens = &self.gpu.screens;
        screens
            .iter()
            .find(|screen| screen.monitor.is_built_in())
            .or_else(|| screens.first())
            .map(|screen| screen.place.clone())
    }

    fn shown(&mut self, crtc: crtc::Handle) {
        for screen in &mut self.gpu.screens {
            if screen.crtc == crtc {
                screen.shown();
            }
        }
    }

    fn hear(&mut self) {
        let places = self.places();
        let touched = self.touched();
        let mut moved = false;
        for heard in self.devices.take() {
            match self
                .input
                .take(&heard, &places, touched.as_ref(), &mut self.events)
            {
                Some(Asks::Terminal(number)) => {
                    if let Err(error) = self.session.change_vt(number) {
                        eprintln!("[display] terminal {number}: {error}");
                    }
                }
                Some(Asks::Pointer) => moved = true,
                None => {}
            }
        }
        if moved {
            self.point();
        }
    }

    /// Another session has the seat: nothing is drawn or heard until it is
    /// back.
    fn pause(&mut self) {
        self.active = false;
        self.hear();
        self.input.release(now_ms(), &mut self.events);
        self.devices.suspend();
        self.gpu.drm.pause();
        self.events.push(event(10.0));
    }

    fn resume(&mut self) {
        if let Err(error) = self.gpu.drm.activate(false) {
            eprintln!("[display] {error}");
        }
        self.active = true;
        self.devices.resume();
        self.asleep = false;
        self.start_over(true);
        self.revision += 1;
        self.events.push(event(11.0));
    }

    /// Something else is on the screens: they are lit anew from that, at their
    /// next frame. `ask` as for `scan`.
    fn start_over(&mut self, ask: bool) {
        self.inherited = true;
        for screen in &mut self.gpu.screens {
            screen.reset();
        }
        self.found = None;
        self.scan(ask);
    }

    /// The kernel says that something about the screens changed: which are
    /// there, or what one can show (a virtual machine's window was resized).
    fn changed(&mut self) {
        // Asking a connector can itself raise the event: that one is not
        // answered by asking again.
        let echo = self.asked.is_some_and(|at| at.elapsed() < ECHO);
        self.scan(!echo);
    }

    /// Reads which screens are connected and lights them as the user chose.
    /// `ask`: has every connector look again, not only one that never did.
    fn scan(&mut self, ask: bool) {
        if !self.active {
            return;
        }
        let first = self.found.is_none();
        let device = self.gpu.drm.device_fd().clone();
        let resources = match device.resource_handles() {
            Ok(resources) => resources,
            Err(error) => {
                eprintln!("[display] {error}");
                return;
            }
        };
        let connected: Vec<(connector::Info, Monitor)> = resources
            .connectors()
            .iter()
            .filter_map(|&handle| {
                let known = device.get_connector(handle, false).ok()?;
                let stale = ask
                    || (known.state() != connector::State::Disconnected
                        && known.modes().is_empty());
                if stale {
                    device.get_connector(handle, true).ok()
                } else {
                    Some(known)
                }
            })
            .filter(|info| info.state() == connector::State::Connected && !info.modes().is_empty())
            .map(|info| {
                let monitor = Monitor::read(&device, &info);
                (info, monitor)
            })
            .collect();

        if ask {
            self.asked = Some(Instant::now());
        }
        let found = Found(
            connected
                .iter()
                .map(|(info, _)| (info.handle(), info.modes().to_vec()))
                .collect(),
            self.choices.clone(),
        );
        if !first && self.found.as_ref() == Some(&found) {
            return;
        }
        self.found = Some(found);
        // Another screen may be on the connector by the time it is back.
        let is_there = |name: &str| connected.iter().any(|(_, monitor)| monitor.name == name);
        self.refused.retain(|name, _| is_there(name));
        self.worked.retain(|name, _| is_there(name));

        self.dark.clear();
        let mut wanted = Vec::new();
        // One screen always stays lit, whatever was chosen for the others.
        let all_off = connected
            .iter()
            .all(|(_, monitor)| self.choice(&monitor.name).enabled == Some(false));
        for (index, (info, monitor)) in connected.into_iter().enumerate() {
            let choice = self.choice(&monitor.name);
            let on = choice.enabled != Some(false) || (all_off && index == 0);
            match self.mode(&monitor, &choice).filter(|_| on) {
                Some(mode) => wanted.push((info, monitor, mode, choice)),
                None => self.dark.push(monitor),
            }
        }

        // A screen keeps the CRTC that lights it now.
        let mut crtcs: Vec<Option<crtc::Handle>> = wanted
            .iter()
            .map(|(info, ..)| {
                self.gpu
                    .screens
                    .iter()
                    .find(|screen| screen.connector == info.handle())
                    .map(|screen| screen.crtc)
            })
            .collect();
        if self.inherited {
            for index in 0..wanted.len() {
                if crtcs[index].is_none() {
                    crtcs[index] = lit_by(&device, &wanted[index].0)
                        .filter(|&crtc| !crtcs.contains(&Some(crtc)));
                }
            }
        }
        for index in 0..wanted.len() {
            if crtcs[index].is_none() {
                crtcs[index] = wanted[index]
                    .0
                    .encoders()
                    .iter()
                    .filter_map(|&encoder| device.get_encoder(encoder).ok())
                    .flat_map(|encoder| resources.filter_crtcs(encoder.possible_crtcs()))
                    .find(|crtc| !crtcs.contains(&Some(*crtc)));
            }
        }
        let mut lit = Vec::new();
        for (each, crtc) in wanted.into_iter().zip(crtcs) {
            match crtc {
                Some(crtc) => lit.push((each, crtc)),
                None => self.dark.push(each.1),
            }
        }

        lit.sort_by_key(|((_, _, _, choice), _)| choice.main != Some(true));

        let named = std::fs::read_to_string("/proc/cmdline")
            .ok()
            .and_then(|line| named_scale(&line));
        let places = arrange(
            &lit.iter()
                .map(|((_, monitor, mode, choice), _)| {
                    let pixels = (u32::from(mode.size().0), u32::from(mode.size().1));
                    let scale = choice.scale.filter(|scale| scale.is_finite()).map_or_else(
                        || named.unwrap_or_else(|| default_scale(pixels, monitor.millimetres)),
                        |scale| scale.clamp(MIN_SCALE, MAX_SCALE),
                    );
                    Panel {
                        pixels,
                        scale,
                        turn: Turn::wanted(choice.rotation, monitor.mounted, !self.painter_failed),
                        at: choice.x.zip(choice.y),
                    }
                })
                .collect::<Vec<_>>(),
        );
        let mut before = std::mem::take(&mut self.gpu.screens);
        // A screen that is gone gives its CRTC back before another takes it.
        before.retain(|screen| {
            lit.iter().any(|((info, _, mode, _), crtc)| {
                screen.connector == info.handle() && screen.crtc == *crtc && screen.mode == *mode
            })
        });
        if self.inherited {
            let now: Vec<_> = resources
                .connectors()
                .iter()
                .filter_map(|&handle| {
                    let info = device.get_connector(handle, false).ok()?;
                    Some((handle, lit_by(&device, &info)?))
                })
                .collect();
            let wanted: Vec<_> = lit
                .iter()
                .map(|((info, ..), crtc)| (info.handle(), *crtc))
                .collect();
            if !goes_on(&now, &wanted) {
                self.gpu.screens.append(&mut before);
                self.start_dark();
                before = std::mem::take(&mut self.gpu.screens);
            }
        }
        let mut again = false;
        for (((info, monitor, mode, choice), crtc), place) in lit.into_iter().zip(places) {
            let name = monitor.name.clone();
            let kept = before
                .iter()
                .position(|screen| screen.connector == info.handle())
                .map(|index| before.swap_remove(index));
            let screen = match kept {
                Some(mut screen) => {
                    screen.monitor = monitor;
                    screen.put(place);
                    Ok(screen)
                }
                None => {
                    let Gpu { egl, gbm, drm, .. } = &mut self.gpu;
                    let connector = info.handle();
                    Screen::light(drm, gbm, egl, monitor, connector, crtc, mode, place)
                }
            };
            match screen {
                Ok(screen) => {
                    screen.use_vrr(choice.vrr == Some(true));
                    self.gpu.screens.push(screen);
                }
                Err(error) => {
                    eprintln!("[display] {error}");
                    let refused = self.refused.entry(name).or_default();
                    if !refused.contains(&mode) {
                        refused.push(mode);
                        again = true;
                    }
                }
            }
        }
        if again {
            // With another mode for what could not be lit.
            self.found = None;
            self.scan(false);
            return;
        }
        // Which plane a screen draws with is known once it is lit.
        if self.inherited && is_covered(&device, &self.gpu.screens) {
            self.start_dark();
        }
        self.measure();
    }

    /// Turns off what another program left: the next frames light the screens.
    fn start_dark(&mut self) {
        self.inherited = false;
        if let Err(error) = self.gpu.drm.reset_state() {
            eprintln!("[display] {error}");
        }
        self.gpu.screens.iter_mut().for_each(Screen::wake);
    }

    fn mode(&self, monitor: &Monitor, choice: &Choice) -> Option<DrmMode> {
        let refused = self
            .refused
            .get(&monitor.name)
            .map_or(&[][..], Vec::as_slice);
        monitor.mode(choice, self.worked.get(&monitor.name), refused)
    }

    fn choice(&self, name: &str) -> Choice {
        self.choices.get(name).cloned().unwrap_or_default()
    }

    /// The screens changed: so has the desktop, unless there are none, when it
    /// keeps the size it had.
    fn measure(&mut self) {
        // What refused the pointer's picture may have gone with a screen.
        self.no_plane = std::env::var_os("YORE_SOFTWARE_CURSOR").is_some_and(|on| on == "1");
        let places = self.places();
        if let Some(first) = self.gpu.screens.first() {
            let (width, height, scale) = extent(&places);
            self.geometry = Geometry {
                width,
                height,
                scale,
                hz: f64::from(refresh(&first.mode)) / 1000.0,
            };
            (self.input.x, self.input.y) = layout::clamp(&places, self.input.x, self.input.y);
        }
        self.revision += 1;
        self.events.push(event(12.0));
        self.point();
    }

    /// Shows the pointer as it is now: on the hardware's plane, or else drawn
    /// into the screens' pictures (`show_due`).
    fn point(&mut self) {
        if !self.active {
            return;
        }
        let limits = self.gpu.drm.cursor_size();
        let limits = (limits.w, limits.h);
        let at = (self.input.x, self.input.y);
        let cursor = self.cursor.as_ref().filter(|_| !self.input.relative);
        let Gpu { screens, gbm, .. } = &mut self.gpu;
        let fits = |cursor: &Cursor| {
            screens
                .iter()
                .all(|screen| cursor.fits(&screen.place, limits))
        };
        self.drawn = self.no_plane || !cursor.is_none_or(fits);
        if !self.drawn {
            for screen in screens.iter_mut() {
                if let Err(error) = screen.point(gbm, limits, cursor, at) {
                    let name = &screen.monitor.name;
                    eprintln!("[display] {name}: {error}; the pointer is drawn");
                    self.no_plane = true;
                    self.drawn = true;
                    break;
                }
            }
        }
        for screen in screens.iter_mut() {
            if self.drawn {
                let _ = screen.point(gbm, limits, None, at);
            }
            screen.draw_pointer(cursor.filter(|_| self.drawn), at);
        }
    }

    /// Sends every screen that is free what it is owed; false when one refused
    /// it, and has to be sent a new picture.
    fn show_due(&mut self, picture: &Output) -> Result<bool, String> {
        if !self.gpu.screens.iter().any(|screen| screen.flips.is_due()) {
            return Ok(true);
        }
        self.gpu.egl.make_current(None)?;
        let first = self.gpu.screens.iter().any(|screen| screen.is_new);
        let cursor = self
            .cursor
            .as_ref()
            .filter(|_| self.drawn && !self.input.relative);
        let screens = &self.gpu.screens;
        if cursor.is_some() || screens.iter().any(|screen| screen.is_turned()) {
            let painter = self.painter.get_or_insert_with(Painter::new);
            if let Some(cursor) = cursor
                && let Ok(ready) = painter
                && let Err(error) = ready.load(cursor)
            {
                *painter = Err(error);
            }
        }
        let painter = match &self.painter {
            Some(Err(error)) if !self.painter_failed => {
                eprintln!("[display] neither a pointer nor a turned picture is drawn: {error}");
                self.painter_failed = true;
                if screens.iter().any(|screen| screen.is_turned()) {
                    // Laid out anew they show it upright, and say so.
                    self.gpu.egl.make_current(None)?;
                    self.found = None;
                    self.scan(false);
                    return Ok(false);
                }
                None
            }
            Some(made) => made.as_ref().ok(),
            None => None,
        };
        let pointer = cursor.map(|cursor| (cursor, (self.input.x, self.input.y)));
        let mut failed = Vec::new();
        for screen in &mut self.gpu.screens {
            if !screen.flips.is_due() {
                continue;
            }
            match screen.show(
                &self.gpu.egl,
                picture,
                self.geometry.scale,
                painter,
                pointer,
            ) {
                Ok(()) => {
                    if screen.trouble.over() {
                        self.worked.insert(screen.monitor.name.clone(), screen.mode);
                    }
                }
                Err(error) => failed.push((screen.crtc, error)),
            }
        }
        self.gpu.egl.make_current(None)?;
        if self.inherited
            && let Some((_, error)) = failed.first()
        {
            // What was left on them may be what the hardware cannot go on from.
            eprintln!("[display] {error}; the screens start dark");
            self.start_dark();
            return Ok(false);
        }
        self.inherited &= self.gpu.screens.iter().any(|screen| screen.is_new);
        if first {
            self.point();
        }
        let taken = failed.is_empty();
        self.answer(failed)?;
        Ok(taken)
    }

    /// Sees to the screens that refused a frame (`trouble.rs`); an error only
    /// when there is nothing left to try.
    fn answer(&mut self, failed: Vec<(crtc::Handle, String)>) -> Result<(), String> {
        let now = Instant::now();
        let mut scan = false;
        for (crtc, error) in failed {
            let screens = &self.gpu.screens;
            let Some(index) = screens.iter().position(|screen| screen.crtc == crtc) else {
                continue;
            };
            let (monitor, mode) = (screens[index].monitor.clone(), screens[index].mode);
            let mut refused = self.refused.get(&monitor.name).cloned().unwrap_or_default();
            refused.push(mode);
            let choice = self.choice(&monitor.name);
            let other = monitor.mode(&choice, self.worked.get(&monitor.name), &refused);
            let screen = &mut self.gpu.screens[index];
            let answer = screen
                .trouble
                .refused(now, screen.mode_refused, other != Some(mode));
            match answer {
                Answer::OtherMode => {
                    let (width, height) = mode.size();
                    eprintln!("[display] {error}: {width}x{height} makes way for another mode");
                    self.refused.insert(monitor.name, refused);
                    scan = true;
                }
                Answer::Again { news: true } => {
                    eprintln!("[display] {error}; the frame is drawn again");
                }
                Answer::GiveUp => {
                    if self
                        .gpu
                        .screens
                        .iter()
                        .all(|screen| !screen.trouble.is_over())
                    {
                        return Err(error);
                    }
                    eprintln!("[display] {error}; the other screens go on without it");
                    self.gpu.screens.remove(index);
                    self.dark.push(monitor);
                    self.measure();
                }
                Answer::Again { news: false } => {}
            }
        }
        if scan {
            self.found = None;
            self.scan(false);
        }
        Ok(())
    }

    fn present(&mut self, picture: &Rc<Output>, context: *mut c_void) -> Result<bool, String> {
        self.picture = Rc::downgrade(picture);
        self.context = context;
        if !self.active || self.asleep || self.stays {
            return Ok(false);
        }
        let mut taken = false;
        for screen in &mut self.gpu.screens {
            if !screen.flips.has_picture() {
                screen.flips.owe(News::Picture);
                taken = true;
            }
        }
        Ok(self.show_due(picture)? && taken)
    }

    /// Shows the last picture again where it is owed: the pointer moved over
    /// it, or it was drawn while a pointer was on its way.
    fn show_pointer(&mut self) -> Result<(), String> {
        if !self.active || self.asleep {
            return Ok(());
        }
        let Some(picture) = self.picture.upgrade() else {
            return Ok(());
        };
        let shown = self.show_due(&picture);
        // Safety: the picture was drawn with the context, which outlives it.
        unsafe { yore_skia_gl_reset_state(self.context) };
        if !shown? {
            // Nobody waits for this one: the desktop is to draw.
            self.events.push(event(40.0));
        }
        Ok(())
    }
}

fn with<T>(run: impl FnOnce(&mut Display) -> T) -> Option<T> {
    DISPLAY.with_borrow_mut(|display| display.as_mut().map(run))
}

fn required<T>(run: impl FnOnce(&mut Display) -> Result<T, String>) -> Result<T, String> {
    with(run).unwrap_or_else(|| Err("the display is not this program's".to_string()))
}

/// Whether the desktop owns the display.
pub fn is_open() -> bool {
    DISPLAY.with_borrow(Option::is_some)
}

/// Sets what the seat's keyboards type, if they are this program's.
pub fn set_keyboard(setup: &Setup, keymap: &xkb::Keymap) -> bool {
    with(|display| {
        let state = &mut display.state;
        state.input.set_keymap(keymap.clone(), setup.active);
        state.devices.pace(setup.delay, setup.rate);
    })
    .is_some()
}

/// Takes a layout, if one is asked for, and returns the one in use.
pub fn keyboard_layout(index: Option<u32>) -> Option<u32> {
    with(|display| display.state.input.layout(index))
}

/// Has the keys with these symbols be a screen reader's.
pub fn give_reader(symbols: Vec<u32>) -> bool {
    with(|display| display.state.input.give_reader(symbols)).is_some()
}

/// The card the desktop draws with, as programs open it.
pub fn device() -> Option<libc::dev_t> {
    with(|display| {
        let node = DrmNode::from_file(&display.state.gpu.gbm).ok()?;
        let render = node.node_with_type(NodeType::Render);
        Some(render.and_then(Result::ok).unwrap_or(node).dev_id())
    })
    .flatten()
}

/// The GL context current, with no screen to draw on.
pub fn make_current() -> Result<(), String> {
    required(|display| display.state.gpu.egl.make_current(None))
}

/// The screens' size as one desktop, and the number of its last change.
pub fn geometry() -> Option<(Geometry, u32)> {
    with(|display| (display.state.geometry, display.state.revision))
}

/// The one descriptor of the seat, its devices and its screens.
pub fn descriptor() -> Option<RawFd> {
    with(|display| display.events.as_raw_fd())
}

/// What the seat's devices did since the last time.
pub(super) fn dispatch() -> Result<Vec<Event>, String> {
    required(Display::dispatch)
}

/// Whether the seat is this session's and it has screens that are on.
pub fn is_shown() -> bool {
    with(|display| {
        let state = &display.state;
        state.active && !state.asleep && !state.gpu.screens.is_empty()
    })
    .unwrap_or(false)
}

/// Whether the display is this session's own and shows nothing now: its
/// screens are off, or another session has them. A nested one never says so.
pub fn is_dark() -> bool {
    with(|display| display.state.asleep || !display.state.active).unwrap_or(false)
}

/// Whether a screen has yet to show the last frame.
pub fn in_flight() -> bool {
    with(|display| {
        let screens = &display.state.gpu.screens;
        screens.iter().any(|screen| screen.flips.has_picture())
    })
    .unwrap_or(false)
}

/// Shows the desktop's picture, drawn with the Skia context `context`; false
/// when there is no screen to show it.
pub fn present(picture: &Rc<Output>, context: *mut c_void) -> Result<bool, String> {
    required(|display| display.state.present(picture, context))
}

/// The pointer's picture: straight RGBA pixels, or none to hide it.
pub fn set_cursor(picture: Option<(&[u8], c_int, c_int, (c_int, c_int))>) {
    with(|display| {
        let state = &mut display.state;
        state.cursor_revision += 1;
        state.cursor = picture.map(|(rgba, width, height, hotspot)| Cursor {
            pixels: rgba
                .chunks_exact(4)
                .flat_map(|pixel| {
                    let alpha = u32::from(pixel[3]);
                    let part = |value: u8| ((u32::from(value) * alpha + 127) / 255) as u8;
                    [part(pixel[2]), part(pixel[1]), part(pixel[0]), pixel[3]]
                })
                .collect(),
            width: width as u32,
            height: height as u32,
            hotspot,
            revision: state.cursor_revision,
        });
        state.point();
    });
}

/// Holds the pointer still, with its movement still heard, or lets it go.
pub fn set_relative(on: bool) {
    with(|display| {
        display.state.input.relative = on;
        display.state.point();
    });
}

/// Keeps the pointer in a rectangle of the desktop, in logical pixels, or
/// (no width) lets it go anywhere.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_confine(x: f64, y: f64, width: f64, height: f64) -> c_int {
    main_boundary(-1, || {
        required(|display| {
            // The last pixel is inside, the edge itself is not.
            display.state.input.confined =
                (width > 0.0).then(|| [x, y, x + width - 1.0, y + height - 1.0]);
            Ok(1)
        })
    })
}

/// Puts the pointer at a point of the desktop, in logical pixels: somebody at
/// another computer moved it. A mouse here goes on from there.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_place_pointer(x: f64, y: f64) -> c_int {
    main_boundary(-1, || {
        required(|display| {
            let state = &mut display.state;
            let places = state.places();
            // The next move of a mouse goes on from here: from nowhere, for good.
            if !places.is_empty() && x.is_finite() && y.is_finite() {
                state.input.go(&places, (x, y));
                state.point();
            }
            Ok(1)
        })
    })
}

/// Gives the seat, the GPU and the devices back.
pub fn close() {
    let display = DISPLAY.with_borrow_mut(Option::take);
    if let Some(mut display) = display
        && display.state.stays
        && display.state.active
    {
        let held = display.state.held;
        let Gpu { screens, drm, .. } = &mut display.state.gpu;
        screens.iter_mut().for_each(|screen| screen.stay(held));
        // One that is paused turns nothing off as it goes.
        drm.pause();
    }
}

#[derive(Serialize)]
struct ModeJson {
    width: u16,
    height: u16,
    refresh: u32,
    preferred: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScreenJson<'a> {
    name: &'a str,
    make: &'a str,
    model: &'a str,
    /// Its size in millimetres.
    size: Option<(u32, u32)>,
    enabled: bool,
    modes: Vec<ModeJson>,
    mode: Option<(u16, u16, u32)>,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: f64,
    /// Clockwise, in degrees.
    rotation: u32,
    /// Whether it can be: false once it was tried in vain.
    turns: bool,
    vrr: bool,
}

fn screen_json<'a>(monitor: &'a Monitor, lit: Option<&'a Screen>, turns: bool) -> ScreenJson<'a> {
    use smithay::reexports::drm::control::ModeTypeFlags;
    let place = lit.map(|screen| &screen.place);
    ScreenJson {
        name: &monitor.name,
        make: &monitor.make,
        model: &monitor.model,
        size: monitor.millimetres,
        enabled: lit.is_some(),
        modes: monitor
            .modes
            .iter()
            .map(|mode| ModeJson {
                width: mode.size().0,
                height: mode.size().1,
                refresh: refresh(mode),
                preferred: mode.mode_type().contains(ModeTypeFlags::PREFERRED),
            })
            .collect(),
        mode: lit.map(|screen| {
            let (width, height) = screen.mode.size();
            (width, height, refresh(&screen.mode))
        }),
        x: place.map_or(0, |place| place.x),
        y: place.map_or(0, |place| place.y),
        width: place.map_or(0, |place| place.width),
        height: place.map_or(0, |place| place.height),
        scale: place.map_or(1.0, |place| place.scale),
        rotation: place.map_or(monitor.mounted, |place| place.turn).degrees(),
        turns,
        vrr: lit.is_some_and(Screen::vrr),
    }
}

/// Takes the display: the seat, its GPU and its devices. Called before
/// `ys_app_create`, whose window then covers the screens. Fails, saying why,
/// where there is no seat to take.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_open() -> c_int {
    main_boundary(-1, || {
        require(!is_open(), "the display is open")?;
        let display = Display::open()?;
        DISPLAY.with_borrow_mut(|slot| *slot = Some(display));
        Ok(1)
    })
}

/// Gives the display back, after `ys_app_close`.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_close() -> c_int {
    main_boundary(-1, || {
        close();
        Ok(1)
    })
}

/// The screens as JSON (`display.ts` `Screen[]`): its length, written when it
/// fits.
///
/// # Safety
/// `out` must be valid for `bytes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_display_screens(out: *mut u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        let json = required(|display| {
            let state = &display.state;
            let lit = state.gpu.screens.iter();
            let turns = !state.painter_failed;
            let screens: Vec<_> = lit
                .map(|screen| screen_json(&screen.monitor, Some(screen), turns))
                .chain(
                    state
                        .dark
                        .iter()
                        .map(|monitor| screen_json(monitor, None, turns)),
                )
                .collect();
            serde_json::to_vec(&screens).map_err(text)
        })?;
        if json.len() <= bytes {
            require(!out.is_null(), "missing screens buffer")?;
            unsafe { std::ptr::copy_nonoverlapping(json.as_ptr(), out, json.len()) };
        }
        Ok(json.len() as c_int)
    })
}

/// Lays the screens out as `json` says: a `Choice` by each connector's name.
///
/// # Safety
/// `json` must be valid for `bytes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_display_configure(json: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!json.is_null(), "missing screen choices")?;
        let choices: Choices =
            serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, bytes) })
                .map_err(text)?;
        required(|display| {
            let state = &mut display.state;
            // What was refused may be tried again once something else is chosen.
            state
                .refused
                .retain(|name, _| state.choices.get(name) == choices.get(name));
            state.choices = choices;
            state.scan(false);
            Ok(1)
        })
    })
}

/// Shows the pointer where it is, on screens that have no plane for it. For the
/// end of a turn: a frame drawn in the turn has the pointer in it already.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_pointer() -> c_int {
    main_boundary(-1, || {
        required(|display| display.state.show_pointer())?;
        Ok(1)
    })
}

/// Whether the seat's devices are heard: 0 when they could not be opened again
/// after another session had them, which this tries once more. Their thread
/// does it: how that went is said the next time.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_hears() -> c_int {
    main_boundary(-1, || {
        required(|display| {
            let state = &display.state;
            let deaf = state.active && state.devices.is_deaf();
            if deaf {
                state.devices.resume();
            }
            Ok(c_int::from(!deaf))
        })
    })
}

/// Sets how mice and touchpads behave, from `pointing::Setup` as JSON.
///
/// # Safety
/// `json` must be valid for `bytes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_display_devices(json: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!json.is_null(), "missing device settings")?;
        let setup = serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, bytes) })
            .map_err(text)?;
        required(|display| {
            display.state.devices.behave(setup);
            Ok(1)
        })
    })
}

/// Says which devices of Bluetooth are heard, from `strangers::LetIn` as JSON.
/// Of the others the window hears that they came or left, and their digits
/// (event 41).
///
/// # Safety
/// `json` must be valid for `bytes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_display_let_in(json: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!json.is_null(), "missing list of devices")?;
        let list = serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, bytes) })
            .map_err(text)?;
        required(|display| {
            display.state.devices.let_in(list);
            Ok(1)
        })
    })
}

/// Shows the last picture until another program, which is about to take the
/// display, shows one. Where this fails the console may come in between.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_stay() -> c_int {
    main_boundary(-1, || {
        required(|display| {
            display.stay()?;
            Ok(1)
        })
    })
}

/// Turns the screens off to save power, or on again.
#[unsafe(no_mangle)]
pub extern "C" fn ys_display_sleep(asleep: c_int) -> c_int {
    main_boundary(-1, || {
        required(|display| {
            let state = &mut display.state;
            let asleep = asleep != 0;
            if state.asleep != asleep && state.active {
                state.asleep = asleep;
                if asleep {
                    state.gpu.screens.iter_mut().for_each(Screen::darken);
                } else {
                    state.gpu.screens.iter_mut().for_each(Screen::wake);
                    state.revision += 1;
                    state.events.push(event(12.0));
                }
            }
            Ok(1)
        })
    })
}
