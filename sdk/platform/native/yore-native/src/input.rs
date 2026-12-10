//! Pure SDL3 input value normalization exported over a C ABI.
//!
//! Replaces `sdk/platform/native/skia/native-input-sdl.{cc,h}` and
//! `native-input-codec.h`. These functions normalize pinned SDL 3.4.16 values
//! without retaining any SDL objects or linking the SDL runtime.

// Pinned SDL 3.4.16 mouse button constants (SDL3/SDL_mouse.h).
const SDL_BUTTON_LEFT: u8 = 1;
const SDL_BUTTON_MIDDLE: u8 = 2;
const SDL_BUTTON_RIGHT: u8 = 3;

// Pinned SDL 3.4.16 wheel direction enum (SDL3/SDL_mouse.h).
const SDL_MOUSEWHEEL_NORMAL: u32 = 0;
const SDL_MOUSEWHEEL_FLIPPED: u32 = 1;

// Pinned SDL 3.4.16 keyboard modifier bits (SDL3/SDL_keycode.h).
const SDL_KMOD_LSHIFT: u16 = 0x0001;
const SDL_KMOD_RSHIFT: u16 = 0x0002;
const SDL_KMOD_SHIFT: u16 = SDL_KMOD_LSHIFT | SDL_KMOD_RSHIFT;
const SDL_KMOD_LCTRL: u16 = 0x0040;
const SDL_KMOD_RCTRL: u16 = 0x0080;
const SDL_KMOD_CTRL: u16 = SDL_KMOD_LCTRL | SDL_KMOD_RCTRL;
const SDL_KMOD_LALT: u16 = 0x0100;
const SDL_KMOD_RALT: u16 = 0x0200;
const SDL_KMOD_ALT: u16 = SDL_KMOD_LALT | SDL_KMOD_RALT;
const SDL_KMOD_LGUI: u16 = 0x0400;
const SDL_KMOD_RGUI: u16 = 0x0800;
const SDL_KMOD_GUI: u16 = SDL_KMOD_LGUI | SDL_KMOD_RGUI;
const SDL_KMOD_NUM: u16 = 0x1000;
const SDL_KMOD_CAPS: u16 = 0x2000;
const SDL_KMOD_MODE: u16 = 0x4000;
const SDL_KMOD_SCROLL: u16 = 0x8000;
const SDL_KMOD_KNOWN: u16 = SDL_KMOD_SHIFT
    | SDL_KMOD_CTRL
    | SDL_KMOD_ALT
    | SDL_KMOD_GUI
    | SDL_KMOD_NUM
    | SDL_KMOD_CAPS
    | SDL_KMOD_MODE
    | SDL_KMOD_SCROLL;

// Semantic modifier bitmask expected by native-input-decoder.ts.
const MODIFIER_SHIFT: u32 = 1 << 0;
const MODIFIER_ALT: u32 = 1 << 1;
const MODIFIER_CONTROL: u32 = 1 << 2;
const MODIFIER_META: u32 = 1 << 3;
const MODIFIER_CAPS_LOCK: u32 = 1 << 4;
const MODIFIER_NUM_LOCK: u32 = 1 << 5;
const MODIFIER_MODE: u32 = 1 << 6;
const MODIFIER_SCROLL_LOCK: u32 = 1 << 7;

// Semantic key locations matching DOM KeyboardEvent.location.
const KEY_LOCATION_STANDARD: u16 = 0;
const KEY_LOCATION_LEFT: u16 = 1;
const KEY_LOCATION_RIGHT: u16 = 2;
const KEY_LOCATION_NUMPAD: u16 = 3;

// Pinned SDL 3.4.16 scancode ranges (SDL3/SDL_scancode.h).
const SDL_SCANCODE_KP_DIVIDE: u32 = 84;
const SDL_SCANCODE_KP_PERIOD: u32 = 99;
const SDL_SCANCODE_KP_EQUALS: u32 = 103;
const SDL_SCANCODE_KP_COMMA: u32 = 133;
const SDL_SCANCODE_KP_EQUALSAS400: u32 = 134;
const SDL_SCANCODE_KP_00: u32 = 176;
const SDL_SCANCODE_KP_HEXADECIMAL: u32 = 221;
const SDL_SCANCODE_LCTRL: u32 = 224;
const SDL_SCANCODE_LSHIFT: u32 = 225;
const SDL_SCANCODE_LALT: u32 = 226;
const SDL_SCANCODE_LGUI: u32 = 227;
const SDL_SCANCODE_RCTRL: u32 = 228;
const SDL_SCANCODE_RSHIFT: u32 = 229;
const SDL_SCANCODE_RALT: u32 = 230;
const SDL_SCANCODE_RGUI: u32 = 231;

