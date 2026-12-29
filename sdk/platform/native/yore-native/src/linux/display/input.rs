//! What the seat's devices did (`heard.rs`) as the window ABI's events: the
//! numbers `host.rs` makes of SDL's, for a desktop that has no other session
//! between it and its devices.

use std::collections::BTreeSet;
use std::ffi::{CStr, OsStr, OsString};

use smithay::input::keyboard::{Keysym, xkb};

use crate::input::{
    yore_input_normalize_sdl_modifiers, yore_input_normalize_sdl_pinch, yore_input_sdl_key_location,
};
use crate::linux::host::Event;
use crate::linux::keys::XKB_OFFSET;
use crate::skia::sdl::{SDL_GetKeyFromScancode, SDL_GetKeyName, SDL_Keymod};

use super::heard::{Finger, Heard, What};
use super::layout::{Place, clamp};
use super::scancodes::scancode;
use super::strangers::News;

const KMOD_LSHIFT: SDL_Keymod = 0x0001;
const KMOD_RSHIFT: SDL_Keymod = 0x0002;
const KMOD_LCTRL: SDL_Keymod = 0x0040;
const KMOD_RCTRL: SDL_Keymod = 0x0080;
const KMOD_LALT: SDL_Keymod = 0x0100;
const KMOD_RALT: SDL_Keymod = 0x0200;
const KMOD_LGUI: SDL_Keymod = 0x0400;
const KMOD_RGUI: SDL_Keymod = 0x0800;
const KMOD_NUM: SDL_Keymod = 0x1000;
const KMOD_CAPS: SDL_Keymod = 0x2000;
const KMOD_MODE: SDL_Keymod = 0x4000;
const KMOD_CTRL: SDL_Keymod = KMOD_LCTRL | KMOD_RCTRL;
const KMOD_ALT: SDL_Keymod = KMOD_LALT | KMOD_RALT;
const KMOD_GUI: SDL_Keymod = KMOD_LGUI | KMOD_RGUI;

/// Two presses of a screen reader's own key within so many milliseconds are
/// the key itself.
const TWICE_MS: f64 = 400.0;

/// What a device event asks of the display besides the events it makes.
pub enum Asks {
    /// Ctrl+Alt+F1…F12: another virtual terminal.
    Terminal(i32),
    /// The pointer moved.
    Pointer,
}

pub struct Input {
    keymap: xkb::Keymap,
    state: xkb::State,
    compose: Option<xkb::compose::State>,
    held: BTreeSet<u32>,
    repeating: Option<u32>,
    /// The symbols of the keys a screen reader has for its own, as others have
    /// Ctrl: Caps Lock or Insert.
    readers: Vec<u32>,
    /// Those of the held keys that are the reader's and nothing else now: they
    /// change nothing here.
    for_reader: BTreeSet<u32>,
    /// The one pressed last, and when.
    first: Option<(u32, f64)>,
    /// SDL's button mask.
    buttons: u32,
    pub x: f64,
    pub y: f64,
    /// A program holds the pointer still and hears only its movement.
    pub relative: bool,
    /// A program keeps the pointer in here: left, top, right and bottom.
    pub confined: Option<[f64; 4]>,
    /// Where a tablet last was: it tells places, not movement.
    tablet: Option<(f64, f64)>,
    pinch: f64,
}

/// A key as xkb has it, before it went down or up: what a screen reader hears.
#[derive(Clone, Copy)]
struct Said {
    symbol: Keysym,
    mods: xkb::ModMask,
}

fn event(kind: f64, time: f64) -> Event {
    let mut event = Event::new();
    event.values[0] = kind;
    event.values[1] = time;
    event
}

/// Something about a device of Bluetooth that nobody has said yes to: what in
/// the fifth value, a digit it typed in the sixth, and whether it has digits
/// at all in the seventh.
fn stranger(news: News, digit: u32, time: f64) -> Event {
    let mut out = event(41.0, time);
    out.values[4] = f64::from(news.what as u8);
    out.values[5] = f64::from(digit);
    out.values[6] = f64::from(u8::from(news.has_digits));
    out.text = news.about.into_bytes();
    out
}

