//! How the seat's mice and touchpads behave, as the user set them: libinput
//! does it, for the devices there are and each one that comes.

use serde::Deserialize;
use smithay::reexports::input::Device;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct Pointing {
    /// From -1, the slowest, to 1.
    pub speed: f64,
    /// The page follows the fingers, not the wheel.
    pub natural: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Setup {
    pub mouse: Pointing,
    pub touchpad: Pointing,
    /// The main button is the right one.
    pub left_handed: bool,
    /// A touchpad clicks when it is tapped.
    pub tap: bool,
    /// A touchpad is still while a key is typed.
    pub pause_while_typing: bool,
}

impl Default for Setup {
    fn default() -> Self {
        Self {
            mouse: Pointing::default(),
            touchpad: Pointing::default(),
            left_handed: false,
            tap: true,
            pause_while_typing: true,
        }
    }
}

/// What is set of a device, once it is known what it can do.
#[derive(Debug, Default, PartialEq)]
struct Wanted {
    speed: Option<f64>,
    natural: Option<bool>,
    left_handed: Option<bool>,
    tap: Option<bool>,
    pause_while_typing: Option<bool>,
}

/// What a device can be told.
#[derive(Clone, Copy)]
struct Able {
    touchpad: bool,
    speed: bool,
    natural: bool,
    left_handed: bool,
    pause_while_typing: bool,
}

impl Setup {
    fn of(&self, able: Able) -> Wanted {
        let its = if able.touchpad {
            self.touchpad
        } else {
            self.mouse
        };
        Wanted {
            speed: able.speed.then(|| its.speed.clamp(-1.0, 1.0)),
            natural: able.natural.then_some(its.natural),
            left_handed: able.left_handed.then_some(self.left_handed),
            tap: able.touchpad.then_some(self.tap),
            pause_while_typing: able.pause_while_typing.then_some(self.pause_while_typing),
        }
    }
}

/// The devices that are there, and what they are told.
#[derive(Default)]
pub struct Devices {
    setup: Setup,
    all: Vec<Device>,
}

impl Devices {
    pub fn added(&mut self, mut device: Device) {
        apply(&mut device, &self.setup);
        self.all.push(device);
    }

    pub fn removed(&mut self, device: &Device) {
        self.all.retain(|each| each != device);
    }

    pub fn set(&mut self, setup: Setup) {
        self.setup = setup;
        for device in &mut self.all {
            apply(device, &setup);
        }
    }
}

fn apply(device: &mut Device, setup: &Setup) {
    let able = Able {
        touchpad: device.config_tap_finger_count() > 0,
        speed: device.config_accel_is_available(),
        natural: device.config_scroll_has_natural_scroll(),
        left_handed: device.config_left_handed_is_available(),
        pause_while_typing: device.config_dwt_is_available(),
    };
    let wanted = setup.of(able);
    let mut refused = Vec::new();
    let mut said = |what: &str, done: Result<(), _>| {
        if let Err(error) = done {
            refused.push(format!("{what}: {error:?}"));
        }
    };
    if let Some(speed) = wanted.speed {
        said("speed", device.config_accel_set_speed(speed));
    }
    if let Some(on) = wanted.natural {
        said(
            "scrolling",
            device.config_scroll_set_natural_scroll_enabled(on),
        );
    }
    if let Some(on) = wanted.left_handed {
        said("left hand", device.config_left_handed_set(on));
    }
    if let Some(on) = wanted.tap {
        said("tapping", device.config_tap_set_enabled(on));
        said("tap and drag", device.config_tap_set_drag_enabled(on));
    }
    if let Some(on) = wanted.pause_while_typing {
        said("typing", device.config_dwt_set_enabled(on));
    }
    if !refused.is_empty() {
        eprintln!("[display] {}: {}", device.name(), refused.join(", "));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_device_is_told_what_is_for_it() {
        let setup: Setup = serde_json::from_str(
            r#"{ "mouse": { "speed": 4 }, "touchpad": { "speed": -0.5, "natural": true },
                 "leftHanded": true, "tap": false }"#,
        )
        .unwrap();
        let mouse = Able {
            touchpad: false,
            speed: true,
            natural: true,
            left_handed: true,
            pause_while_typing: false,
        };
        assert_eq!(
            setup.of(mouse),
            Wanted {
                speed: Some(1.0),
                natural: Some(false),
                left_handed: Some(true),
                ..Default::default()
            }
        );
        let touchpad = Able {
            touchpad: true,
            pause_while_typing: true,
            ..mouse
        };
        assert_eq!(
            setup.of(touchpad),
            Wanted {
                speed: Some(-0.5),
                natural: Some(true),
                left_handed: Some(true),
                tap: Some(false),
                pause_while_typing: Some(true),
            }
        );
        // A keyboard is told nothing.
        let keyboard = Able {
            touchpad: false,
            speed: false,
            natural: false,
            left_handed: false,
            pause_while_typing: false,
        };
        assert_eq!(setup.of(keyboard), Wanted::default());
    }
}
