//! The seat's keyboards, pointers and touch screens (libinput), read on a
//! thread of their own the moment the kernel has something: it keeps no more
//! than some twenty keys for a reader, and a turn of the desktop's loop, which
//! also draws, can last longer than those take to type. What was read waits
//! for the loop in `heard.rs`; that a key is up does not wait (`keys.rs`).
//!
//! The devices are opened and closed by the seat (libseat), which belongs to
//! the loop's thread: this one asks it to.

use std::collections::VecDeque;
use std::os::fd::OwnedFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use smithay::backend::session::libseat::LibSeatSession;
use smithay::backend::session::{AsErrno, Session};
use smithay::reexports::calloop::channel::{self, Channel, Event as Order, Sender};
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::ping::{Ping, PingSource, make_ping};
use smithay::reexports::calloop::{EventLoop, Interest, Mode as Trigger, PostAction};
use smithay::reexports::input::event::DeviceEvent;
use smithay::reexports::input::event::EventTrait;
use smithay::reexports::input::event::gesture::{
    GestureEvent, GesturePinchEvent, GesturePinchEventTrait,
};
use smithay::reexports::input::event::keyboard::{KeyState, KeyboardEvent, KeyboardEventTrait};
use smithay::reexports::input::event::pointer::{
    Axis, ButtonState, PointerEvent, PointerEventTrait, PointerScrollEvent,
};
use smithay::reexports::input::event::touch::{
    TouchEvent, TouchEventPosition, TouchEventSlot, TouchEventTrait,
};
use smithay::reexports::input::{Event as Device, Libinput, LibinputInterface};
use smithay::reexports::rustix::fs::OFlags;

use crate::linux::host::now_ms;
use crate::linux::keys::Keys;
use crate::linux::late;

use super::heard::{Finger, Heard, Repeating, Waiting, What};
use super::text;

/// libinput's distance for one line of a touchpad's scroll.
const LINE: f64 = 10.0;

/// What the thread asks of the seat.
pub enum Ask {
    Open(PathBuf, i32, mpsc::Sender<Result<OwnedFd, i32>>),
    Close(OwnedFd),
    /// The seat's devices are open, or why they are not.
    Ready(Result<(), String>),
}

impl Ask {
    /// Answers it; what became of the start.
    pub fn answer(self, session: &mut LibSeatSession) -> Option<Result<(), String>> {
        match self {
            Self::Open(path, flags, answer) => {
                let flags = OFlags::from_bits_truncate(flags.cast_unsigned());
                let opened = session
                    .open(&path, flags)
                    .map_err(|error| error.as_errno().unwrap_or(libc::EPERM));
                let _ = answer.send(opened);
            }
            Self::Close(device) => {
                let _ = session.close(device);
            }
            Self::Ready(ready) => return Some(ready),
        }
        None
    }
}

/// Whether the seat is this session's.
#[derive(Clone, Copy)]
enum Seat {
    Lost,
    Back,
}

/// Opens devices through the loop's thread.
struct Asking {
    asks: Sender<Ask>,
    over: Arc<AtomicBool>,
}

impl LibinputInterface for Asking {
    fn open_restricted(&mut self, path: &Path, flags: i32) -> Result<OwnedFd, i32> {
        let (answer, answered) = mpsc::channel();
        self.asks
            .send(Ask::Open(path.to_owned(), flags, answer))
            .map_err(|_| libc::ENODEV)?;
        loop {
            match answered.recv_timeout(Duration::from_millis(100)) {
                Ok(opened) => return opened,
                Err(RecvTimeoutError::Timeout) if !self.over.load(Ordering::Relaxed) => {}
                Err(_) => return Err(libc::ENODEV),
            }
        }
    }

    fn close_restricted(&mut self, device: OwnedFd) {
        // With nobody to tell it is only closed.
        let _ = self.asks.send(Ask::Close(device));
    }
}

