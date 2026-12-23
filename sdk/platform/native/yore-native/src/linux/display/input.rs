//! The seat's keyboards, pointers and touch screens (libinput) as the window
//! ABI's events: the numbers `host.rs` makes of SDL's, for a desktop that has
//! no other session between it and its devices.

use std::collections::BTreeSet;
use std::ffi::{CStr, OsStr, OsString};

use smithay::input::keyboard::{Keysym, xkb};
use smithay::reexports::input::Event as Device;
use smithay::reexports::input::event::DeviceEvent;
use smithay::reexports::input::event::EventTrait;
use smithay::reexports::input::event::gesture::{
    GestureEvent, GesturePinchEvent, GesturePinchEventTrait,
};
use smithay::reexports::input::event::keyboard::{KeyState, KeyboardEvent, KeyboardEventTrait};
use smithay::reexports::input::event::pointer::{
    Axis, ButtonState, PointerEvent, PointerScrollEvent,
};
use smithay::reexports::input::event::touch::{TouchEvent, TouchEventPosition, TouchEventSlot};

use crate::input::{
    yore_input_normalize_sdl_modifiers, yore_input_normalize_sdl_pinch, yore_input_sdl_key_location,
};
use crate::linux::host::Event;
use crate::skia::sdl::{SDL_GetKeyFromScancode, SDL_GetKeyName, SDL_Keymod};

use super::devices::Devices;
use super::layout::{Place, clamp};
use super::scancodes::scancode;
use super::strangers::{LetIn, News, Strangers};

/// `struct xkb_keycode` counts from 8.
pub const XKB_OFFSET: u32 = 8;
/// The width and height libinput is asked for places in.
const WHOLE: u32 = 1;

/// libinput's distance for one line of a touchpad's scroll.
const LINE: f64 = 10.0;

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

/// What a device event asks of the display besides the events it makes.
pub enum Asked {
    /// Ctrl+Alt+F1…F12: another virtual terminal.
    Terminal(i32),
    /// A key went down that repeats while it is held.
    Repeat,
    /// The repeating key is up.
    Still,
    /// The pointer moved.
    Pointer,
}

