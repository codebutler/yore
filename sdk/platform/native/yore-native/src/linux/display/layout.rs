//! Where the screens are in the desktop, and what the user chose for them.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::turn::Turn;

/// What the user chose for one screen, by its connector's name; what is left
/// out is the desktop's choice.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Choice {
    pub enabled: Option<bool>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// In millihertz.
    pub refresh: Option<u32>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub scale: Option<f64>,
    /// How far the picture is turned on the screen, clockwise, in degrees.
    pub rotation: Option<u32>,
    /// Variable refresh rate.
    pub vrr: Option<bool>,
    /// The first of the screens: the taskbar is on it.
    pub main: Option<bool>,
}

pub type Choices = HashMap<String, Choice>;

/// A screen as the desktop lays it out.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale: f64,
    /// How its picture is turned on it: the rest is of the upright one.
    pub turn: Turn,
}

/// A screen to lay out.
#[derive(Clone, Copy)]
pub struct Panel {
    pub pixels: (u32, u32),
    pub scale: f64,
    pub turn: Turn,
    /// Where the user put it.
    pub at: Option<(i32, i32)>,
}

pub const MIN_SCALE: f64 = 0.5;
pub const MAX_SCALE: f64 = 4.0;

/// The scale for a screen nobody chose one for, from its density.
pub fn default_scale(pixels: (u32, u32), millimetres: Option<(u32, u32)>) -> f64 {
    let Some((mm, _)) = millimetres.filter(|&(w, h)| w > 0 && h > 0) else {
        return 1.0;
    };
    let dpi = f64::from(pixels.0) / (f64::from(mm) / 25.4);
    let room = f64::from(pixels.0.min(pixels.1)) / ROOM;
    [(180.0, 2.0), (135.0, 1.5)]
        .into_iter()
        .find(|&(dense, scale)| dpi >= dense && scale <= room)
        .map_or(1.0, |(_, scale)| scale)
}

/// The scale the kernel command line names (`yore.scale=2`), for a computer
/// whose screens misstate their size: a virtual machine's says it is 100 dpi
/// however dense the display that shows it.
pub fn named_scale(command_line: &str) -> Option<f64> {
    command_line
        .split_ascii_whitespace()
        .filter_map(|word| word.strip_prefix("yore.scale="))
        .next_back()?
        .parse()
        .ok()
        .filter(|scale| (MIN_SCALE..=MAX_SCALE).contains(scale))
}

/// The least a desktop needs across its shorter side: with less, bigger text
/// costs more than it gives.
const ROOM: f64 = 600.0;

/// Lays the screens out: each where the user put it, any other to the right of
/// the rest, and the whole starting at 0, 0.
pub fn arrange(screens: &[Panel]) -> Vec<Place> {
    // All of the screen is the desktop's: what is over its edge is not shown.
    let size = |pixels: u32, scale: f64| (f64::from(pixels) / scale - 1e-6).ceil() as i32;
    let mut places: Vec<Option<Place>> = vec![None; screens.len()];
    let mut right = 0;
    for chosen in [true, false] {
        for (index, &panel) in screens.iter().enumerate() {
            let Panel {
                scale, turn, at, ..
            } = panel;
            if at.is_some() != chosen {
                continue;
            }
            let pixels = turn.size(panel.pixels);
            let (x, y) = at.unwrap_or((right, 0));
            let place = Place {
                x,
                y,
                width: size(pixels.0, scale),
                height: size(pixels.1, scale),
                scale,
                turn,
            };
            right = right.max(place.x + place.width);
            places[index] = Some(place);
        }
    }
    let mut places: Vec<Place> = places.into_iter().flatten().collect();
    let left = places.iter().map(|place| place.x).min().unwrap_or(0);
    let top = places.iter().map(|place| place.y).min().unwrap_or(0);
    for place in &mut places {
        place.x -= left;
        place.y -= top;
    }
    places
}

/// The desktop's size over every screen, and the scale its picture is drawn
/// at: the sharpest screen's.
pub fn extent(places: &[Place]) -> (i32, i32, f64) {
    places.iter().fold((0, 0, 1.0), |(w, h, scale), place| {
        (
            w.max(place.x + place.width),
            h.max(place.y + place.height),
            if w == 0 {
                place.scale
            } else {
                scale.max(place.scale)
            },
        )
    })
}

