//! How far a screen's picture is turned on it: a panel may be mounted on its
//! side, and a monitor stand turned.

use super::pointer::Area;

/// Quarter turns, clockwise.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Turn(u8);

impl Turn {
    pub fn of(degrees: u32) -> Option<Self> {
        degrees
            .is_multiple_of(90)
            .then_some(Self((degrees / 90 % 4) as u8))
    }

    /// How a screen's picture is turned: as chosen, else as its panel is
    /// mounted; not at all where nothing can turn one (`able`), for a picture
    /// that lies on its side is better than none.
    pub fn wanted(chosen: Option<u32>, mounted: Self, able: bool) -> Self {
        if able {
            chosen.and_then(Self::of).unwrap_or(mounted)
        } else {
            Self::default()
        }
    }

    /// What a panel needs of which the kernel says so (`panel orientation`):
    /// the side of it that is up.
    pub fn mounted(up: &str) -> Self {
        Self(match up {
            "Right Side Up" => 1,
            "Upside Down" => 2,
            "Left Side Up" => 3,
            _ => 0,
        })
    }

    pub fn degrees(self) -> u32 {
        u32::from(self.0) * 90
    }

    /// The size of the upright picture that fills a panel of `size`, or of the
    /// panel such a picture fills.
    pub fn size<T>(self, size: (T, T)) -> (T, T) {
        if self.0 % 2 == 0 {
            size
        } else {
            (size.1, size.0)
        }
    }

    /// Where in the upright picture a place on the panel is, both as parts of
    /// their width and height.
    pub fn upright(self, (x, y): (f64, f64)) -> (f64, f64) {
        match self.0 {
            0 => (x, y),
            1 => (y, 1.0 - x),
            2 => (1.0 - x, 1.0 - y),
            _ => (1.0 - y, x),
        }
    }

    /// Where on the panel an area of an upright picture of the size `of` is.
    pub fn area(self, (left, top, width, height): Area, of: (i32, i32)) -> Area {
        let right = of.0 - left - width;
        let bottom = of.1 - top - height;
        match self.0 {
            0 => (left, top, width, height),
            1 => (bottom, left, height, width),
            2 => (right, bottom, width, height),
            _ => (top, right, height, width),
        }
    }

    /// The rows of the matrix that turns GL's coordinates, which go up.
    pub fn matrix(self) -> [f32; 4] {
        match self.0 {
            0 => [1.0, 0.0, 0.0, 1.0],
            1 => [0.0, 1.0, -1.0, 0.0],
            2 => [-1.0, 0.0, 0.0, -1.0],
            _ => [0.0, -1.0, 1.0, 0.0],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turns() -> impl Iterator<Item = Turn> {
        (0..4).map(Turn)
    }

    #[test]
    fn only_quarter_turns_are_known() {
        assert_eq!(Turn::of(90).map(Turn::degrees), Some(90));
        assert_eq!(Turn::of(360), Some(Turn::default()));
        assert_eq!(Turn::of(45), None);
        assert_eq!(Turn::mounted("Right Side Up").degrees(), 90);
        assert_eq!(Turn::mounted("Normal").degrees(), 0);
    }

    #[test]
    fn it_is_turned_as_chosen_or_mounted_and_only_where_it_can_be() {
        let mounted = Turn::mounted("Right Side Up");
        assert_eq!(Turn::wanted(None, mounted, true).degrees(), 90);
        assert_eq!(Turn::wanted(Some(0), mounted, true).degrees(), 0);
        assert_eq!(Turn::wanted(Some(45), mounted, true).degrees(), 90);
        assert_eq!(Turn::wanted(Some(180), mounted, false).degrees(), 0);
    }

    #[test]
    fn an_area_and_the_places_in_it_turn_alike() {
        let of = (40, 30);
        for turn in turns() {
            let (left, top, width, height) = turn.area((10, 20, 4, 2), of);
            let panel = turn.size(of);
            let part = |value: i32, half: i32, of: i32| {
                (f64::from(value) + f64::from(half) / 2.0) / f64::from(of)
            };
            // The area's middle is where it was.
            let (x, y) = turn.upright((part(left, width, panel.0), part(top, height, panel.1)));
            let was = (part(10, 4, of.0), part(20, 2, of.1));
            assert!(
                (x - was.0).abs() < 1e-9 && (y - was.1).abs() < 1e-9,
                "{turn:?}"
            );
        }
    }

    #[test]
    fn a_picture_turned_clockwise_has_its_top_at_the_panels_right() {
        // A strip along the top of a 40 by 30 picture, on a 30 by 40 panel.
        assert_eq!(Turn(1).area((0, 0, 40, 3), (40, 30)), (27, 0, 3, 40));
        let [a, b, c, d] = Turn(1).matrix();
        assert_eq!((b, d), (1.0, 0.0));
        assert_eq!((a, c), (0.0, -1.0));
    }
}