/// SDL's number of an evdev button.
fn button_number(code: u32) -> Option<u32> {
    Some(match code {
        0x110 => 1,
        0x112 => 2,
        0x111 => 3,
        0x113 | 0x116 => 4,
        0x114 | 0x115 => 5,
        _ => return None,
    })
}

impl Input {
    pub fn new() -> Result<Self, String> {
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        // Empty names are XKB_DEFAULT_* or the system's own.
        let keymap =
            xkb::Keymap::new_from_names(&context, "", "", "", "", None, xkb::COMPILE_NO_FLAGS)
                .ok_or("the keyboard layout could not be read")?;
        let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
            .iter()
            .filter_map(std::env::var_os)
            .find(|value| !value.is_empty())
            .unwrap_or_else(|| OsString::from("C"));
        let compose = xkb::compose::Table::new_from_locale(
            &context,
            OsStr::new(&locale),
            xkb::compose::COMPILE_NO_FLAGS,
        )
        .ok()
        .map(|table| xkb::compose::State::new(&table, xkb::compose::STATE_NO_FLAGS));
        Ok(Self {
            state: xkb::State::new(&keymap),
            keymap,
            compose,
            held: BTreeSet::new(),
            repeating: None,
            readers: Vec::new(),
            for_reader: BTreeSet::new(),
            first: None,
            buttons: 0,
            x: 0.0,
            y: 0.0,
            relative: false,
            confined: None,
            tablet: None,
            pinch: 1.0,
        })
    }

    /// Types by another keymap from now on. What is held stays held, and Caps
    /// Lock and Num Lock stay on.
    pub fn set_keymap(&mut self, keymap: xkb::Keymap, layout: u32) {
        let locked = self.state.serialize_mods(xkb::STATE_MODS_LOCKED);
        self.state = xkb::State::new(&keymap);
        self.keymap = keymap;
        for key in self.held.difference(&self.for_reader) {
            self.state
                .update_key((key + XKB_OFFSET).into(), xkb::KeyDirection::Down);
        }
        self.lock(locked, layout);
        if let Some(compose) = &mut self.compose {
            compose.reset();
        }
    }

    fn lock(&mut self, mods: xkb::ModMask, layout: u32) {
        let depressed = self.state.serialize_mods(xkb::STATE_MODS_DEPRESSED);
        let latched = self.state.serialize_mods(xkb::STATE_MODS_LATCHED);
        self.state
            .update_mask(depressed, latched, mods, 0, 0, layout);
    }

    /// Takes one of the keymap's layouts, if any is asked for, and returns the
    /// one in use.
    pub fn layout(&mut self, index: Option<u32>) -> u32 {
        if let Some(index) = index.filter(|index| *index < self.keymap.num_layouts()) {
            self.lock(self.state.serialize_mods(xkb::STATE_MODS_LOCKED), index);
        }
        self.state.serialize_layout(xkb::STATE_LAYOUT_EFFECTIVE)
    }

    fn modifiers(&self) -> SDL_Keymod {
        let mut out = 0;
        for &key in &self.held {
            let symbol = self.state.key_get_one_sym((key + XKB_OFFSET).into());
            out |= match symbol {
                Keysym::ISO_Level3_Shift | Keysym::ISO_Level5_Shift | Keysym::Mode_switch => {
                    KMOD_MODE
                }
                Keysym::Shift_L => KMOD_LSHIFT,
                Keysym::Shift_R => KMOD_RSHIFT,
                Keysym::Control_L => KMOD_LCTRL,
                Keysym::Control_R => KMOD_RCTRL,
                Keysym::Alt_L | Keysym::Meta_L => KMOD_LALT,
                Keysym::Alt_R | Keysym::Meta_R => KMOD_RALT,
                Keysym::Super_L => KMOD_LGUI,
                Keysym::Super_R => KMOD_RGUI,
                _ => 0,
            };
        }
        for (name, bit) in [
            (xkb::MOD_NAME_CAPS, KMOD_CAPS),
            (xkb::MOD_NAME_NUM, KMOD_NUM),
        ] {
            if self.state.mod_name_is_active(name, xkb::STATE_MODS_LOCKED) {
                out |= bit;
            }
        }
        out
    }

