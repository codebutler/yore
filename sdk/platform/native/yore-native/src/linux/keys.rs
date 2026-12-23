//! Which keys are down, and which program was told so. A program repeats a
//! key by its own clock until it hears that the key is up, and one that hears
//! that late has typed the letter many times over. The desktop's own turns can
//! be long, so the thread that reads the devices (`display/devices.rs`) says
//! here what they do, and a key's release goes from here straight to whoever
//! holds the key. The desktop hears of it in its turn, and finds it done.
//!
//! So nobody is left holding a key that is up. Everything else about a key
//! (what it opens, whether a program gets it, the modifiers) stays with the
//! desktop's loop, in the order it was typed.

use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};

use smithay::input::keyboard::xkb;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_keyboard_grab_v2::ZwpInputMethodKeyboardGrabV2;
use smithay::reexports::wayland_server::protocol::wl_keyboard::{KeyState, WlKeyboard};
use smithay::reexports::wayland_server::{
    Client, Resource,
    backend::{ClientId, Handle},
};
use smithay::utils::SERIAL_COUNTER;

/// evdev's numbers are xkb's less these.
pub const XKB_OFFSET: u32 = 8;

/// How long a held key waits before it repeats, in milliseconds, and how often
/// a second it does then.
pub const REPEAT_DELAY: i32 = 400;
pub const REPEAT_RATE: i32 = 30;

/// Since this version of its keyboard a program can be told of every repeat,
/// and makes none itself.
pub const TOLD_OF_REPEATS: u32 = 10;

/// How many serials sent from here are remembered: what a program does in
/// answer to one names it.
const RECENT: usize = 16;

/// Who was told that a key is down.
pub enum Holder {
    /// A program, by each keyboard object it has.
    Program(Vec<WlKeyboard>),
    /// The input method, which has every key first.
    Method(ZwpInputMethodKeyboardGrabV2),
}

impl Holder {
    fn tell(&self, key: u32, state: KeyState, time: u32) -> Option<(u32, Client)> {
        let serial = u32::from(SERIAL_COUNTER.next_serial());
        let client = match self {
            Self::Program(keyboards) => {
                for keyboard in keyboards {
                    if state != KeyState::Repeated || keyboard.version() >= TOLD_OF_REPEATS {
                        keyboard.key(serial, time, key, state);
                    }
                }
                keyboards.iter().find_map(Resource::client)
            }
            Self::Method(grab) => {
                grab.key(serial, time, key, state);
                grab.client()
            }
        };
        Some((serial, client?))
    }

    fn display(&self) -> Option<Handle> {
        match self {
            Self::Program(keyboards) => keyboards.first()?.handle().upgrade(),
            Self::Method(grab) => grab.handle().upgrade(),
        }
    }
}

/// How a program came to hold a key.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum By {
    /// The desktop pressed it there: it is the desktop's to repeat.
    Desktop,
    /// An input method gave it back, and repeats it itself.
    Method,
    /// It was down when the program got the keyboard, which types nothing.
    Entering,
}

struct Held {
    key: u32,
    holder: Holder,
    by: By,
    /// When it was pressed, on the clock of every time a program is told.
    since: u32,
}

#[derive(Default)]
pub struct Told {
    /// What is down at the devices; none while nobody reads them apart from
    /// the loop.
    down: Option<HashSet<u32>>,
    held: Vec<Held>,
    /// The last of what was sent from here, and to whom.
    sent: VecDeque<(u32, ClientId)>,
}

pub struct Keys {
    /// The keys that repeat while held: no modifier is one, so none changes
    /// what another types.
    repeating: Mutex<HashSet<u32>>,
    told: Mutex<Told>,
}

/// The keys of this process's devices and programs.
pub fn shared() -> Arc<Keys> {
    static KEYS: LazyLock<Arc<Keys>> = LazyLock::new(|| Arc::new(Keys::new()));
    KEYS.clone()
}

impl Keys {
    pub fn new() -> Self {
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        let keymap =
            xkb::Keymap::new_from_names(&context, "", "", "", "", None, xkb::COMPILE_NO_FLAGS);
        Self {
            repeating: Mutex::new(keymap.as_ref().map_or_else(HashSet::new, repeating)),
            told: Mutex::default(),
        }
    }

    /// The keyboards type by another keymap: with some options other keys are
    /// the modifiers.
    pub fn set_keymap(&self, keymap: &xkb::Keymap) {
        *self.repeating() = repeating(keymap);
    }

    fn repeating(&self) -> MutexGuard<'_, HashSet<u32>> {
        self.repeating
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the key repeats while it is held. Only such a key is kept count
    /// of here: a modifier goes with the loop, in its order.
    pub fn repeats(&self, key: u32) -> bool {
        self.repeating().contains(&key)
    }

    /// Who was told what. A press is sent first and said here then: one let go
    /// in between is found to be up (`Told::pressed`).
    pub fn told(&self) -> MutexGuard<'_, Told> {
        self.told.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The devices are read apart from the loop from here on, or no longer.
    pub fn read_apart(&self, apart: bool) {
        self.told().down = apart.then(HashSet::new);
    }