/// The loop's side of the thread.
pub struct Devices {
    waiting: Arc<Mutex<Waiting>>,
    keys: Arc<Keys>,
    seat: Option<Sender<Seat>>,
    over: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Devices {
    /// Reads the devices of `session`'s seat. The source wakes the loop when
    /// something waits; the channel is answered with `Ask::answer`.
    pub fn open(
        session: &mut LibSeatSession,
        keys: Arc<Keys>,
    ) -> Result<(Self, PingSource, Channel<Ask>), String> {
        let (asks, asked) = channel::channel();
        let (seat, orders) = channel::channel();
        let (wake, woken) = make_ping().map_err(text)?;
        let waiting = Arc::new(Mutex::new(Waiting::default()));
        let over = Arc::new(AtomicBool::new(false));
        let mut devices = Self {
            waiting: waiting.clone(),
            keys: keys.clone(),
            seat: Some(seat),
            over: over.clone(),
            thread: None,
        };
        keys.read_apart(true);
        let name = session.seat();
        let thread = std::thread::Builder::new()
            .name("yore-input".into())
            .spawn(move || {
                let asking = Asking {
                    asks: asks.clone(),
                    over,
                };
                let reader = Reader {
                    devices: Libinput::new_with_udev(asking),
                    keys,
                    waiting,
                    wake,
                    repeating: Repeating::default(),
                    over: false,
                };
                if let Err(error) = reader.run(&name, orders, &asks) {
                    let _ = asks.send(Ask::Ready(Err(error)));
                }
            })
            .map_err(text)?;
        devices.thread = Some(thread);
        loop {
            let ask = asked
                .recv()
                .map_err(|_| "the seat's devices could not be read")?;
            if let Some(ready) = ask.answer(session) {
                ready?;
                return Ok((devices, woken, asked));
            }
        }
    }

    pub fn take(&self) -> VecDeque<Heard> {
        self.waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// Another session has the seat. What is held is let go.
    pub fn suspend(&self) {
        self.order(Seat::Lost);
    }

    pub fn resume(&self) {
        self.order(Seat::Back);
    }

    fn order(&self, seat: Seat) {
        if let Some(orders) = &self.seat {
            let _ = orders.send(seat);
        }
    }
}

impl Drop for Devices {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Relaxed);
        self.seat = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        self.keys.read_apart(false);
    }
}

/// The thread's side.
struct Reader {
    devices: Libinput,
    keys: Arc<Keys>,
    waiting: Arc<Mutex<Waiting>>,
    wake: Ping,
    repeating: Repeating,
    over: bool,
}

impl Reader {
    fn run(mut self, seat: &str, orders: Channel<Seat>, asks: &Sender<Ask>) -> Result<(), String> {
        let mut events: EventLoop<'static, Self> = EventLoop::try_new().map_err(text)?;
        let handle = events.handle();
        self.devices
            .udev_assign_seat(seat)
            .map_err(|()| "the seat's devices could not be opened")?;
        handle
            .insert_source(
                Generic::new(self.devices.clone(), Interest::READ, Trigger::Level),
                |_, _, reader| {
                    reader.hear();
                    Ok(PostAction::Continue)
                },
            )
            .map_err(text)?;
        handle
            .insert_source(orders, |order, (), reader| match order {
                Order::Msg(seat) => reader.follow(seat),
                Order::Closed => reader.over = true,
            })
            .map_err(text)?;
        let _ = asks.send(Ask::Ready(Ok(())));
        while !self.over {
            let wait = self.repeating.wait(now_ms());
            events.dispatch(wait, &mut self).map_err(text)?;
            // The key may have been let go by the time this thread went on.
            self.hear();
            if let Some(key) = self.repeating.due(now_ms()) {
                self.add(now_ms(), What::Repeat { key });
            }
        }
        Ok(())
    }

    fn follow(&mut self, seat: Seat) {
        match seat {
            Seat::Lost => {
                self.hear();
                self.devices.suspend();
                self.hear();
                self.repeating.stop();
            }
            Seat::Back => {
                if self.devices.resume().is_err() {
                    eprintln!("[display] the seat's devices could not be opened again");
                }
            }
        }
    }

    fn hear(&mut self) {
        if let Err(error) = self.devices.dispatch() {
            eprintln!("[display] input: {error}");
            return;
        }
        while let Some(device) = self.devices.next() {
            if let Some((micros, what)) = read(device) {
                let time = micros as f64 / 1000.0;
                if let What::Key { key, down } = what {
                    let typed = time as u64 as u32;
                    late::say("read", key, typed, now_ms() as u64 as u32);
                    // Before the loop can hear of it: it takes a key that is
                    // not down here for one that was let go since.
                    self.keys.moved(key, down, typed);
                    if self.keys.repeats(key) {
                        self.repeating.moved(key, down, time);
                    }
                }
                self.add(time, what);
            }
        }
    }