    fn modifier_value(&self) -> f64 {
        let mut out = 0;
        unsafe { yore_input_normalize_sdl_modifiers(self.modifiers(), &mut out) };
        f64::from(out)
    }

    /// The character the key types with the Shift, Caps Lock and AltGr held
    /// (Shift+8 is "*"); a level that types none (a dead key) is the key
    /// without them.
    fn character(&self, key: u32) -> Option<u32> {
        let code = xkb::Keycode::new(key + XKB_OFFSET);
        let layout = self.state.key_get_layout(code);
        let held = self.state.key_get_level(code, layout);
        [held, 0].into_iter().find_map(|level| {
            let symbol = self
                .keymap
                .key_get_syms_by_level(code, layout, level)
                .first()?;
            Some(xkb::keysym_to_utf32(*symbol)).filter(|typed| *typed > 0x20 && *typed != 0x7f)
        })
    }

    /// The key as a browser names it, in SDL's numbers.
    fn keycode(&self, key: u32, scan: u32) -> u32 {
        // A keypad's keys are themselves, whatever they type.
        let keypad = (84..=99).contains(&scan);
        self.character(key)
            .filter(|_| !keypad)
            .unwrap_or_else(|| unsafe { SDL_GetKeyFromScancode(scan as _, 0, false) })
    }

    fn said(&self, key: u32) -> Said {
        Said {
            symbol: self.state.key_get_one_sym((key + XKB_OFFSET).into()),
            mods: self.state.serialize_mods(xkb::STATE_MODS_EFFECTIVE),
        }
    }

    /// Has the keys with these symbols be a screen reader's; none for no reader.
    pub fn give_reader(&mut self, symbols: Vec<u32>) {
        self.readers = symbols;
        self.first = None;
    }

    /// Whether a key that goes down is the reader's: one of its own, unless it
    /// is pressed twice.
    fn is_readers(&mut self, key: u32, symbol: Keysym, time: f64) -> bool {
        if !self.readers.contains(&symbol.raw()) {
            self.first = None;
            return false;
        }
        let again = self
            .first
            .take()
            .is_some_and(|(last, since)| last == key && time - since <= TWICE_MS);
        if !again {
            self.first = Some((key, time));
        }
        !again
    }

    fn key_event(&self, key: u32, down: bool, repeat: bool, time: f64, said: Said) -> Event {
        let scan = scancode(key);
        let keycode = self.keycode(key, scan);
        let mut out = event(if down { 6.0 } else { 7.0 }, time);
        out.values[4] = f64::from(xkb::keysym_to_utf32(said.symbol));
        out.values[6] = f64::from(keycode);
        out.values[7] = f64::from(scan);
        out.values[8] = self.modifier_value();
        out.values[9] = f64::from(u8::from(repeat));
        out.values[10] = f64::from(said.symbol.raw());
        out.values[11] = f64::from(said.mods);
        out.values[13] = f64::from(key);
        out.values[14] = f64::from(u32::from(yore_input_sdl_key_location(scan as _)));
        let name = unsafe { SDL_GetKeyName(keycode) };
        if !name.is_null() {
            out.text = unsafe { CStr::from_ptr(name) }.to_bytes().to_vec();
        }
        out
    }

    /// What the key types now, through the locale's compose sequences.
    fn typed(&mut self, key: u32) -> Option<String> {
        if self.modifiers() & (KMOD_CTRL | KMOD_ALT | KMOD_GUI) != 0 {
            return None;
        }
        let code = xkb::Keycode::new(key + XKB_OFFSET);
        let plain = || self.state.key_get_utf8(code);
        let text = match &mut self.compose {
            None => plain(),
            Some(compose) => {
                compose.feed(self.state.key_get_one_sym(code));
                match compose.status() {
                    xkb::compose::Status::Nothing => plain(),
                    xkb::compose::Status::Composing => return None,
                    xkb::compose::Status::Composed => {
                        let text = compose.utf8();
                        compose.reset();
                        text.unwrap_or_default()
                    }
                    xkb::compose::Status::Cancelled => {
                        compose.reset();
                        return None;
                    }
                }
            }
        };
        (!text.is_empty() && !text.chars().any(char::is_control)).then_some(text)
    }

