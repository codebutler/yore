//! Input methods: what a program that composes text (Fcitx, IBus) and one
//! that takes it say to each other passes through Smithay. The list of
//! candidates is a surface of the first shown at the text cursor of the second.

use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_keyboard_grab_v2::ZwpInputMethodKeyboardGrabV2;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_manager_v2::ZwpInputMethodManagerV2;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_popup_surface_v2::ZwpInputPopupSurfaceV2;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{delegate_dispatch, delegate_global_dispatch};
use smithay::utils::{Logical, Point, Rectangle, Size};
use smithay::wayland::input_method::{
    InputMethodHandler, InputMethodKeyboardUserData, InputMethodManagerGlobalData,
    InputMethodManagerState, InputMethodPopupSurfaceUserData, PopupSurface,
};
use smithay::wayland::text_input::TextInputSeat;

use super::{Kind, Role, State, surfaces};

/// Where a list of `size` goes: under `cursor`, or over it where there is no
/// room under it, and within `room` from left to right.
fn beside(
    cursor: Rectangle<i32, Logical>,
    size: Size<i32, Logical>,
    room: Rectangle<i32, Logical>,
) -> Point<i32, Logical> {
    let right = room.loc.x + room.size.w - size.w;
    let x = cursor.loc.x.min(right).max(room.loc.x);
    let below = cursor.loc.y + cursor.size.h;
    let above = cursor.loc.y - size.h;
    let y = if below + size.h > room.loc.y + room.size.h && above >= room.loc.y {
        above
    } else {
        below
    };
    (x, y).into()
}

impl State {
    /// The surface the text cursor is on.
    fn composing_on(popup: &PopupSurface) -> Option<WlSurface> {
        popup.get_parent().map(|parent| parent.surface.clone())
    }

    /// Writes `text` in the text field the keyboard is on, as an input method
    /// does. False when the program has not said that it has one.
    pub(super) fn write_text(&mut self, text: &str) -> bool {
        let field = self.seat.text_input();
        let mut written = false;
        field.with_active_text_input(|field, _| {
            field.commit_string(Some(text.into()));
            written = true;
        });
        if written {
            field.done(false);
        }
        written
    }

    /// Asks for the room the list has.
    pub(super) fn ask_candidates_place(&mut self, id: u32, popup: &PopupSurface) {
        let parent = Self::composing_on(popup)
            .and_then(|parent| self.id_of(&parent))
            .unwrap_or(0);
        self.emit(Kind::PopupPlace, id, &[f64::from(parent)], &[]);
    }

    pub(super) fn place_candidates(
        &mut self,
        id: u32,
        popup: &PopupSurface,
        room: Rectangle<i32, Logical>,
    ) {
        let origin = Self::composing_on(popup)
            .map(|parent| surfaces::geometry(&parent).loc)
            .unwrap_or_default();
        let mut cursor = popup.text_input_rectangle();
        cursor.loc -= origin;
        let size = surfaces::geometry(popup.wl_surface()).size;
        popup.set_location(beside(cursor, size, room));
        self.publish(id);
    }

    /// The list has a new picture: placed again when its size is another.
    pub(super) fn draw_candidates(&mut self, id: u32, popup: &PopupSurface) {
        let size = surfaces::geometry(popup.wl_surface()).size;
        let moved = self
            .shown
            .get(&id)
            .is_none_or(|shown| !shown.announced || shown.size != size);
        if moved && surfaces::root_size(popup.wl_surface()).is_some() {
            self.ask_candidates_place(id, popup);
        } else {
            self.publish(id);
        }
    }
}

impl InputMethodHandler for State {
    fn new_popup(&mut self, popup: PopupSurface) {
        let surface = popup.wl_surface().clone();
        let id = self.show(&surface, Role::Candidates(popup.clone()));
        // Shown again for another text cursor, it keeps its picture.
        self.draw_candidates(id, &popup);
    }

    fn dismiss_popup(&mut self, popup: PopupSurface) {
        if let Some(id) = self.id_of(popup.wl_surface()) {
            self.unshow(id);
        }
    }

    fn popup_repositioned(&mut self, popup: PopupSurface) {
        if let Some(id) = self.id_of(popup.wl_surface()) {
            self.ask_candidates_place(id, &popup);
        }
    }

    fn parent_geometry(&self, parent: &WlSurface) -> Rectangle<i32, Logical> {
        surfaces::geometry(parent)
    }
}

// What `delegate_input_method_manager!` writes, less the input method itself
// (`focus.rs`).
delegate_global_dispatch!(State: [ZwpInputMethodManagerV2: InputMethodManagerGlobalData] => InputMethodManagerState);
delegate_dispatch!(State: [ZwpInputMethodManagerV2: ()] => InputMethodManagerState);
delegate_dispatch!(State: [ZwpInputMethodKeyboardGrabV2: InputMethodKeyboardUserData<State>] => InputMethodManagerState);
delegate_dispatch!(State: [ZwpInputPopupSurfaceV2: InputMethodPopupSurfaceUserData] => InputMethodManagerState);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_go_under_the_cursor_and_over_it_at_the_bottom() {
        let room = Rectangle::new((-50, -20).into(), (400, 300).into());
        let at = |x, y| {
            beside(
                Rectangle::new((x, y).into(), (1, 16).into()),
                (120, 60).into(),
                room,
            )
        };
        assert_eq!(at(10, 10), (10, 26).into());
        assert_eq!(at(10, 240), (10, 180).into());
        assert_eq!(at(340, 10), (230, 26).into());
        assert_eq!(at(-90, 10), (-50, 26).into());
    }
}
