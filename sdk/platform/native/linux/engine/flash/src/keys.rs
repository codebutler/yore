//! A key as Ruffle names it, from its USB usage number and what it types.

use crate::engine::{CONTROL, SHIFT};
use ruffle_core::events::{
    KeyDescriptor, KeyLocation, LogicalKey, NamedKey, PhysicalKey, TextControlCode,
};

pub fn key(usage: u32, character: u32) -> KeyDescriptor {
    let (physical_key, named, key_location) = describe(usage);
    let logical_key = match (named, char::from_u32(character)) {
        (Some(named), _) => LogicalKey::Named(named),
        (None, Some(typed)) if character != 0 => LogicalKey::Character(typed),
        _ => LogicalKey::Unknown,
    };
    KeyDescriptor {
        physical_key,
        logical_key,
        key_location,
    }
}

const LETTERS: [PhysicalKey; 26] = {
    use PhysicalKey::*;
    [
        KeyA, KeyB, KeyC, KeyD, KeyE, KeyF, KeyG, KeyH, KeyI, KeyJ, KeyK, KeyL, KeyM, KeyN, KeyO,
        KeyP, KeyQ, KeyR, KeyS, KeyT, KeyU, KeyV, KeyW, KeyX, KeyY, KeyZ,
    ]
};
const DIGITS: [PhysicalKey; 10] = {
    use PhysicalKey::*;
    [
        Digit1, Digit2, Digit3, Digit4, Digit5, Digit6, Digit7, Digit8, Digit9, Digit0,
    ]
};
const FUNCTIONS: [(PhysicalKey, NamedKey); 12] = [
    (PhysicalKey::F1, NamedKey::F1),
    (PhysicalKey::F2, NamedKey::F2),
    (PhysicalKey::F3, NamedKey::F3),
    (PhysicalKey::F4, NamedKey::F4),
    (PhysicalKey::F5, NamedKey::F5),
    (PhysicalKey::F6, NamedKey::F6),
    (PhysicalKey::F7, NamedKey::F7),
    (PhysicalKey::F8, NamedKey::F8),
    (PhysicalKey::F9, NamedKey::F9),
    (PhysicalKey::F10, NamedKey::F10),
    (PhysicalKey::F11, NamedKey::F11),
    (PhysicalKey::F12, NamedKey::F12),
];
const NUMPAD: [PhysicalKey; 10] = {
    use PhysicalKey::*;
    [
        Numpad1, Numpad2, Numpad3, Numpad4, Numpad5, Numpad6, Numpad7, Numpad8, Numpad9, Numpad0,
    ]
};

fn describe(usage: u32) -> (PhysicalKey, Option<NamedKey>, KeyLocation) {
    use KeyLocation::{Left, Numpad, Right, Standard};
    use PhysicalKey as P;
    let typed = |key| (key, None, Standard);
    let named = |key, name| (key, Some(name), Standard);
    match usage {
        4..=29 => typed(LETTERS[usage as usize - 4]),
        30..=39 => typed(DIGITS[usage as usize - 30]),
        40 => named(P::Enter, NamedKey::Enter),
        41 => named(P::Escape, NamedKey::Escape),
        42 => named(P::Backspace, NamedKey::Backspace),
        43 => named(P::Tab, NamedKey::Tab),
        44 => typed(P::Space),
        45 => typed(P::Minus),
        46 => typed(P::Equal),
        47 => typed(P::BracketLeft),
        48 => typed(P::BracketRight),
        49 | 50 => typed(P::Backslash),
        51 => typed(P::Semicolon),
        52 => typed(P::Quote),
        53 => typed(P::Backquote),
        54 => typed(P::Comma),
        55 => typed(P::Period),
        56 => typed(P::Slash),
        57 => named(P::CapsLock, NamedKey::CapsLock),
        58..=69 => {
            let (key, name) = FUNCTIONS[usage as usize - 58];
            named(key, name)
        }
        70 => named(P::PrintScreen, NamedKey::PrintScreen),
        71 => named(P::ScrollLock, NamedKey::ScrollLock),
        72 => named(P::Pause, NamedKey::Pause),
        73 => named(P::Insert, NamedKey::Insert),
        74 => named(P::Home, NamedKey::Home),
        75 => named(P::PageUp, NamedKey::PageUp),
        76 => named(P::Delete, NamedKey::Delete),
        77 => named(P::End, NamedKey::End),
        78 => named(P::PageDown, NamedKey::PageDown),
        79 => named(P::ArrowRight, NamedKey::ArrowRight),
        80 => named(P::ArrowLeft, NamedKey::ArrowLeft),
        81 => named(P::ArrowDown, NamedKey::ArrowDown),
        82 => named(P::ArrowUp, NamedKey::ArrowUp),
        83 => (P::NumLock, Some(NamedKey::NumLock), Numpad),
        84 => (P::NumpadDivide, None, Numpad),
        85 => (P::NumpadMultiply, None, Numpad),
        86 => (P::NumpadSubtract, None, Numpad),
        87 => (P::NumpadAdd, None, Numpad),
        88 => (P::NumpadEnter, Some(NamedKey::Enter), Numpad),
        89..=98 => (NUMPAD[usage as usize - 89], None, Numpad),
        99 => (P::NumpadDecimal, None, Numpad),
        100 => typed(P::IntlBackslash),
        101 => named(P::ContextMenu, NamedKey::ContextMenu),
        224 => (P::ControlLeft, Some(NamedKey::Control), Left),
        225 => (P::ShiftLeft, Some(NamedKey::Shift), Left),
        226 => (P::AltLeft, Some(NamedKey::Alt), Left),
        227 => (P::SuperLeft, Some(NamedKey::Super), Left),
        228 => (P::ControlRight, Some(NamedKey::Control), Right),
        229 => (P::ShiftRight, Some(NamedKey::Shift), Right),
        230 => (P::AltRight, Some(NamedKey::Alt), Right),
        231 => (P::SuperRight, Some(NamedKey::Super), Right),
        _ => (P::Unknown, None, Standard),
    }
}

/// What a key does in a text field, where it does more than type.
pub fn text_control(usage: u32, character: u32, modifiers: u32) -> Option<TextControlCode> {
    use TextControlCode::*;
    let control = modifiers & CONTROL != 0;
    let shift = modifiers & SHIFT != 0;
    let by = |plain, extended, wide, wide_extended| match (control, shift) {
        (false, false) => plain,
        (false, true) => extended,
        (true, false) => wide,
        (true, true) => wide_extended,
    };
    match usage {
        40 | 88 => Some(Enter),
        42 => Some(if control { BackspaceWord } else { Backspace }),
        76 => Some(if control { DeleteWord } else { Delete }),
        80 => Some(by(MoveLeft, SelectLeft, MoveLeftWord, SelectLeftWord)),
        79 => Some(by(MoveRight, SelectRight, MoveRightWord, SelectRightWord)),
        74 => Some(by(
            MoveLeftLine,
            SelectLeftLine,
            MoveLeftDocument,
            SelectLeftDocument,
        )),
        77 => Some(by(
            MoveRightLine,
            SelectRightLine,
            MoveRightDocument,
            SelectRightDocument,
        )),
        _ if control => match char::from_u32(character)?.to_ascii_lowercase() {
            'a' => Some(SelectAll),
            'c' => Some(Copy),
            'v' => Some(Paste),
            'x' => Some(Cut),
            _ => None,
        },
        _ => None,
    }
}