    /// The reader's own key, down or up. The desktop tells the reader, and
    /// nobody else.
    fn readers_event(&self, key: u32, down: bool, time: f64, said: Said) -> Event {
        let mut out = self.key_event(key, down, false, time, said);
        out.values[5] = 1.0;
        out
    }

    fn press(&mut self, key: u32, repeat: bool, time: f64, said: Said, out: &mut Vec<Event>) {
        out.push(self.key_event(key, true, repeat, time, said));
        if let Some(text) = self.typed(key) {
            let mut typed = event(8.0, time);
            typed.text = text.into_bytes();
            out.push(typed);
        }
    }

    fn key(&mut self, key: u32, down: bool, time: f64, out: &mut Vec<Event>) -> Option<Asks> {
        let direction = if down {
            xkb::KeyDirection::Down
        } else {
            xkb::KeyDirection::Up
        };
        let changed = if down {
            self.held.insert(key)
        } else {
            self.held.remove(&key)
        };
        if !changed {
            return None;
        }
        let said = self.said(key);
        if down && self.is_readers(key, said.symbol, time) {
            self.for_reader.insert(key);
            out.push(self.readers_event(key, true, time, said));
            return None;
        }
        if !down && self.for_reader.remove(&key) {
            out.push(self.readers_event(key, false, time, said));
            return None;
        }
        self.state.update_key((key + XKB_OFFSET).into(), direction);
        if !down {
            out.push(self.key_event(key, false, false, time, said));
            if self.repeating == Some(key) {
                self.repeating = None;
            }
            return None;
        }
        let modifiers = self.modifiers();
        if modifiers & KMOD_CTRL != 0 && modifiers & KMOD_ALT != 0 {
            // KEY_F1…KEY_F10, KEY_F11 and KEY_F12.
            let terminal = match key {
                59..=68 => Some(key - 58),
                87 | 88 => Some(key - 76),
                _ => None,
            };
            if let Some(number) = terminal {
                return Some(Asks::Terminal(number as i32));
            }
        }
        self.press(key, false, time, said, out);
        if self.keymap.key_repeats((key + XKB_OFFSET).into()) {
            self.repeating = Some(key);
        }
        None
    }

    /// The held key once more, unless the press was no key of the desktop's (it
    /// asked for another terminal), or has been let go for it.
    fn repeat(&mut self, key: u32, time: f64, out: &mut Vec<Event>) {
        if self.repeating == Some(key) {
            let said = self.said(key);
            self.press(key, true, time, said, out);
        }
    }

    /// The seat went to another session, or a keyboard is not heard any more:
    /// what is held is let go.
    pub fn release(&mut self, time: f64, out: &mut Vec<Event>) {
        self.repeating = None;
        for key in std::mem::take(&mut self.held) {
            let said = self.said(key);
            if self.for_reader.remove(&key) {
                out.push(self.readers_event(key, false, time, said));
                continue;
            }
            self.state
                .update_key((key + XKB_OFFSET).into(), xkb::KeyDirection::Up);
            out.push(self.key_event(key, false, false, time, said));
        }
        for number in 1..=5 {
            if self.buttons & (1 << (number - 1)) != 0 {
                self.buttons &= !(1 << (number - 1));
                out.push(self.at_pointer(4.0, time, number));
            }
        }
    }

    fn at_pointer(&self, kind: f64, time: f64, button: u32) -> Event {
        let mut out = event(kind, time);
        out.values[2] = self.x;
        out.values[3] = self.y;
        out.values[4] = f64::from(button);
        out.values[8] = self.modifier_value();
        out
    }

    /// The pointer is put there: by a mouse, or by the desktop itself.
    pub fn go(&mut self, places: &[Place], to: (f64, f64)) {
        if self.relative {
            return;
        }
        (self.x, self.y) = clamp(places, to.0, to.1);
        if let Some([left, top, right, bottom]) = self.confined {
            self.x = self.x.min(right).max(left);
            self.y = self.y.min(bottom).max(top);
        }
    }