    fn add(&self, time: f64, what: What) {
        self.waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .add(Heard { time, what });
        self.wake.ping();
    }
}

/// What a device did, and when, in microseconds.
fn read(device: Device) -> Option<(u64, What)> {
    let lines = |scroll: &dyn PointerScrollEvent, axis| {
        if scroll.has_axis(axis) {
            scroll.scroll_value(axis) / LINE
        } else {
            0.0
        }
    };
    let rolled = |scroll: &dyn PointerScrollEvent| What::Wheel {
        x: lines(scroll, Axis::Horizontal),
        y: -lines(scroll, Axis::Vertical),
    };
    Some(match device {
        Device::Device(DeviceEvent::Added(added)) => {
            let mut device = added.device();
            if device.config_tap_finger_count() > 0 {
                let _ = device.config_tap_set_enabled(true);
                let _ = device.config_tap_set_drag_enabled(true);
            }
            return None;
        }
        Device::Keyboard(KeyboardEvent::Key(stroke)) => {
            let down = stroke.key_state() == KeyState::Pressed;
            // Two keyboards may hold one key: down with the first of them, and
            // up with the last.
            if stroke.seat_key_count() != u32::from(down) {
                return None;
            }
            let key = stroke.key();
            (stroke.time_usec(), What::Key { key, down })
        }
        Device::Pointer(PointerEvent::Motion(motion)) => {
            let (x, y) = (motion.dx(), motion.dy());
            (motion.time_usec(), What::Went { x, y })
        }
        Device::Pointer(PointerEvent::MotionAbsolute(motion)) => {
            let x = motion.absolute_x_transformed(1);
            let y = motion.absolute_y_transformed(1);
            (motion.time_usec(), What::At { x, y })
        }
        Device::Pointer(PointerEvent::Button(button)) => {
            let down = button.button_state() == ButtonState::Pressed;
            let code = button.button();
            (button.time_usec(), What::Button { code, down })
        }
        Device::Pointer(PointerEvent::ScrollWheel(wheel)) => {
            let clicks = |axis| {
                if wheel.has_axis(axis) {
                    wheel.scroll_value_v120(axis) / 120.0
                } else {
                    0.0
                }
            };
            let x = clicks(Axis::Horizontal);
            let y = -clicks(Axis::Vertical);
            (wheel.time_usec(), What::Wheel { x, y })
        }
        Device::Pointer(PointerEvent::ScrollFinger(scroll)) => {
            let rolled = rolled(&scroll);
            // The fingers left the touchpad.
            if rolled == (What::Wheel { x: 0.0, y: 0.0 }) {
                return None;
            }
            (scroll.time_usec(), rolled)
        }
        Device::Pointer(PointerEvent::ScrollContinuous(scroll)) => {
            (scroll.time_usec(), rolled(&scroll))
        }
        Device::Gesture(GestureEvent::Pinch(GesturePinchEvent::Begin(pinch))) => {
            use smithay::reexports::input::event::gesture::GestureEventTrait;
            (pinch.time_usec(), What::PinchBegan)
        }
        Device::Gesture(GestureEvent::Pinch(GesturePinchEvent::Update(pinch))) => {
            use smithay::reexports::input::event::gesture::GestureEventTrait;
            let scale = pinch.scale();
            (pinch.time_usec(), What::Pinch { scale })
        }
        Device::Touch(touch) => {
            let time = touch.time_usec();
            let (slot, finger) = match touch {
                TouchEvent::Down(down) => (
                    down.seat_slot(),
                    Finger::Down(down.x_transformed(1), down.y_transformed(1)),
                ),
                TouchEvent::Motion(motion) => (
                    motion.seat_slot(),
                    Finger::Moved(motion.x_transformed(1), motion.y_transformed(1)),
                ),
                TouchEvent::Up(up) => (up.seat_slot(), Finger::Up),
                TouchEvent::Cancel(cancel) => (cancel.seat_slot(), Finger::Cancelled),
                _ => return None,
            };
            (time, What::Touch { slot, finger })
        }
        _ => return None,
    })
}