pub struct Input {
    keymap: xkb::Keymap,
    state: xkb::State,
    compose: Option<xkb::compose::State>,
    held: BTreeSet<u32>,
    repeating: Option<u32>,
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
    pub devices: Devices,
    strangers: Strangers,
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
            buttons: 0,
            x: 0.0,
            y: 0.0,
            relative: false,
            confined: None,
            tablet: None,
            pinch: 1.0,
            devices: Devices::default(),
            strangers: Strangers::default(),
        })
    }

    /// Types by another keymap from now on. What is held stays held, and Caps
    /// Lock and Num Lock stay on.
    pub fn set_keymap(&mut self, keymap: xkb::Keymap, layout: u32) {
        let locked = self.state.serialize_mods(xkb::STATE_MODS_LOCKED);
        self.state = xkb::State::new(&keymap);
        self.keymap = keymap;
        for key in &self.held {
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

    fn key_event(&self, key: u32, down: bool, repeat: bool, time: f64) -> Event {
        let scan = scancode(key);
        let keycode = self.keycode(key, scan);
        let mut out = event(if down { 6.0 } else { 7.0 }, time);
        out.values[6] = f64::from(keycode);
        out.values[7] = f64::from(scan);
        out.values[8] = self.modifier_value();
        out.values[9] = f64::from(u8::from(repeat));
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

    fn press(&mut self, key: u32, repeat: bool, time: f64, out: &mut Vec<Event>) {
        out.push(self.key_event(key, true, repeat, time));
        if let Some(text) = self.typed(key) {
            let mut typed = event(8.0, time);
            typed.text = text.into_bytes();
            out.push(typed);
        }
    }

    fn key(&mut self, key: u32, down: bool, time: f64, out: &mut Vec<Event>) -> Option<Asked> {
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
        self.state.update_key((key + XKB_OFFSET).into(), direction);
        if !down {
            out.push(self.key_event(key, false, false, time));
            return (self.repeating == Some(key)).then(|| {
                self.repeating = None;
                Asked::Still
            });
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
                return Some(Asked::Terminal(number as i32));
            }
        }
        self.press(key, false, time, out);
        if !self.keymap.key_repeats((key + XKB_OFFSET).into()) {
            return None;
        }
        self.repeating = Some(key);
        Some(Asked::Repeat)
    }

    /// The held key once more.
    pub fn repeat(&mut self, time: f64, out: &mut Vec<Event>) {
        if let Some(key) = self.repeating {
            self.press(key, true, time, out);
        }
    }

    /// Hears only these devices of Bluetooth from now on. Whether one that was
    /// heard is not any more: what is held was let go.
    pub fn let_in(&mut self, list: LetIn, time: f64, out: &mut Vec<Event>) -> bool {
        let (news, lost) = self.strangers.set(list);
        if lost {
            self.release(time, out);
        }
        out.extend(news.into_iter().map(|news| stranger(news, 0, time)));
        lost
    }

    /// The seat went to another session: what is held is let go.
    pub fn release(&mut self, time: f64, out: &mut Vec<Event>) {
        self.repeating = None;
        for key in std::mem::take(&mut self.held) {
            self.state
                .update_key((key + XKB_OFFSET).into(), xkb::KeyDirection::Up);
            out.push(self.key_event(key, false, false, time));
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

    fn motion(&mut self, places: &[Place], to: (f64, f64), by: (f64, f64), time: f64) -> Event {
        if !self.relative {
            (self.x, self.y) = clamp(places, to.0, to.1);
            if let Some([left, top, right, bottom]) = self.confined {
                self.x = self.x.min(right).max(left);
                self.y = self.y.min(bottom).max(top);
            }
        }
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

    /// One device event. A tablet's or a touch screen's own area is the screen
    /// `touched`.
    pub fn take(
        &mut self,
        device: Device,
        places: &[Place],
        touched: Option<&Place>,
        time: f64,
        out: &mut Vec<Event>,
    ) -> Option<Asked> {
        let (heard, typed) = self.strangers.hears(&device);
        if let Some((news, digit)) = typed {
            out.push(stranger(news, digit, time));
        }
        if !heard {
            return None;
        }
        // With no screen the pointer is nowhere; keys, what is let go and a
        // device that is added are heard all the same.
        if places.is_empty() && says_where(&device) {
            return None;
        }
        // The device lies on the panel, whichever way the picture is turned.
        let on_screen = |x: f64, y: f64| {
            touched.map_or((0.0, 0.0), |screen| {
                let part = |value: f64| value / f64::from(WHOLE);
                let (x, y) = screen.turn.upright((part(x), part(y)));
                (
                    f64::from(screen.x) + x * f64::from(screen.width),
                    f64::from(screen.y) + y * f64::from(screen.height),
                )
            })
        };
        match device {
            Device::Device(DeviceEvent::Added(added)) => {
                self.devices.added(added.device());
                let news = self.strangers.added(added.device());
                out.extend(news.map(|news| stranger(news, 0, time)));
            }
            Device::Device(DeviceEvent::Removed(removed)) => {
                self.devices.removed(&removed.device());
                let news = self.strangers.removed(&removed.device());
                out.extend(news.map(|news| stranger(news, 0, time)));
            }
            Device::Keyboard(KeyboardEvent::Key(key)) => {
                return self.key(key.key(), key.key_state() == KeyState::Pressed, time, out);
            }
            Device::Pointer(PointerEvent::Motion(motion)) => {
                let by = (motion.dx(), motion.dy());
                let to = (self.x + by.0, self.y + by.1);
                out.push(self.motion(places, to, by, time));
                return Some(Asked::Pointer);
            }
            Device::Pointer(PointerEvent::MotionAbsolute(motion)) => {
                let to = on_screen(
                    motion.absolute_x_transformed(WHOLE),
                    motion.absolute_y_transformed(WHOLE),
                );
                let last = self.tablet.replace(to).unwrap_or(to);
                let by = (to.0 - last.0, to.1 - last.1);
                out.push(self.motion(places, to, by, time));
                return Some(Asked::Pointer);
            }
            Device::Pointer(PointerEvent::Button(button)) => {
                let number = button_number(button.button())?;
                let bit = 1 << (number - 1);
                let down = button.button_state() == ButtonState::Pressed;
                if down == (self.buttons & bit != 0) {
                    return None;
                }
                self.buttons ^= bit;
                out.push(self.at_pointer(if down { 3.0 } else { 4.0 }, time, number));
            }
            Device::Pointer(PointerEvent::ScrollWheel(wheel)) => {
                let clicks = |axis| {
                    if wheel.has_axis(axis) {
                        wheel.scroll_value_v120(axis) / 120.0
                    } else {
                        0.0
                    }
                };
                out.push(self.wheel(clicks(Axis::Horizontal), -clicks(Axis::Vertical), time));
            }
            Device::Pointer(PointerEvent::ScrollFinger(scroll)) => {
                let lines = |axis| {
                    if scroll.has_axis(axis) {
                        scroll.scroll_value(axis) / LINE
                    } else {
                        0.0
                    }
                };
                let (x, y) = (lines(Axis::Horizontal), -lines(Axis::Vertical));
                if x != 0.0 || y != 0.0 {
                    out.push(self.wheel(x, y, time));
                }
            }
            Device::Pointer(PointerEvent::ScrollContinuous(scroll)) => {
                let lines = |axis| {
                    if scroll.has_axis(axis) {
                        scroll.scroll_value(axis) / LINE
                    } else {
                        0.0
                    }
                };
                out.push(self.wheel(lines(Axis::Horizontal), -lines(Axis::Vertical), time));
            }
            Device::Gesture(GestureEvent::Pinch(pinch)) => match pinch {
                GesturePinchEvent::Begin(_) => self.pinch = 1.0,
                GesturePinchEvent::Update(update) => {
                    // SDL's pinch says how much since the last one.
                    let scale = update.scale();
                    let mut delta = 0.0;
                    let since = scale / std::mem::replace(&mut self.pinch, scale);
                    if unsafe { yore_input_normalize_sdl_pinch(since, &mut delta) } {
                        let mut zoom = self.wheel(0.0, delta, time);
                        zoom.values[14] = 1.0;
                        out.push(zoom);
                    }
                }
                _ => {}
            },
            Device::Touch(touch) => match touch {
                TouchEvent::Down(down) => {
                    (self.x, self.y) =
                        on_screen(down.x_transformed(WHOLE), down.y_transformed(WHOLE));
                    out.push(self.finger(1.0, down.seat_slot(), time));
                }
                TouchEvent::Motion(motion) => {
                    (self.x, self.y) =
                        on_screen(motion.x_transformed(WHOLE), motion.y_transformed(WHOLE));
                    out.push(self.finger(2.0, motion.seat_slot(), time));
                }
                TouchEvent::Up(up) => out.push(self.finger(3.0, up.seat_slot(), time)),
                TouchEvent::Cancel(cancel) => {
                    out.push(self.finger(4.0, cancel.seat_slot(), time));
                }
                _ => {}
            },
            _ => {}
        }
        None
    }
}

/// Whether an event is about a place on a screen.
fn says_where(device: &Device) -> bool {
    matches!(
        device,
        Device::Pointer(PointerEvent::Motion(_) | PointerEvent::MotionAbsolute(_))
            | Device::Touch(TouchEvent::Down(_) | TouchEvent::Motion(_))
    )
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
