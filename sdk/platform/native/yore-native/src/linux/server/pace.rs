//! The frames of surfaces that no frame of the desktop shows: a cursor's
//! picture, and one that is shown nowhere. Their programs draw on when they
//! are answered, so an answer at once has both run as fast as they can.

use std::collections::HashSet;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::ptr;
use std::sync::Arc;

use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::{Interest, LoopHandle, Mode as Trigger, PostAction, Readiness};
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;

use super::State;
use crate::linux::display;

/// About a frame of a display.
const FRAME_NS: libc::c_long = 16_600_000;
/// How often it is looked whether the screens are on again.
const DARK_NS: libc::c_long = 250_000_000;

pub struct Pace {
    /// The loop's own timers do not make the server's descriptor readable;
    /// this one does.
    timer: Arc<OwnedFd>,
    waiting: HashSet<WlSurface>,
}

impl Pace {
    pub fn start(handle: &LoopHandle<'static, State>) -> Result<Self, String> {
        let flags = libc::TFD_NONBLOCK | libc::TFD_CLOEXEC;
        let fd = unsafe { libc::timerfd_create(libc::CLOCK_MONOTONIC, flags) };
        if fd < 0 {
            return Err(io::Error::last_os_error().to_string());
        }
        let timer = Arc::new(unsafe { OwnedFd::from_raw_fd(fd) });
        let source = Generic::new(timer.clone(), Interest::READ, Trigger::Level);
        handle
            .insert_source(source, |_: Readiness, timer, state: &mut State| {
                let mut times = 0_u64;
                let _ = unsafe {
                    libc::read(timer.as_raw_fd(), (&raw mut times).cast(), size_of::<u64>())
                };
                // Nobody sees them: they draw no more until somebody does.
                if display::is_dark() {
                    state.pace.waiting.retain(Resource::is_alive);
                    if !state.pace.waiting.is_empty() {
                        state.pace.wait(DARK_NS);
                    }
                    return Ok(PostAction::Continue);
                }
                for surface in std::mem::take(&mut state.pace.waiting) {
                    if surface.is_alive() {
                        state.send_frames(&surface);
                    }
                }
                Ok(PostAction::Continue)
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            timer,
            waiting: HashSet::new(),
        })
    }

    fn wait(&self, nanoseconds: libc::c_long) {
        let mut when: libc::itimerspec = unsafe { std::mem::zeroed() };
        when.it_value.tv_nsec = nanoseconds;
        let timer = self.timer.as_raw_fd();
        unsafe { libc::timerfd_settime(timer, 0, &raw const when, ptr::null_mut()) };
    }
}

impl State {
    /// Lets the program of a surface that is not shown draw its next picture,
    /// a frame from now.
    pub(super) fn send_frames_soon(&mut self, surface: WlSurface) {
        if self.pace.waiting.is_empty() {
            self.pace.wait(FRAME_NS);
        }
        self.pace.waiting.insert(surface);
    }
}
