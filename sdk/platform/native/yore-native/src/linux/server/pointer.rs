//! A program's hold on the pointer: `zwp_pointer_constraints_v1` keeps it in
//! place (a 3D game turns with it) or inside the window, and
//! `zwp_relative_pointer_v1` tells how far the mouse went meanwhile.
//!
//! A program only asks. It has the pointer while the pointer is on its surface,
//! that window has the keyboard, and the desktop allows it: the desktop takes
//! the pointer back for the user's sake (a key of its own, the lock screen)
//! and gives it again when they press on the window.

use smithay::input::pointer::{PointerHandle, RelativeMotionEvent};
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::utils::{Logical, Point, Rectangle};
use smithay::wayland::compositor::{RectangleKind, RegionAttributes};
use smithay::wayland::pointer_constraints::{
    PointerConstraint, PointerConstraintsHandler, with_pointer_constraint,
};

use super::{Kind, State, root_of, surfaces};

#[derive(Clone, Copy, PartialEq)]
enum How {
    /// It stays where it is.
    Locked = 1,
    /// It stays inside an area.
    Confined = 2,
}

#[derive(Clone, PartialEq)]
struct Held {
    surface: WlSurface,
    /// The window the surface is of.
    id: u32,
    how: How,
    /// Where it may go, in the window's coordinates.
    area: Rectangle<i32, Logical>,
}

pub struct Hold {
    allowed: bool,
    /// Where the pointer is in the window it is over, and where the surface
    /// under it starts.
    at: Point<f64, Logical>,
    origin: Point<f64, Logical>,
    held: Option<Held>,
}

impl Default for Hold {
    fn default() -> Self {
        Self {
            allowed: true,
            at: Point::default(),
            origin: Point::default(),
            held: None,
        }
    }
}

impl Hold {
    /// The pointer is at `at` in a window, over a surface that starts at
    /// `origin`.
    pub fn moved(&mut self, at: Point<f64, Logical>, origin: Point<f64, Logical>) {
        (self.at, self.origin) = (at, origin);
    }

    /// Whether window `id` keeps the pointer where it is.
    pub fn locked_by(&self, id: u32) -> bool {
        self.held
            .as_ref()
            .is_some_and(|held| held.id == id && held.how == How::Locked)
    }
}

/// The smallest rectangle around a region.
fn around(region: &RegionAttributes) -> Option<Rectangle<i32, Logical>> {
    region
        .rects
        .iter()
        .filter(|(kind, _)| matches!(kind, RectangleKind::Add))
        .map(|(_, rect)| *rect)
        .reduce(|all, rect| all.merge(rect))
}

impl State {
    /// What the program under the pointer is to have now, and whether it has
    /// been told.
    fn wished_hold(&self) -> Option<(Held, bool)> {
        if !self.hold.allowed {
            return None;
        }
        let surface = self.pointer.current_focus()?;
        let root = root_of(&surface);
        if self.keyboard.current_focus().map(|focus| root_of(&focus)) != Some(root.clone()) {
            return None;
        }
        let id = self.id_of(&root)?;
        let window = Rectangle::from_size(surfaces::geometry(&root).size);
        let Hold { at, origin, .. } = self.hold;
        with_pointer_constraint(&surface, &self.pointer, |constraint| {
            let constraint = constraint?;
            let how = match &*constraint {
                PointerConstraint::Locked(_) => How::Locked,
                PointerConstraint::Confined(_) => How::Confined,
            };
            let mut area = window;
            if let Some(region) = constraint.region() {
                if !region.contains((at - origin).to_i32_floor()) {
                    return None;
                }
                let mut part = around(region)?;
                part.loc += origin.to_i32_round();
                area = area.intersection(part)?;
            }
            let held = Held {
                surface: surface.clone(),
                id,
                how,
                area,
            };
            Some((held, constraint.is_active()))
        })
    }

    /// Gives the pointer to the program that is to have it now, and takes it
    /// from the one that had it.
    pub(super) fn look_after_hold(&mut self) {
        let wished = self.wished_hold();
        let told = wished.as_ref().is_none_or(|(_, told)| *told);
        let next = wished.map(|(held, _)| held);
        if told && next == self.hold.held {
            return;
        }
        let pointer = self.pointer.clone();
        let had = self.hold.held.take();
        if let Some(had) = &had
            && had.surface.is_alive()
            && next.as_ref().map(|next| &next.surface) != Some(&had.surface)
        {
            with_pointer_constraint(&had.surface, &pointer, |constraint| {
                if let Some(constraint) = constraint.filter(|constraint| constraint.is_active()) {
                    constraint.deactivate();
                }
            });
        }
        if let (Some(next), false) = (&next, told) {
            with_pointer_constraint(&next.surface, &pointer, |constraint| {
                if let Some(constraint) = constraint {
                    constraint.activate();
                }
            });
        }
        if next != had {
            let (id, own) = next.as_ref().map_or((0, [0.0; 5]), |next| {
                let Rectangle { loc, size } = next.area;
                let area = [loc.x, loc.y, size.w, size.h].map(f64::from);
                let how = f64::from(next.how as i32);
                (next.id, [how, area[0], area[1], area[2], area[3]])
            });
            self.emit(Kind::Held, id, &own, &[]);
        }
        self.hold.held = next;
    }

    pub(super) fn allow_hold(&mut self, allowed: bool) {
        self.hold.allowed = allowed;
    }

    /// How far the mouse went, wherever the pointer could go. (The desktop
    /// knows the distance with the pointer's acceleration only.)
    pub(super) fn went(&mut self, dx: f64, dy: f64) {
        let pointer = self.pointer.clone();
        let Some(surface) = pointer.current_focus() else {
            return;
        };
        let delta = (dx, dy).into();
        let event = RelativeMotionEvent {
            delta,
            delta_unaccel: delta,
            utime: self.started.elapsed().as_micros() as u64,
        };
        pointer.relative_motion(self, Some((surface, self.hold.origin)), &event);
        pointer.frame(self);
    }
}

impl PointerConstraintsHandler for State {
    /// `look_after_hold` finds it, after the requests that came with it.
    fn new_constraint(&mut self, _surface: &WlSurface, _pointer: &PointerHandle<Self>) {}

    /// The pointer stays where the user left it.
    fn cursor_position_hint(
        &mut self,
        _surface: &WlSurface,
        _pointer: &PointerHandle<Self>,
        _location: Point<f64, Logical>,
    ) {
    }
}

smithay::delegate_pointer_constraints!(State);
smithay::delegate_relative_pointer!(State);