const PINCH_DELTA_RATE: f64 = 100.0;
const MAX_PINCH_DELTA_Y: f64 = 16.0 * 1024.0 * 1024.0;

pub fn normalize_sdl_mouse_button(button: u8) -> Option<u16> {
    if !(SDL_BUTTON_LEFT..=32).contains(&button) {
        return None;
    }
    Some(match button {
        SDL_BUTTON_LEFT => 0,
        SDL_BUTTON_MIDDLE => 1,
        SDL_BUTTON_RIGHT => 2,
        _ => u16::from(button - 1),
    })
}

pub fn normalize_sdl_mouse_buttons(buttons: u32) -> Option<u32> {
    let mut normalized = 0u32;
    for button in SDL_BUTTON_LEFT..=32 {
        let mask = 1u32 << (button - 1);
        if (buttons & mask) == 0 {
            continue;
        }
        let semantic = normalize_sdl_mouse_button(button)?;
        if semantic >= 32 {
            return None;
        }
        // MouseEvent.buttons uses left=1, right=2, middle=4 even though the
        // renderer's button identities are left=0, middle=1, right=2.
        if semantic == 1 {
            normalized |= 4;
        } else if semantic == 2 {
            normalized |= 2;
        } else {
            normalized |= 1u32 << semantic;
        }
    }
    Some(normalized)
}

pub fn normalize_sdl_modifiers(modifiers: u16) -> Option<u32> {
    if (modifiers & !SDL_KMOD_KNOWN) != 0 {
        return None;
    }
    let mut result = 0u32;
    if (modifiers & SDL_KMOD_SHIFT) != 0 {
        result |= MODIFIER_SHIFT;
    }
    if (modifiers & SDL_KMOD_ALT) != 0 {
        result |= MODIFIER_ALT;
    }
    if (modifiers & SDL_KMOD_CTRL) != 0 {
        result |= MODIFIER_CONTROL;
    }
    if (modifiers & SDL_KMOD_GUI) != 0 {
        result |= MODIFIER_META;
    }
    if (modifiers & SDL_KMOD_CAPS) != 0 {
        result |= MODIFIER_CAPS_LOCK;
    }
    if (modifiers & SDL_KMOD_NUM) != 0 {
        result |= MODIFIER_NUM_LOCK;
    }
    if (modifiers & SDL_KMOD_MODE) != 0 {
        result |= MODIFIER_MODE;
    }
    if (modifiers & SDL_KMOD_SCROLL) != 0 {
        result |= MODIFIER_SCROLL_LOCK;
    }
    Some(result)
}

pub fn sdl_key_location(scancode: u32) -> u16 {
    match scancode {
        SDL_SCANCODE_LCTRL | SDL_SCANCODE_LSHIFT | SDL_SCANCODE_LALT | SDL_SCANCODE_LGUI => {
            KEY_LOCATION_LEFT
        }
        SDL_SCANCODE_RCTRL | SDL_SCANCODE_RSHIFT | SDL_SCANCODE_RALT | SDL_SCANCODE_RGUI => {
            KEY_LOCATION_RIGHT
        }
        // SDL 3.4.16 interleaves standard, international, and editing scancodes
        // between its common and advanced keypad blocks. Keep these exact pinned
        // runs separate; a contiguous KP_DIVIDE..=KP_HEXADECIMAL range would
        // mislabel values including Application and F13..F24 as numpad. NumLock
        // is deliberately Standard to match the admitted private mapper contract.
        SDL_SCANCODE_KP_DIVIDE..=SDL_SCANCODE_KP_PERIOD
        | SDL_SCANCODE_KP_EQUALS
        | SDL_SCANCODE_KP_COMMA..=SDL_SCANCODE_KP_EQUALSAS400
        | SDL_SCANCODE_KP_00..=SDL_SCANCODE_KP_HEXADECIMAL => KEY_LOCATION_NUMPAD,
        _ => KEY_LOCATION_STANDARD,
    }
}

pub fn normalize_sdl_wheel(direction: u32, x: f64, y: f64) -> Option<(f64, f64)> {
    if !x.is_finite()
        || !y.is_finite()
        || (direction != SDL_MOUSEWHEEL_NORMAL && direction != SDL_MOUSEWHEEL_FLIPPED)
    {
        return None;
    }
    let factor = if direction == SDL_MOUSEWHEEL_FLIPPED {
        -1.0
    } else {
        1.0
    };
    let nx = x * factor;
    let ny = y * factor;
    if nx.is_finite() && ny.is_finite() {
        Some((nx, ny))
    } else {
        None
    }
}

