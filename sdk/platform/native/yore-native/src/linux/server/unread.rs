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

use std::collections::HashSet;

use smithay::input::keyboard::{KeyboardTarget, ModifiersState};
use smithay::reexports::wayland_protocols_misc::zwp_virtual_keyboard_v1::server::zwp_virtual_keyboard_v1::{
    Request, ZwpVirtualKeyboardV1,
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_keyboard::KeyState;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client, Resource};
use smithay::utils::SERIAL_COUNTER;
use smithay::wayland::text_input::TextInputSeat;

use super::State;
use super::focus::Focus;
use crate::linux::keys::{By, Holder};
use crate::linux::late;

/// How long ago, in milliseconds, a key may have been typed to be typed now:
/// what an input method held on to for longer is not what the user is doing.
const NEWEST: u32 = 1000;

/// What was so when the input method was handed a key.
#[derive(Clone, Copy, PartialEq)]
enum Handed {
    /// It reads this one, and gives it back or keeps it.
    Reads,
    /// It had been told that no text field is active, and none was.
    Stopped,
    /// It had been told so, and a field was active again. One that has the
    /// keyboard once and for all reads this one. Most take the keyboard anew
    /// for each field, and what they had unread is lost to them.
    Again,
}

pub(super) struct Unread {
    key: u32,
    down: bool,
    time: u32,
    /// When the input method was handed it, on the same clock.
    since: u32,
    handed: Handed,
    /// Those held once it was typed.
    modifiers: ModifiersState,
}

/// What a program's virtual keyboard holds down.
#[derive(Default)]
pub(super) struct Virtual {
    down: HashSet<u32>,
    modifiers: u32,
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

    /// A program asks for the keyboard as an input method. One that asks again
    /// takes it anew for each text field.
    pub(super) fn method_takes(&mut self, client: ClientId) {
        let again = self.method_client.as_ref() == Some(&client);
        self.method_renews |= again;
        // It is told what is held as it takes it, and all before is over.
        self.method_let_go();
        if !again {
            self.method_client = Some(client);
            self.method_renews = false;
        }
    }

    /// The input method was handed a key.
    pub(super) fn method_handed(&mut self, key: u32, down: bool, time: u32) {
        let handed = if !self.method_stopping {
            Handed::Reads
        } else if self.composes() {
            Handed::Again
        } else {
            Handed::Stopped
        };
        let now = self.time();
        self.unread
            .retain(|unread| now.wrapping_sub(unread.since) < NEWEST);
        self.unread.push(Unread {
            key,
            down,
            time,
            since: now,
            handed,
            modifiers: self.keyboard.modifier_state(),
        });
    }

    /// The input method gave a key back, so it read all up to that.
    pub(super) fn method_read(&mut self, key: u32, down: bool) {
        let read = |unread: &Unread| (unread.key, unread.down) == (key, down);
        let Some(at) = self.unread.iter().position(read) else {
            return;
        };
        let handed = self.unread[at].handed;
        let mut rest = self.unread.split_off(at + 1);
        if handed == Handed::Stopped {
            self.unread.clear();
        } else {
            // What it was handed while no text field was on it did not read.
            self.unread
                .retain(|unread| unread.handed == Handed::Stopped);
        }
        if handed == Handed::Again {
            // It goes on with the hold it has.
            self.method_stopping = !self.composes();
            for unread in &mut rest {
                if unread.handed == Handed::Again {
                    unread.handed = Handed::Reads;
                }
            }
        }
        self.unread.append(&mut rest);
    }

    /// Nothing that is left here is to be typed any more. The input method may
    /// still give back what it reads.
    pub(super) fn forget_unread(&mut self) {
        self.unread.retain(|unread| unread.handed == Handed::Reads);
    }

    /// Notes what a program's virtual keyboard holds. What an input method
    /// presses is what the user holds, and that is known.
    pub(super) fn virtual_types(
        &mut self,
        client: &Client,
        keyboard: &ZwpVirtualKeyboardV1,
        request: &Request,
    ) {
        let method = self.method().and_then(|method| method.client());
        let by_method = method.is_some_and(|method| method == *client);
        match request {
            Request::Key { key, state, .. } if *state != 1 => {
                if let Some(holds) = self.virtual_keys.get_mut(&keyboard.id()) {
                    holds.down.remove(key);
                }
            }
            Request::Key { key, .. } if !by_method => {
                let holds = self.virtual_keys.entry(keyboard.id()).or_default();
                holds.down.insert(*key);
            }
            Request::Modifiers { mods_depressed, .. } if !by_method => {
                let holds = self.virtual_keys.entry(keyboard.id()).or_default();
                holds.modifiers = *mods_depressed;
            }
            _ => {}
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
        // Of what it had, it reads no more.
        self.unread.clear();
        let (held, up): (Vec<u32>, Vec<u32>) = std::mem::take(&mut self.heard)
            .into_iter()
            .partition(|key| {
                let mut others = self.virtual_keys.values();
                self.pressed.contains_key(key) || others.any(|holds| holds.down.contains(key))
            });
        self.heard = held.into_iter().collect();
        for key in up {
            self.tell(&focus, key, KeyState::Released, self.time());
        }
        let mut modifiers = self.keyboard.modifier_state();
        for holds in self.virtual_keys.values() {
            if !holds.down.is_disjoint(&self.heard) {
                modifiers.serialized.depressed |= holds.modifiers;
            }
        }
        self.tell_modifiers(&focus, modifiers);
        self.modifiers_unsent = false;
    }

    /// Types what the input method did not read into `focus`. Called while the
    /// keyboard changes hands too, so it asks the keyboard nothing.
    pub(super) fn type_unread(&mut self, focus: &WlSurface) {
        let keys = self.keys.clone();
        let now = self.time();
        for mut unread in std::mem::take(&mut self.unread) {
            if unread.handed == Handed::Again && !self.method_renews {
                unread.handed = Handed::Reads;
            }
            if unread.handed == Handed::Reads {
                self.unread.push(unread);
                continue;
            }
            let Unread {
                key, down, time, ..
            } = unread;
            if now.wrapping_sub(unread.since) >= NEWEST {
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
                // Typed twice, it was let go in between.
                keys.told().release_in_program(key, time);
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
