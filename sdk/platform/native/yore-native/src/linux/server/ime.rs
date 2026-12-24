//! Input methods: what a program that composes text (Fcitx, IBus) and one
//! that takes it say to each other passes through Smithay. The list of
//! candidates is a surface of the first shown at the text cursor of the second.

use smithay::backend::input::Keycode;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_keyboard_grab_v2::{
    self, ZwpInputMethodKeyboardGrabV2,
};
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_manager_v2::ZwpInputMethodManagerV2;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_popup_surface_v2::ZwpInputPopupSurfaceV2;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch, delegate_global_dispatch,
};
use smithay::utils::{Logical, Point, Rectangle, Size};
use smithay::wayland::input_method::{
    InputMethodHandler, InputMethodKeyboardUserData, InputMethodManagerGlobalData,
    InputMethodManagerState, InputMethodPopupSurfaceUserData, PopupSurface,
};
use smithay::wayland::text_input::TextInputSeat;

use super::{Role, State, surfaces};
use crate::linux::late;

/// The most text that is written at once, in bytes: more is left out.
const LONGEST_TEXT: usize = 16 * 1024;
/// The most one message holds. Wayland's own limit is 4096, with what is
/// around the text; past it the program's connection ends.
const LONGEST_PIECE: usize = 4000;

/// `text` as text fields can be sent it, in as many messages as it takes. A
/// NUL ends a string of Wayland's, and other control characters are none that
/// anybody types; a line's end and a tab are.
fn pieces(text: &str) -> Vec<String> {
    let mut pieces = vec![String::new()];
    let mut length = 0;
    for sign in text.chars() {
        if sign.is_control() && sign != '\n' && sign != '\t' {
            continue;
        }
        length += sign.len_utf8();
        if length > LONGEST_TEXT {
            break;
        }
        match pieces.last_mut() {
            Some(piece) if piece.len() + sign.len_utf8() <= LONGEST_PIECE => piece.push(sign),
            _ => pieces.push(sign.into()),
        }
    }
    pieces.retain(|piece| !piece.is_empty());
    pieces
}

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
        for piece in pieces(text) {
            field.with_active_text_input(|field, _| {
                field.commit_string(Some(piece.clone()));
                written = true;
            });
            if !written {
                break;
            }
            field.done(false);
        }
        written
    }

    /// Writes what a key typed on another keyboard, where the key at that place
    /// (`evdev`, the kernel's number) types something else here. False when it
    /// does not, or nobody takes text: then the key is pressed.
    pub(super) fn write_key(&mut self, evdev: u32, text: &str) -> bool {
        let keyboard = self.keyboard.clone();
        let here = keyboard.with_xkb_state(self, |context| {
            let xkb = context.xkb().lock().unwrap();
            // No reference to it is kept.
            unsafe { xkb.state() }.key_get_utf8(Keycode::new(evdev + 8))
        });
        here != text && self.write_text(text)
    }

    /// Asks for the room the list has.
    pub(super) fn ask_candidates_place(&mut self, id: u32, popup: &PopupSurface) {
        let parent = Self::composing_on(popup)
            .and_then(|parent| self.id_of(&parent))
            .unwrap_or(0);
        self.emit_popup_place(id, parent, Self::cursor_of(popup));
    }

    /// Where the text cursor is, in the window composed on.
    fn cursor_of(popup: &PopupSurface) -> Rectangle<i32, Logical> {
        let origin = Self::composing_on(popup)
            .map(|parent| surfaces::geometry(&parent).loc)
            .unwrap_or_default();
        let mut cursor = popup.text_input_rectangle();
        cursor.loc -= origin;
        cursor
    }

    pub(super) fn place_candidates(
        &mut self,
        id: u32,
        popup: &PopupSurface,
        room: Rectangle<i32, Logical>,
    ) {
        let size = surfaces::geometry(popup.wl_surface()).size;
        popup.set_location(beside(Self::cursor_of(popup), size, room));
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

impl Dispatch<ZwpInputMethodKeyboardGrabV2, InputMethodKeyboardUserData<Self>> for State {
    fn request(
        state: &mut Self,
        client: &Client,
        grab: &ZwpInputMethodKeyboardGrabV2,
        request: zwp_input_method_keyboard_grab_v2::Request,
        data: &InputMethodKeyboardUserData<Self>,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        // One that lasts as long as its program lets go only by ending.
        let lets_go = matches!(request, zwp_input_method_keyboard_grab_v2::Request::Release);
        state.method_renews |= lets_go && state.method.as_ref() == Some(grab);
        <InputMethodManagerState as Dispatch<_, _, Self>>::request(
            state, client, grab, request, data, display, init,
        );
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        grab: &ZwpInputMethodKeyboardGrabV2,
        data: &InputMethodKeyboardUserData<Self>,
    ) {
        // Smithay would end whichever hold there is.
        let another = |held: &ZwpInputMethodKeyboardGrabV2| held != grab && held.is_alive();
        if state.method.as_ref().is_some_and(another) {
            return;
        }
        late::way(|| "the input method lets go of the keyboard".into());
        <InputMethodManagerState as Dispatch<_, _, Self>>::destroyed(state, client, grab, data);
        state.method_let_go();
    }
}

// What `delegate_input_method_manager!` writes, less the input method itself
// (`focus.rs`) and its hold on the keyboard.
delegate_global_dispatch!(State: [ZwpInputMethodManagerV2: InputMethodManagerGlobalData] => InputMethodManagerState);
delegate_dispatch!(State: [ZwpInputMethodManagerV2: ()] => InputMethodManagerState);
delegate_dispatch!(State: [ZwpInputPopupSurfaceV2: InputMethodPopupSurfaceUserData] => InputMethodManagerState);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_sent_in_pieces_that_a_message_holds() {
        assert_eq!(pieces("a\0b\u{1b}[\u{7f}\u{85}\n\tc\r"), ["ab[\n\tc"]);
        assert!(pieces("\0\u{1}").is_empty());
        assert!(pieces("").is_empty());
        // Whole characters, whatever their length.
        let sent = pieces(&"\u{1f642}".repeat(1500));
        assert_eq!(
            sent.iter().map(String::len).collect::<Vec<_>>(),
            [4000, 2000]
        );
        let sent = pieces(&"\u{20ac}".repeat(100_000));
        assert!(sent.iter().all(|piece| piece.len() <= LONGEST_PIECE));
        let whole: usize = sent.iter().map(String::len).sum();
        assert!(whole <= LONGEST_TEXT && whole > LONGEST_TEXT - 3);
    }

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
