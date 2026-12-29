//! What comes over Bluetooth and nobody has said yes to: anything in the room
//! can call itself headphones and then type. Nothing it does is heard, but for
//! the digits it types, which only tell the desktop that the user has it in
//! hand (`shell/platforms/linux-desktop/strangers.ts`).

use std::collections::BTreeSet;
use std::path::Path;

use serde::Deserialize;
use smithay::reexports::input::event::EventTrait;
use smithay::reexports::input::event::keyboard::{KeyState, KeyboardEvent, KeyboardEventTrait};
use smithay::reexports::input::{Device, Event};

const BLUETOOTH: u16 = 5;

/// What the buttons of headphones say through BlueZ, which makes up a device
/// with no address for them: sound, and nothing that could answer a question.
const MEDIA: [u32; 12] = [
    113, 114, 115, // mute, volume
    163, 164, 165, 166, // next, play or pause, previous, stop
    168, 200, 201, 207, 208, // rewind, play, pause, play, fast forward
];

#[derive(Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct LetIn {
    /// Addresses, as `AA:BB:CC:DD:EE:FF`. None: everything is let in, as long
    /// as nobody has made a list.
    pub addresses: Option<BTreeSet<String>>,
}

/// What an event of a device is to the desktop.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    Heard,
    Dropped,
    /// A stranger typed this digit.
    Typed(u32),
}

struct Known {
    device: Device,
    address: String,
    name: String,
}

/// The devices of Bluetooth that are there.
#[derive(Default)]
pub struct Strangers {
    /// None until somebody has said: the devices are read from when they are
    /// opened, which is before that, and nothing of Bluetooth's is heard then.
    let_in: Option<LetIn>,
    all: Vec<Known>,
}