    /// A key went down or up at the devices, at `time`: whoever holds one that
    /// is up hears it now.
    pub fn moved(&self, key: u32, down: bool, time: u32) {
        let mut told = self.told();
        let Some(keys) = &mut told.down else {
            return;
        };
        if down {
            keys.insert(key);
            return;
        }
        keys.remove(&key);
        for (client, display) in told.release(key, time) {
            if let Some(mut display) = display {
                let _ = display.flush(Some(client));
            }
        }
    }
}

fn repeating(keymap: &xkb::Keymap) -> HashSet<u32> {
    (keymap.min_keycode().raw().max(XKB_OFFSET)..=keymap.max_keycode().raw())
        .filter(|&code| keymap.key_repeats(code.into()))
        .map(|code| code - XKB_OFFSET)
        .collect()
}

/// `later`, unless it is before `time`, on a clock that starts over.
fn not_before(time: u32, later: u32) -> u32 {
    if later.wrapping_sub(time).cast_signed() < 0 {
        time
    } else {
        later
    }
}

impl Told {
    /// Whether the key is up at the devices, whatever the loop still has to
    /// hear.
    pub fn is_up(&self, key: u32) -> bool {
        self.down.as_ref().is_some_and(|down| !down.contains(&key))
    }

    /// A press of `key` was sent at `since`. One that is up by now is let go
    /// at once: its own release would be told only at the loop's next turn.
    pub fn pressed(&mut self, key: u32, holder: Holder, by: By, since: u32) {
        self.held.push(Held {
            key,
            holder,
            by,
            since,
        });
        if self.is_up(key) {
            self.release(key, since);
        }
    }

    /// Tells everybody who holds the key that it is up; whom that was.
    pub fn release(&mut self, key: u32, time: u32) -> Vec<(ClientId, Option<Handle>)> {
        let gone;
        (gone, self.held) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|held| held.key == key);
        self.let_go(gone, time)
    }

    /// Tells the program with the keyboard that the key is up, if it was told
    /// that it is down.
    pub fn release_in_program(&mut self, key: u32, time: u32) {
        let gone;
        (gone, self.held) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|held| held.key == key && matches!(held.holder, Holder::Program(_)));
        self.let_go(gone, time);
    }

    /// Tells everybody that all they hold is up.
    pub fn release_all(&mut self, time: u32) {
        let all = std::mem::take(&mut self.held);
        self.let_go(all, time);
    }

    fn let_go(&mut self, gone: Vec<Held>, time: u32) -> Vec<(ClientId, Option<Handle>)> {
        let mut to = Vec::new();
        for Held {
            key, holder, since, ..
        } in gone
        {
            let time = not_before(since, time);
            if let Some((serial, client)) = holder.tell(key, KeyState::Released, time) {
                self.remember(serial, client.id());
                to.push((client.id(), holder.display()));
            }
        }
        to
    }

    /// The key is held on: said once more to a program that leaves the
    /// repeating to the desktop.
    pub fn repeat(&mut self, key: u32, time: u32) {
        if self.is_up(key) {
            return;
        }
        let repeated: Vec<_> = self
            .held
            .iter()
            .filter(|held| held.key == key && held.by == By::Desktop)
            .filter(|held| matches!(held.holder, Holder::Program(_)))
            .filter_map(|held| {
                let time = not_before(held.since, time);
                held.holder.tell(key, KeyState::Repeated, time)
            })
            .collect();
        for (serial, client) in repeated {
            self.remember(serial, client.id());
        }
    }

    /// The keyboard left the program that had it, with all that was down.
    pub fn left(&mut self) {
        self.held
            .retain(|held| !matches!(held.holder, Holder::Program(_)));
    }

    fn remember(&mut self, serial: u32, client: ClientId) {
        if self.sent.len() == RECENT {
            self.sent.pop_front();
        }
        self.sent.push_back((serial, client));
    }

    /// Whether `serial` was sent from here to `client`.
    pub fn sent(&self, serial: u32, client: &ClientId) -> bool {
        self.sent
            .iter()
            .any(|(sent, to)| *sent == serial && to == client)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_repeat_and_modifiers_do_not() {
        let keys = Keys::new();
        // A, Backspace, Return and the arrows; Control, Shift, Alt, Caps Lock.
        for key in [30, 14, 28, 103] {
            assert!(keys.repeats(key), "{key}");
        }
        for key in [29, 42, 56, 58, 125] {
            assert!(!keys.repeats(key), "{key}");
        }
        // Caps Lock may be another Backspace.
        let setup = crate::linux::keyboard::Setup {
            options: "caps:backspace".into(),
            ..Default::default()
        };
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        keys.set_keymap(&setup.keymap(&context).unwrap());
        assert!(keys.repeats(58) && keys.repeats(30) && !keys.repeats(42));
    }

    #[test]
    fn a_release_is_never_before_its_press() {
        assert_eq!(not_before(100, 90), 100);
        assert_eq!(not_before(100, 130), 130);
        assert_eq!(not_before(u32::MAX - 5, 10), 10);
    }

    #[test]
    fn a_key_is_up_only_where_the_devices_are_read() {
        let keys = Keys::new();
        assert!(!keys.told().is_up(30));
        keys.read_apart(true);
        assert!(keys.told().is_up(30));
        keys.moved(30, true, 0);
        assert!(!keys.told().is_up(30));
        keys.moved(30, false, 5);
        assert!(keys.told().is_up(30));
    }
}
