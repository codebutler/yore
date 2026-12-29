//! Idleness: programs that ask to be told when the user is away
//! (`ext_idle_notify_v1`, swayidle), and those that ask the screen to stay on
//! while a window of theirs shows (`zwp_idle_inhibit_v1`, a video). Whether
//! the window shows, and what away means, is the desktop's.

use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::wayland::idle_inhibit::IdleInhibitHandler;
use smithay::wayland::idle_notify::{IdleNotifierHandler, IdleNotifierState};

use super::{Kind, State, root_of};

impl IdleInhibitHandler for State {
    fn inhibit(&mut self, surface: WlSurface) {
        self.tell_inhibitor(&surface, true);
    }

    fn uninhibit(&mut self, surface: WlSurface) {
        self.tell_inhibitor(&surface, false);
    }
}

impl State {
    fn tell_inhibitor(&mut self, surface: &WlSurface, on: bool) {
        if let Some(id) = self.id_of(&root_of(surface)) {
            self.emit(Kind::Inhibit, id, &[f64::from(u8::from(on))], &[]);
        }
    }

    /// The user did something.
    pub(super) fn active_now(&mut self) {
        let seat = self.seat.clone();
        self.idle_notifier_state.notify_activity(&seat);
    }

    /// The desktop keeps the screen on, for whatever reason.
    pub(super) fn keep_awake(&mut self, on: bool) {
        self.idle_notifier_state.set_is_inhibited(on);
    }
}

impl IdleNotifierHandler for State {
    fn idle_notifier_state(&mut self) -> &mut IdleNotifierState<Self> {
        &mut self.idle_notifier_state
    }
}

smithay::delegate_idle_inhibit!(State);
smithay::delegate_idle_notify!(State);