pub fn normalize_sdl_pinch(scale: f64) -> Option<f64> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let mut delta_y = -PINCH_DELTA_RATE * scale.ln();
    if delta_y == 0.0 {
        delta_y = 0.0;
    }
    if !delta_y.is_finite() || delta_y.abs() > MAX_PINCH_DELTA_Y {
        return None;
    }
    Some(delta_y)
}

/// # Safety
/// If non-null, `semantic_button` must be valid for writes of `u16`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_input_normalize_sdl_mouse_button(
    button: u8,
    semantic_button: *mut u16,
) -> bool {
    std::panic::catch_unwind(|| {
        if semantic_button.is_null() {
            return false;
        }
        match normalize_sdl_mouse_button(button) {
            Some(value) => {
                unsafe { *semantic_button = value };
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

/// # Safety
/// If non-null, `semantic_buttons` must be valid for writes of `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_input_normalize_sdl_mouse_buttons(
    buttons: u32,
    semantic_buttons: *mut u32,
) -> bool {
    std::panic::catch_unwind(|| {
        if semantic_buttons.is_null() {
            return false;
        }
        match normalize_sdl_mouse_buttons(buttons) {
            Some(value) => {
                unsafe { *semantic_buttons = value };
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

/// # Safety
/// If non-null, `semantic_modifiers` must be valid for writes of `u32`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_input_normalize_sdl_modifiers(
    modifiers: u16,
    semantic_modifiers: *mut u32,
) -> bool {
    std::panic::catch_unwind(|| {
        if semantic_modifiers.is_null() {
            return false;
        }
        match normalize_sdl_modifiers(modifiers) {
            Some(value) => {
                unsafe { *semantic_modifiers = value };
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn yore_input_sdl_key_location(scancode: u32) -> u16 {
    std::panic::catch_unwind(|| sdl_key_location(scancode)).unwrap_or(KEY_LOCATION_STANDARD)
}

/// # Safety
/// If non-null, `normalized_x` and `normalized_y` must be valid for writes of `f64`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_input_normalize_sdl_wheel(
    direction: u32,
    x: f64,
    y: f64,
    normalized_x: *mut f64,
    normalized_y: *mut f64,
) -> bool {
    std::panic::catch_unwind(|| {
        if normalized_x.is_null() || normalized_y.is_null() {
            return false;
        }
        match normalize_sdl_wheel(direction, x, y) {
            Some((nx, ny)) => {
                unsafe {
                    *normalized_x = nx;
                    *normalized_y = ny;
                }
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

/// # Safety
/// If non-null, `normalized_delta_y` must be valid for writes of `f64`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn yore_input_normalize_sdl_pinch(
    scale: f64,
    normalized_delta_y: *mut f64,
) -> bool {
    std::panic::catch_unwind(|| {
        if normalized_delta_y.is_null() {
            return false;
        }
        match normalize_sdl_pinch(scale) {
            Some(delta_y) => {
                unsafe { *normalized_delta_y = delta_y };
                true
            }
            None => false,
        }
    })
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mouse_buttons_map_and_validate() {
        let mut out = 99u16;
        unsafe {
            assert!(!yore_input_normalize_sdl_mouse_button(0, &mut out));
            assert!(!yore_input_normalize_sdl_mouse_button(33, &mut out));
            assert!(!yore_input_normalize_sdl_mouse_button(
                1,
                std::ptr::null_mut()
            ));

            assert!(yore_input_normalize_sdl_mouse_button(1, &mut out));
            assert_eq!(out, 0);
            assert!(yore_input_normalize_sdl_mouse_button(2, &mut out));
            assert_eq!(out, 1);
            assert!(yore_input_normalize_sdl_mouse_button(3, &mut out));
            assert_eq!(out, 2);
            assert!(yore_input_normalize_sdl_mouse_button(4, &mut out));
            assert_eq!(out, 3);
            assert!(yore_input_normalize_sdl_mouse_button(32, &mut out));
            assert_eq!(out, 31);

            let mut mask = 0u32;
            // Left (bit 0) -> 1, Middle (bit 1) -> 4, Right (bit 2) -> 2, X1 (bit 3) -> 8
            assert!(yore_input_normalize_sdl_mouse_buttons(1 << 0, &mut mask));
            assert_eq!(mask, 1);
            assert!(yore_input_normalize_sdl_mouse_buttons(1 << 1, &mut mask));
            assert_eq!(mask, 4);
            assert!(yore_input_normalize_sdl_mouse_buttons(1 << 2, &mut mask));
            assert_eq!(mask, 2);
            assert!(yore_input_normalize_sdl_mouse_buttons(
                (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3),
                &mut mask
            ));
            assert_eq!(mask, 1 | 4 | 2 | 8);
        }
    }

    #[test]
    fn modifiers_map_and_reject_unknown_bits() {
        let mut out = 0u32;
        unsafe {
            assert!(yore_input_normalize_sdl_modifiers(0, &mut out));
            assert_eq!(out, 0);

            let all_known = SDL_KMOD_LSHIFT
                | SDL_KMOD_RALT
                | SDL_KMOD_LCTRL
                | SDL_KMOD_RGUI
                | SDL_KMOD_CAPS
                | SDL_KMOD_NUM
                | SDL_KMOD_MODE
                | SDL_KMOD_SCROLL;
            assert!(yore_input_normalize_sdl_modifiers(all_known, &mut out));
            assert_eq!(out, 0xff);

            // SDL_KMOD_LEVEL5 (0x0004) and reserved bits must be rejected.
            assert!(!yore_input_normalize_sdl_modifiers(0x0004, &mut out));
            assert!(!yore_input_normalize_sdl_modifiers(0x0008, &mut out));
            assert!(!yore_input_normalize_sdl_modifiers(
                SDL_KMOD_LSHIFT | 0x0010,
                &mut out
            ));
            assert!(!yore_input_normalize_sdl_modifiers(0, std::ptr::null_mut()));
        }
    }

    #[test]
    fn key_locations_match_pinned_sdl_scancodes() {
        for sc in [224, 225, 226, 227] {
            assert_eq!(yore_input_sdl_key_location(sc), KEY_LOCATION_LEFT);
        }
        for sc in [228, 229, 230, 231] {
            assert_eq!(yore_input_sdl_key_location(sc), KEY_LOCATION_RIGHT);
        }
        // NumLock (83), Application (101), F13..F24 (104..=115), regular A (4) -> Standard
        for sc in [0, 4, 83, 100, 101, 102, 104, 115, 132, 135, 175, 222, 511] {
            assert_eq!(
                yore_input_sdl_key_location(sc),
                KEY_LOCATION_STANDARD,
                "scancode {sc}"
            );
        }
        // Pinned keypad runs -> Numpad
        for sc in [84, 90, 99, 103, 133, 134, 176, 200, 221] {
            assert_eq!(
                yore_input_sdl_key_location(sc),
                KEY_LOCATION_NUMPAD,
                "scancode {sc}"
            );
        }
    }

    #[test]
    fn wheel_and_pinch_normalize_and_validate() {
        let (mut nx, mut ny) = (0.0, 0.0);
        unsafe {
            assert!(yore_input_normalize_sdl_wheel(
                SDL_MOUSEWHEEL_NORMAL,
                1.5,
                -2.5,
                &mut nx,
                &mut ny
            ));
            assert_eq!((nx, ny), (1.5, -2.5));
            assert!(yore_input_normalize_sdl_wheel(
                SDL_MOUSEWHEEL_FLIPPED,
                1.5,
                -2.5,
                &mut nx,
                &mut ny
            ));
            assert_eq!((nx, ny), (-1.5, 2.5));
            assert!(!yore_input_normalize_sdl_wheel(
                2, 1.0, 1.0, &mut nx, &mut ny
            ));
            assert!(!yore_input_normalize_sdl_wheel(
                SDL_MOUSEWHEEL_NORMAL,
                f64::NAN,
                0.0,
                &mut nx,
                &mut ny
            ));
            assert!(!yore_input_normalize_sdl_wheel(
                SDL_MOUSEWHEEL_NORMAL,
                0.0,
                f64::INFINITY,
                &mut nx,
                &mut ny
            ));

            let mut delta = 0.0;
            assert!(yore_input_normalize_sdl_pinch(1.0, &mut delta));
            assert_eq!(delta.to_bits(), 0.0f64.to_bits()); // must be +0.0, never -0.0
            assert!(yore_input_normalize_sdl_pinch(
                std::f64::consts::E,
                &mut delta
            ));
            assert!((delta - -100.0).abs() < 1e-12);
            assert!(!yore_input_normalize_sdl_pinch(0.0, &mut delta));
            assert!(!yore_input_normalize_sdl_pinch(-1.0, &mut delta));
            assert!(!yore_input_normalize_sdl_pinch(f64::NAN, &mut delta));
            assert!(!yore_input_normalize_sdl_pinch(f64::INFINITY, &mut delta));
            assert!(!yore_input_normalize_sdl_pinch(1.0, std::ptr::null_mut()));
        }
    }
}
