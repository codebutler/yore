//! The pointer's picture on a screen: where it is, and drawing it into the
//! screen's own picture when the hardware has no plane for it.

use crate::linux::gl::{BGRA8, Overlay, Picture};

use super::layout::Place;

/// The pointer's picture: premultiplied BGRA rows, as DRM wants a cursor.
pub struct Cursor {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub hotspot: (i32, i32),
    /// Another picture has another number.
    pub revision: u32,
}

/// Left, top, width and height in a screen's pixels.
pub type Area = (i32, i32, i32, i32);

impl Cursor {
    /// How large each of its pixels is on a screen of this scale.
    pub fn times(scale: f64) -> u32 {
        (scale.round() as u32).max(1)
    }

    /// Whether a plane of `limits` holds all of it.
    pub fn fits(&self, scale: f64, limits: (u32, u32)) -> bool {
        let times = Self::times(scale);
        self.width * times <= limits.0 && self.height * times <= limits.1
    }

    /// Where it is on the screen at `place` when the pointer is at `(x, y)`.
    pub fn area(&self, place: &Place, (x, y): (f64, f64)) -> Area {
        let times = Self::times(place.scale) as i32;
        let at = |value: f64, from: i32, hot: i32| {
            ((value - f64::from(from)) * place.scale).round() as i32 - hot * times
        };
        (
            at(x, place.x, self.hotspot.0),
            at(y, place.y, self.hotspot.1),
            self.width as i32 * times,
            self.height as i32 * times,
        )
    }
}

/// Whether any of `area` is on a screen of the size `to`.
pub fn touches((left, top, width, height): Area, to: (i32, i32)) -> bool {
    left < to.0 && top < to.1 && left + width > 0 && top + height > 0
}

/// Draws the pointer over a screen's picture.
pub struct Painter {
    overlay: Overlay,
    /// The cursor last drawn, by its number.
    picture: Option<(u32, Picture)>,
}

impl Painter {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            overlay: Overlay::new()?,
            picture: None,
        })
    }

    /// Takes over another cursor's pixels.
    pub fn load(&mut self, cursor: &Cursor) -> Result<(), String> {
        if self
            .picture
            .as_ref()
            .is_some_and(|(of, _)| *of == cursor.revision)
        {
            return Ok(());
        }
        let (width, height) = (cursor.width as i32, cursor.height as i32);
        let picture = Picture::new(width, height, BGRA8)?;
        let whole = std::iter::once((0, 0, width, height));
        // Safety: the rows are as many as the picture's, and packed.
        unsafe { picture.upload(cursor.pixels.as_ptr().cast(), width * 4, whole) }?;
        self.picture = Some((cursor.revision, picture));
        Ok(())
    }

    /// Draws the cursor it has on the current framebuffer, of the size `to`.
    pub fn draw(&self, area: Area, to: (i32, i32)) -> Result<(), String> {
        match &self.picture {
            Some((_, picture)) => self.overlay.draw(picture, area, to),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::{c_int, c_void};

    use super::super::egl::{Egl, proc_address};
    use super::*;
    use crate::linux::gl::Output;

    fn place(x: i32, scale: f64) -> Place {
        Place {
            x,
            y: 0,
            width: 100,
            height: 80,
            scale,
        }
    }

    /// Two by one: opaque red, then half of a green.
    fn cursor() -> Cursor {
        Cursor {
            pixels: vec![0, 0, 255, 255, 0, 128, 0, 128],
            width: 2,
            height: 1,
            hotspot: (1, 0),
            revision: 1,
        }
    }

    #[test]
    fn the_pointer_is_where_its_hotspot_is() {
        assert_eq!(cursor().area(&place(0, 1.0), (10.0, 5.0)), (9, 5, 2, 1));
        assert_eq!(
            cursor().area(&place(100, 2.0), (110.0, 5.0)),
            (18, 10, 4, 2)
        );
        assert!(touches((-1, 0, 2, 1), (100, 80)));
        assert!(!touches((-2, 0, 2, 1), (100, 80)));
        assert!(!touches((100, 0, 2, 1), (100, 80)));
        assert!(cursor().fits(1.0, (2, 1)));
        assert!(!cursor().fits(2.0, (2, 1)));
    }

    #[test]
    fn the_pointer_is_drawn_over_the_picture() {
        let _egl = Egl::offscreen().expect("GL without a screen");
        let picture = Output::new(4, 3).expect("a picture");
        let mut painter = Painter::new().expect("a painter");
        painter.load(&cursor()).expect("its pixels");
        type Colour = unsafe extern "C" fn(f32, f32, f32, f32);
        type Clear = unsafe extern "C" fn(u32);
        type Read = unsafe extern "C" fn(c_int, c_int, c_int, c_int, u32, u32, *mut c_void);
        let mut pixels = [0_u8; 4 * 3 * 4];
        unsafe {
            picture.bind();
            let colour = proc_address(c"glClearColor");
            std::mem::transmute::<*mut c_void, Colour>(colour)(0.0, 0.0, 1.0, 1.0);
            let clear = proc_address(c"glClear");
            std::mem::transmute::<*mut c_void, Clear>(clear)(0x4000);
            painter.draw((1, 0, 2, 1), (4, 3)).expect("drawn");
            let read = proc_address(c"glReadPixels");
            let to = pixels.as_mut_ptr().cast();
            std::mem::transmute::<*mut c_void, Read>(read)(0, 0, 4, 3, 0x1908, 0x1401, to);
        }
        // Rows from the bottom: the pointer's is the last.
        let at = |x: usize, y: usize| {
            let from = ((2 - y) * 4 + x) * 4;
            [pixels[from], pixels[from + 1], pixels[from + 2]]
        };
        assert_eq!(at(0, 0), [0, 0, 255]);
        assert_eq!(at(1, 0), [255, 0, 0]);
        assert_eq!(at(2, 0)[1], 128);
        assert!((126..=128).contains(&at(2, 0)[2]));
        assert_eq!(at(1, 1), [0, 0, 255]);
    }
}
