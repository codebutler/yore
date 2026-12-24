//! What an input method was handed and never read. It has the keyboard while a
//! text field is active. Once the field is turned off or the keyboard goes
//! elsewhere it is told to stop, and it lets go in its own time: what is typed
//! until then still goes to it, and it looks at none of that. A program that
//! only heard that Control went down would take every letter after it for a
//! command.
//!
//! So however its hold ends, the program with the keyboard gets those keys, in
//! their order, and hears which modifiers are held now. Smithay tells that to a
//! surface that gets the keyboard and to an input method that takes it, and to
//! nobody who only gets it back.

use smithay::input::keyboard::{KeyboardTarget, ModifiersState};
use smithay::reexports::wayland_server::protocol::wl_keyboard::KeyState;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::SERIAL_COUNTER;
use smithay::wayland::text_input::TextInputSeat;

use super::State;
use super::focus::Focus;
use crate::linux::keys::{By, Holder};
use crate::linux::late;

/// How long ago, in milliseconds, a key may have been typed to be typed now:
/// what an input method held on to for longer is not what the user is doing.
const NEWEST: u32 = 1000;

pub(super) struct Unread {
    key: u32,
    down: bool,
    time: u32,
    /// When the input method was handed it, on the same clock.
    handed: u32,
    /// Those held once it was typed.
    modifiers: ModifiersState,
}

impl State {
    /// Whether the program with the keyboard has a text field turned on.
    pub(super) fn composes(&self) -> bool {
        let mut active = false;
        self.seat
            .text_input()
            .with_active_text_input(|_, _| active = true);
        active
    }

    /// The input method was told that no text field is active: it may read
    /// nothing from here on until it takes the keyboard anew.
    pub(super) fn method_stops(&mut self) {
        self.method_stopping = true;
    }

    /// The input method was handed a key.
    pub(super) fn method_handed(&mut self, key: u32, down: bool, time: u32) {
        if self.method_stopping {
            let now = self.time();
            self.unread
                .retain(|unread| now.wrapping_sub(unread.handed) < NEWEST);
            self.unread.push(Unread {
                key,
                down,
                time,
                handed: now,
                modifiers: self.keyboard.modifier_state(),
            });
        }
    }

    /// The input method gave a key back, so it read all up to that.
    pub(super) fn method_read(&mut self, key: u32, down: bool) {
        let read = |unread: &Unread| (unread.key, unread.down) == (key, down);
        if let Some(at) = self.unread.iter().position(read) {
            self.unread.drain(..=at);
        }
    }

    /// The input method has the keyboard no longer, or anew.
    pub(super) fn method_let_go(&mut self) {
        // One may take it for a field that was turned off again since.
        self.method_stopping = !self.composes();
        let Some(Focus(focus)) = self.keyboard.current_focus() else {
            self.unread.clear();
            return;
        };
        self.type_unread(&focus);
        let (held, up): (Vec<u32>, Vec<u32>) = std::mem::take(&mut self.heard)
            .into_iter()
            .partition(|key| self.pressed.contains_key(key));
        self.heard = held.into_iter().collect();
        for key in up {
            self.tell(&focus, key, KeyState::Released, self.time());
        }
        self.tell_modifiers(&focus, self.keyboard.modifier_state());
        self.modifiers_unsent = false;
    }

    /// Types what the input method did not read into `focus`. Called while the
    /// keyboard changes hands too, so it asks the keyboard nothing.
    pub(super) fn type_unread(&mut self, focus: &WlSurface) {
        let keys = self.keys.clone();
        let now = self.time();
        for unread in std::mem::take(&mut self.unread) {
            let Unread {
                key, down, time, ..
            } = unread;
            if now.wrapping_sub(unread.handed) >= NEWEST {
                continue;
            }
            if !keys.repeats(key) {
                if down != self.heard.contains(&key) {
                    self.hears(key, down);
                    let state = if down {
                        KeyState::Pressed
                    } else {
                        KeyState::Released
                    };
                    self.tell(focus, key, state, time);
                }
                self.tell_modifiers(focus, unread.modifiers);
            } else if down {
                self.tell_modifiers(focus, unread.modifiers);
                self.tell(focus, key, KeyState::Pressed, time);
                let holder = Holder::Program(self.keyboards(focus));
                keys.told().pressed(key, holder, By::Desktop, time);
                if !self.pressed.contains_key(&key) {
                    keys.told().release_in_program(key, time);
                }
            }
        }
    }

    fn tell(&mut self, focus: &WlSurface, key: u32, state: KeyState, time: u32) {
        late::way(|| format!("  {key} {state:?}, which the input method did not read"));
        let serial = SERIAL_COUNTER.next_serial();
        for keyboard in self.keyboards(focus) {
            keyboard.key(serial.into(), time, key, state);
        }
        if state == KeyState::Pressed {
            self.last_pressed = Some(key);
        }
        self.sent_input(serial, Some(focus.clone()));
    }

    fn tell_modifiers(&mut self, focus: &WlSurface, modifiers: ModifiersState) {
        let seat = self.seat.clone();
        let serial = SERIAL_COUNTER.next_serial();
        Focus(focus.clone()).modifiers(&seat, self, modifiers, serial);
    }
}