/// The point on a screen nearest to `(x, y)`: the pointer stays on them.
pub fn clamp(places: &[Place], x: f64, y: f64) -> (f64, f64) {
    let inside = |place: &Place| {
        (
            x.clamp(f64::from(place.x), f64::from(place.x + place.width) - 0.01),
            y.clamp(f64::from(place.y), f64::from(place.y + place.height) - 0.01),
        )
    };
    let far = |(px, py): (f64, f64)| (px - x).powi(2) + (py - y).powi(2);
    places
        .iter()
        .map(inside)
        .min_by(|&a, &b| far(a).total_cmp(&far(b)))
        .unwrap_or((x, y))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn panel(pixels: (u32, u32), scale: f64, at: Option<(i32, i32)>) -> Panel {
        Panel {
            pixels,
            scale,
            turn: Turn::default(),
            at,
        }
    }

    #[test]
    fn a_turned_screen_is_as_wide_as_it_was_high() {
        let turned = Panel {
            turn: Turn::mounted("Right Side Up"),
            ..panel((720, 1280), 1.25, None)
        };
        let places = arrange(&[turned, panel((800, 600), 1.0, None)]);
        assert_eq!((places[0].width, places[0].height), (1024, 576));
        assert_eq!(places[1].x, 1024);
    }

    #[test]
    fn screens_nobody_placed_line_up_to_the_right() {
        let places = arrange(&[
            panel((1920, 1080), 1.0, None),
            panel((3840, 2160), 2.0, None),
            panel((1280, 720), 1.0, Some((-1280, 100))),
        ]);
        let at: Vec<_> = places.iter().map(|p| (p.x, p.y, p.width)).collect();
        // The chosen place is left of the others, so everything moves over.
        assert_eq!(at, [(1280, 0, 1920), (3200, 0, 1920), (0, 100, 1280)]);
        assert_eq!(extent(&places), (5120, 1080, 2.0));
    }

    #[test]
    fn a_lone_screen_keeps_its_own_scale() {
        let places = arrange(&[panel((1000, 500), 0.5, None)]);
        assert_eq!(extent(&places), (2000, 1000, 0.5));
        assert_eq!(extent(&[]), (0, 0, 1.0));
    }

    #[test]
    fn a_desktop_covers_a_screen_its_scale_does_not_divide() {
        for scale in [1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0] {
            for screen in [
                (1360, 768),
                (1366, 768),
                (1440, 900),
                (1920, 1080),
                (2560, 1600),
            ] {
                let place = &arrange(&[panel(screen, scale, None)])[0];
                for (logical, pixels) in [(place.width, screen.0), (place.height, screen.1)] {
                    let over = f64::from(logical) * scale - f64::from(pixels);
                    assert!(
                        (-1e-3..scale).contains(&over),
                        "{screen:?} at {scale}: {over}"
                    );
                }
            }
        }
    }

    #[test]
    fn the_pointer_stays_on_the_screens() {
        let places = arrange(&[panel((100, 100), 1.0, None), panel((100, 50), 1.0, None)]);
        assert_eq!(clamp(&places, 150.0, 20.0), (150.0, 20.0));
        // Below the short second screen: its bottom edge is nearest.
        assert_eq!(clamp(&places, 190.0, 80.0), (190.0, 49.99));
        assert_eq!(clamp(&places, -5.0, -5.0), (0.0, 0.0));
    }

    #[test]
    fn dense_screens_are_scaled() {
        assert_eq!(default_scale((1920, 1080), None), 1.0);
        assert_eq!(default_scale((1920, 1080), Some((527, 296))), 1.0);
        assert_eq!(default_scale((2880, 1800), Some((302, 189))), 2.0);
        assert_eq!(default_scale((1920, 1200), Some((302, 189))), 1.5);
        // A small one keeps room for a desktop: a virtual machine's window on
        // a dense display, a handheld.
        assert_eq!(default_scale((640, 400), Some((64, 40))), 1.0);
        assert_eq!(default_scale((1280, 800), Some((150, 94))), 1.0);
        assert_eq!(default_scale((1600, 1000), Some((170, 106))), 1.5);
    }

    #[test]
    fn the_command_line_names_a_scale() {
        assert_eq!(named_scale("root=/dev/vda yore.scale=2 quiet\n"), Some(2.0));
        assert_eq!(named_scale("yore.scale=1 yore.scale=1.5"), Some(1.5));
        for none in [
            "",
            "quiet",
            "yore.scale=",
            "yore.scale=big",
            "yore.scale=NaN",
            "yore.scale=9",
        ] {
            assert_eq!(named_scale(none), None, "{none}");
        }
    }
}