/// Something about a stranger, told as an event's text: address and name, a
/// line each.
#[derive(Clone, Debug, PartialEq)]
pub struct News {
    pub about: String,
    pub what: What,
    /// A mouse has none.
    pub has_digits: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum What {
    Came = 0,
    Left = 1,
    Typed = 2,
}

fn address(text: &str) -> String {
    let text = text.trim().to_ascii_uppercase();
    let is_one = text.len() == 17
        && text.split(':').count() == 6
        && text
            .split(':')
            .all(|part| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if is_one { text } else { String::new() }
}

/// The address of an event node (`event5`) that comes over Bluetooth, "" where
/// it has none.
fn bluetooth(class: &Path, node: &str) -> Option<String> {
    let of = class.join(node).join("device");
    let bus = std::fs::read_to_string(of.join("id/bustype")).ok()?;
    if u16::from_str_radix(bus.trim(), 16) != Ok(BLUETOOTH) {
        return None;
    }
    Some(address(
        &std::fs::read_to_string(of.join("uniq")).unwrap_or_default(),
    ))
}

/// The digit of a key, on the row and on the keypad.
fn digit(key: u32) -> Option<u32> {
    Some(match key {
        2..=10 => key - 1,
        11 | 82 => 0,
        71..=73 => key - 64,
        75..=77 => key - 71,
        79..=81 => key - 78,
        _ => return None,
    })
}

impl LetIn {
    fn has(&self, address: &str) -> bool {
        self.addresses
            .as_ref()
            .is_none_or(|all| !address.is_empty() && all.contains(address))
    }

    /// `key` is a key and whether it goes down, for a key's event.
    fn judge(&self, address: &str, key: Option<(u32, bool)>) -> Verdict {
        if self.has(address) {
            return Verdict::Heard;
        }
        match key {
            Some((key, _)) if address.is_empty() && MEDIA.contains(&key) => Verdict::Heard,
            Some((key, true)) if !address.is_empty() => {
                digit(key).map_or(Verdict::Dropped, Verdict::Typed)
            }
            _ => Verdict::Dropped,
        }
    }
}

fn news(known: &Known, what: What) -> News {
    // A name is its maker's to choose.
    let name = known.name.replace(char::is_control, " ");
    News {
        about: format!("{}\n{name}", known.address),
        what,
        has_digits: known.device.keyboard_has_key(2).unwrap_or(false),
    }
}

impl Strangers {
    pub fn added(&mut self, device: Device) -> Option<News> {
        let address = bluetooth(Path::new("/sys/class/input"), device.sysname())?;
        let known = Known {
            name: device.name().to_owned(),
            device,
            address,
        };
        if known.address.is_empty() {
            eprintln!(
                "[display] {}: Bluetooth's, with no address: only its media keys are heard",
                known.name.escape_debug()
            );
        }
        let news = self.is_stranger(&known).then(|| news(&known, What::Came));
        self.all.push(known);
        news
    }

    pub fn removed(&mut self, device: &Device) -> Option<News> {
        let at = self.all.iter().position(|each| each.device == *device)?;
        let known = self.all.remove(at);
        // Another part of it may still be there.
        (self.is_stranger(&known) && !self.all.iter().any(|each| each.address == known.address))
            .then(|| news(&known, What::Left))
    }

    /// One that has no address cannot be let in, and says nothing but media
    /// keys. Of nobody is it known before there was a list.
    fn is_stranger(&self, known: &Known) -> bool {
        let let_in = self.let_in.as_ref();
        !known.address.is_empty() && let_in.is_some_and(|all| !all.has(&known.address))
    }

    /// Whether an event is heard; what a digit tells comes with it.
    pub fn hears(&self, event: &Event) -> (bool, Option<(News, u32)>) {
        if self.all.is_empty() || matches!(event, Event::Device(_)) {
            return (true, None);
        }
        let device = event.device();
        let Some(known) = self.all.iter().find(|each| each.device == device) else {
            return (true, None);
        };
        let key = match event {
            Event::Keyboard(KeyboardEvent::Key(key)) => {
                Some((key.key(), key.key_state() == KeyState::Pressed))
            }
            _ => None,
        };
        let Some(let_in) = &self.let_in else {
            return (false, None);
        };
        match let_in.judge(&known.address, key) {
            Verdict::Heard => (true, None),
            Verdict::Dropped => (false, None),
            Verdict::Typed(digit) => (false, Some((news(known, What::Typed), digit))),
        }
    }

    /// Takes another list. The strangers there are now, and whether one that
    /// was heard is one of them: what it holds down is to be let go.
    pub fn set(&mut self, let_in: LetIn) -> (Vec<News>, bool) {
        let first = self.let_in.is_none();
        let before: Vec<bool> = self.all.iter().map(|each| self.is_stranger(each)).collect();
        self.let_in = Some(LetIn {
            addresses: let_in
                .addresses
                .map(|all| all.iter().map(|each| address(each)).collect()),
        });
        let mut out: Vec<News> = Vec::new();
        let mut lost = false;
        for (known, was) in self.all.iter().zip(before) {
            let is = self.is_stranger(known);
            lost |= is && !was && !first;
            if is != was {
                let what = if is { What::Came } else { What::Left };
                let one = news(known, what);
                if !out.contains(&one) {
                    out.push(one);
                }
            }
        }
        (out, lost)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINE: &str = "38:18:4C:AA:BB:CC";
    const THEIRS: &str = "11:22:33:44:55:66";

    #[test]
    fn a_stranger_is_not_heard() {
        let list: LetIn = serde_json::from_str(&format!(r#"{{"addresses":["{MINE}"]}}"#)).unwrap();
        for key in [Some((28, true)), Some((15, false)), None] {
            assert_eq!(list.judge(MINE, key), Verdict::Heard);
            assert_eq!(list.judge(THEIRS, key), Verdict::Dropped);
        }
        // Media keys of its own are no exception.
        assert_eq!(list.judge(THEIRS, Some((164, true))), Verdict::Dropped);
        // Digits show that it is in the user's hand: once, as they go down.
        assert_eq!(list.judge(THEIRS, Some((11, true))), Verdict::Typed(0));
        assert_eq!(list.judge(THEIRS, Some((10, true))), Verdict::Typed(9));
        assert_eq!(list.judge(THEIRS, Some((76, true))), Verdict::Typed(5));
        assert_eq!(list.judge(THEIRS, Some((10, false))), Verdict::Dropped);
        // The buttons of headphones, which BlueZ passes on: play, but no Enter
        // and no digit.
        assert_eq!(list.judge("", Some((200, true))), Verdict::Heard);
        assert_eq!(list.judge("", Some((28, true))), Verdict::Dropped);
        assert_eq!(list.judge("", Some((2, true))), Verdict::Dropped);
        // With no list yet everything is as it was.
        let none: LetIn = serde_json::from_str(r#"{"addresses":null}"#).unwrap();
        assert_eq!(none.judge(THEIRS, Some((28, true))), Verdict::Heard);
    }

    #[test]
    fn what_comes_over_bluetooth_is_known_by_its_bus() {
        let class = std::env::temp_dir().join(format!("yore-strangers-{}", std::process::id()));
        let make = |node: &str, bus: &str, uniq: Option<&str>| {
            let of = class.join(node).join("device/id");
            std::fs::create_dir_all(&of).unwrap();
            std::fs::write(of.join("bustype"), bus).unwrap();
            if let Some(uniq) = uniq {
                std::fs::write(of.join("../uniq"), uniq).unwrap();
            }
        };
        make("event0", "0003\n", Some("38:18:4c:aa:bb:cc\n"));
        make("event1", "0005\n", Some("38:18:4c:aa:bb:cc\n"));
        make("event2", "0005\n", Some("serial 7\n"));
        make("event3", "0005\n", None);
        assert_eq!(bluetooth(&class, "event0"), None);
        assert_eq!(bluetooth(&class, "event1"), Some(MINE.into()));
        assert_eq!(bluetooth(&class, "event2"), Some(String::new()));
        assert_eq!(bluetooth(&class, "event3"), Some(String::new()));
        assert_eq!(bluetooth(&class, "event4"), None);
        std::fs::remove_dir_all(&class).unwrap();
    }
}
