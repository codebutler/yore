//! What the keyboards type: the layout is in two places, the display's (which
//! the desktop reads) and the Wayland server's (which programs are sent), and
//! these calls change both. A desktop that is a window of another session has
//! only the second, a login screen only the first.

use std::ffi::{c_int, c_uint};

use serde::Deserialize;
use smithay::input::keyboard::{XkbConfig, xkb};

use super::{display, server};
use crate::skia::bridge::{main_boundary, require};

/// xkb's names (layouts and variants with commas between them) and how a held
/// key repeats. An empty name is `XKB_DEFAULT_*`, or the system's own.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Setup {
    pub model: String,
    pub layout: String,
    pub variant: String,
    pub options: String,
    /// The one of the layouts in use, from 0.
    pub active: c_uint,
    /// Milliseconds before a held key repeats, and how often a second it does
    /// then: 0 for never.
    pub delay: c_uint,
    pub rate: c_uint,
}

impl Setup {
    fn options(&self) -> Option<String> {
        (!self.options.is_empty()).then(|| self.options.clone())
    }

    pub fn keymap(&self, context: &xkb::Context) -> Option<xkb::Keymap> {
        xkb::Keymap::new_from_names(
            context,
            "",
            &self.model,
            &self.layout,
            &self.variant,
            self.options(),
            xkb::COMPILE_NO_FLAGS,
        )
    }

    pub fn config(&self) -> XkbConfig<'_> {
        XkbConfig {
            rules: "",
            model: &self.model,
            layout: &self.layout,
            variant: &self.variant,
            options: self.options(),
        }
    }
}

fn anywhere(found: bool) -> Result<(), String> {
    require(found, "there is no keyboard to set")
}

/// Sets the layouts and the repeat of every keyboard, from `Setup` as JSON.
/// Held keys, Caps Lock and Num Lock stay as they are. Fails, changing
/// nothing, for a layout that there is not.
///
/// # Safety
/// `json` must be valid for `bytes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ys_keyboard_configure(json: *const u8, bytes: usize) -> c_int {
    main_boundary(-1, || {
        require(!json.is_null(), "missing keyboard setup")?;
        let setup: Setup =
            serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, bytes) })
                .map_err(|error| error.to_string())?;
        let keymap = setup
            .keymap(&xkb::Context::new(xkb::CONTEXT_NO_FLAGS))
            .ok_or_else(|| format!("there is no keyboard layout \"{}\"", setup.layout))?;
        let seat = display::set_keyboard(&setup, &keymap);
        let programs = server::set_keyboard(&setup)?;
        anywhere(seat || programs)?;
        Ok(1)
    })
}

/// Takes the layout `index` of those that are set (from 0), or with -1 only
/// asks. Returns the one in use, which a key can have changed too
/// (`grp:alt_shift_toggle`).
#[unsafe(no_mangle)]
pub extern "C" fn ys_keyboard_layout(index: c_int) -> c_int {
    main_boundary(-1, || {
        let index = u32::try_from(index).ok();
        let seat = display::keyboard_layout(index);
        let programs = server::keyboard_layout(index);
        anywhere(seat.is_some() || programs.is_some())?;
        Ok(seat.or(programs).unwrap_or(0) as c_int)
    })
}