    fn motion(&mut self, places: &[Place], to: (f64, f64), by: (f64, f64), time: f64) -> Event {
        self.go(places, to);
        let mut out = self.at_pointer(2.0, time, 0);
        out.values[5] = f64::from(self.buttons);
        out.values[6] = by.0;
        out.values[7] = by.1;
        out
    }

    /// A finger where the last one was heard, `phase` 1 down to 4 cancelled.
    fn finger(&self, phase: f64, slot: u32, time: f64) -> Event {
        let mut out = event(39.0, time);
        out.values[2] = self.x;
        out.values[3] = self.y;
        out.values[4] = phase;
        out.values[5] = f64::from(slot);
        out.values[6] = 1.0;
        out
    }

    /// `x, y` in SDL's wheel units: lines, positive up and to the right.
    fn wheel(&self, x: f64, y: f64, time: f64) -> Event {
        let mut out = self.at_pointer(5.0, time, 0);
        out.values[10] = x;
        out.values[11] = y;
        out
    }

    /// What was heard of one device. A tablet's or a touch screen's own area is
    /// the screen `touched`.
    pub fn take(
        &mut self,
        heard: &Heard,
        places: &[Place],
        touched: Option<&Place>,
        out: &mut Vec<Event>,
    ) -> Option<Asks> {
        let time = heard.time;
        // With no screen the pointer is nowhere; keys and what is let go are
        // heard all the same. The device lies on the panel, whichever way the
        // picture is turned.
        let on_screen = |x: f64, y: f64| {
            touched.map(|screen| {
                let (x, y) = screen.turn.upright((x, y));
                (
                    f64::from(screen.x) + x * f64::from(screen.width),
                    f64::from(screen.y) + y * f64::from(screen.height),
                )
            })
        };
        match &heard.what {
            &What::Key { key, down } => return self.key(key, down, time, out),
            &What::Repeat { key } => self.repeat(key, time, out),
            What::Stranger { news, digit } => out.push(stranger(news.clone(), *digit, time)),
            What::LetGo => self.release(time, out),
            &What::Went { x, y } => {
                if places.is_empty() {
                    return None;
                }
                let to = (self.x + x, self.y + y);
                out.push(self.motion(places, to, (x, y), time));
                return Some(Asks::Pointer);
            }
            &What::At { x, y } => {
                let to = on_screen(x, y)?;
                let last = self.tablet.replace(to).unwrap_or(to);
                let by = (to.0 - last.0, to.1 - last.1);
                out.push(self.motion(places, to, by, time));
                return Some(Asks::Pointer);
            }
            &What::Button { code, down } => {
                let number = button_number(code)?;
                let bit = 1 << (number - 1);
                if down == (self.buttons & bit != 0) {
                    return None;
                }
                self.buttons ^= bit;
                out.push(self.at_pointer(if down { 3.0 } else { 4.0 }, time, number));
            }
            &What::Wheel { x, y } => out.push(self.wheel(x, y, time)),
            What::PinchBegan => self.pinch = 1.0,
            &What::Pinch { scale } => {
                // SDL's pinch says how much since the last one.
                let mut delta = 0.0;
                let since = scale / std::mem::replace(&mut self.pinch, scale);
                if unsafe { yore_input_normalize_sdl_pinch(since, &mut delta) } {
                    let mut zoom = self.wheel(0.0, delta, time);
                    zoom.values[14] = 1.0;
                    out.push(zoom);
                }
            }
            &What::Touch { slot, finger } => {
                let (phase, at) = match finger {
                    Finger::Down(x, y) => (1.0, Some((x, y))),
                    Finger::Moved(x, y) => (2.0, Some((x, y))),
                    Finger::Up => (3.0, None),
                    Finger::Cancelled => (4.0, None),
                };
                if let Some((x, y)) = at {
                    (self.x, self.y) = on_screen(x, y)?;
                }
                out.push(self.finger(phase, slot, time));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The character of a key with these held, on a US keyboard.
    fn character(held: &[u32], key: u32) -> Option<char> {
        let mut input = Input::new().unwrap();
        for key in held {
            input
                .state
                .update_key((key + XKB_OFFSET).into(), xkb::KeyDirection::Down);
        }
        input.character(key).and_then(char::from_u32)
    }

    #[test]
    fn a_key_is_named_by_what_it_types() {
        const CTRL: u32 = 29;
        const SHIFT: u32 = 42;
        const CAPS: u32 = 58;
        assert_eq!(character(&[], 9), Some('8'));
        assert_eq!(character(&[SHIFT], 9), Some('*'));
        assert_eq!(character(&[SHIFT], 13), Some('+'));
        assert_eq!(character(&[], 30), Some('a'));
        assert_eq!(character(&[SHIFT], 30), Some('A'));
        assert_eq!(character(&[CAPS], 30), Some('A'));
        assert_eq!(character(&[CTRL, SHIFT], 44), Some('Z'));
        // Tab and Enter are the keys themselves.
        assert_eq!(character(&[SHIFT], 15), None);
        assert_eq!(character(&[SHIFT], 28), None);
    }

    #[test]
    fn a_readers_key_is_the_key_itself_when_pressed_twice() {
        const CAPS: u32 = 58;
        const H: u32 = 35;
        let mut input = Input::new().unwrap();
        input.give_reader(vec![Keysym::Caps_Lock.raw()]);
        let mut out = Vec::new();
        let mut key = |input: &mut Input, key, down, time| {
            out.clear();
            input.key(key, down, time, &mut out);
            out[0].values
        };
        // Held for another key: that one is no capital letter for it.
        let caps = key(&mut input, CAPS, true, 0.0);
        assert_eq!(
            (caps[5], caps[10]),
            (1.0, f64::from(Keysym::Caps_Lock.raw()))
        );
        let h = key(&mut input, H, true, 50.0);
        assert_eq!((h[4], h[5], h[11]), (f64::from(u32::from('h')), 0.0, 0.0));
        key(&mut input, H, false, 90.0);
        assert_eq!(key(&mut input, CAPS, false, 100.0)[5], 1.0);
        // Right after that one it is still the reader's.
        assert_eq!(key(&mut input, CAPS, true, 200.0)[5], 1.0);
        key(&mut input, CAPS, false, 250.0);
        // Twice: Caps Lock is on.
        assert_eq!(key(&mut input, CAPS, true, 400.0)[5], 0.0);
        assert_eq!(key(&mut input, CAPS, false, 450.0)[5], 0.0);
        assert_eq!(
            key(&mut input, H, true, 500.0)[4],
            f64::from(u32::from('H'))
        );
        // With no reader it is Caps Lock at once.
        input.give_reader(Vec::new());
        assert_eq!(key(&mut input, CAPS, true, 2000.0)[5], 0.0);
    }

    #[test]
    fn another_layout_is_taken_while_keys_are_held() {
        const SHIFT: u32 = 42;
        const CAPS: u32 = 58;
        const Y: u32 = 21;
        let typed = |input: &Input| input.character(Y).and_then(char::from_u32);
        let mut input = Input::new().unwrap();
        let mut out = Vec::new();
        for down in [true, false] {
            input.key(CAPS, down, 0.0, &mut out);
        }
        let setup = crate::linux::keyboard::Setup {
            layout: "us,de".into(),
            ..Default::default()
        };
        let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
        input.set_keymap(setup.keymap(&context).unwrap(), 1);
        assert_eq!(typed(&input), Some('Z'));
        input.key(SHIFT, true, 0.0, &mut out);
        assert_eq!(typed(&input), Some('z'));
        assert_eq!(input.layout(Some(0)), 0);
        assert_eq!(typed(&input), Some('y'));
        // There is no third.
        assert_eq!(input.layout(Some(2)), 0);
        input.key(SHIFT, false, 0.0, &mut out);
        assert_eq!(typed(&input), Some('Y'));
        let none = crate::linux::keyboard::Setup {
            layout: "no-such".into(),
            ..Default::default()
        };
        assert!(none.keymap(&context).is_none());
    }
}
