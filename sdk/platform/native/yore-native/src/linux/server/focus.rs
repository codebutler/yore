//! The keyboard's way to a program. Smithay says what a program hears of the
//! keyboard; which keys it holds, and that it lets go of one the moment that is
//! up, is `keys.rs`'s. And the desktop does the repeating for each program that
//! leaves it that (a `wl_keyboard` of version 10, as KWin and Mutter do).

use smithay::input::Seat;
use smithay::input::keyboard::{KeyboardTarget, KeysymHandle, ModifiersState};
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_keyboard_grab_v2::ZwpInputMethodKeyboardGrabV2;
use smithay::reexports::wayland_protocols_misc::zwp_input_method_v2::server::zwp_input_method_v2::{
    self, ZwpInputMethodV2,
};
use smithay::reexports::wayland_server::backend::{ClientId, GlobalId, ObjectId};
use smithay::reexports::wayland_server::protocol::wl_keyboard::WlKeyboard;
use smithay::reexports::wayland_server::protocol::wl_pointer::WlPointer;
use smithay::reexports::wayland_server::protocol::wl_seat::{self, WlSeat};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::protocol::wl_touch::WlTouch;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch,
    delegate_global_dispatch,
};
use smithay::utils::{IsAlive, Serial};
use smithay::wayland::input_method::{
    InputMethodKeyboardUserData, InputMethodManagerState, InputMethodUserData,
};
use smithay::wayland::seat::{
    KeyboardUserData, PointerUserData, SeatGlobalData, SeatUserData, TouchUserData, WaylandFocus,
};
use smithay::{backend::input::KeyState, input::SeatState};

use super::State;
use crate::linux::keys::{By, Holder, REPEAT_DELAY, TOLD_OF_REPEATS, XKB_OFFSET};
use crate::linux::late;

/// The surface with the keyboard.
#[derive(Clone, Debug, PartialEq)]
pub struct Focus(pub WlSurface);

impl IsAlive for Focus {
    fn alive(&self) -> bool {
        self.0.alive()
    }
}

impl WaylandFocus for Focus {
    fn wl_surface(&self) -> Option<std::borrow::Cow<'_, WlSurface>> {
        Some(std::borrow::Cow::Borrowed(&self.0))
    }
}

impl KeyboardTarget<State> for Focus {
    /// Smithay's list of what is down has keys that were let go beside it, or
    /// that this program will not hear let go.
    fn enter(
        &self,
        seat: &Seat<State>,
        state: &mut State,
        down: Vec<KeysymHandle<'_>>,
        serial: Serial,
    ) {
        let keys = state.keys.clone();
        let number = |key: &KeysymHandle<'_>| key.raw_code().raw() - XKB_OFFSET;
        let down: Vec<_> = down
            .into_iter()
            .filter(|key| {
                let key = number(key);
                let counted = state.pressed.get(&key);
                counted.is_some_and(|counted| !(*counted && keys.told().is_up(key)))
            })
            .collect();
        let counted: Vec<u32> = down
            .iter()
            .map(number)
            .filter(|key| state.pressed.get(key) == Some(&true))
            .collect();
        late::way(|| {
            let down: Vec<u32> = down.iter().map(number).collect();
            let id = state.id_of(&self.0);
            format!("the keyboard goes to {id:?}, which hears that {down:?} are down")
        });
        state.heard = down
            .iter()
            .map(number)
            .filter(|key| !counted.contains(key))
            .collect();
        // What is left there was typed for another program.
        state.forget_unread();
        state.method_stops();
        KeyboardTarget::enter(&self.0, seat, state, down, serial);
        let time = state.time();
        for key in counted {
            keys.told().pressed(
                key,
                Holder::Program(state.keyboards(&self.0)),
                By::Entering,
                time,
            );
        }
    }

    fn leave(&self, seat: &Seat<State>, state: &mut State, serial: Serial) {
        // What was typed here is, though an input method did not get to it.
        state.type_unread(&self.0);
        late::way(|| format!("the keyboard leaves {:?}", state.id_of(&self.0)));
        // First, so that no key's release goes out after it.
        state.keys.told().left();
        state.heard.clear();
        state.method_stops();
        KeyboardTarget::leave(&self.0, seat, state, serial);
    }

    fn key(
        &self,
        seat: &Seat<State>,
        state: &mut State,
        key: KeysymHandle<'_>,
        to: KeyState,
        serial: Serial,
        time: u32,
    ) {
        late::way(|| {
            let key = key.raw_code().raw() - XKB_OFFSET;
            format!("  {key} {to:?}, to {:?} itself", state.id_of(&self.0))
        });
        let number = key.raw_code().raw() - XKB_OFFSET;
        state.hears(number, to == KeyState::Pressed);
        KeyboardTarget::key(&self.0, seat, state, key, to, serial, time);
    }

    fn modifiers(
        &self,
        seat: &Seat<State>,
        state: &mut State,
        modifiers: ModifiersState,
        serial: Serial,
    ) {
        late::way(|| {
            let held = modifiers.serialized.depressed;
            format!("  modifiers {held}, to {:?}", state.id_of(&self.0))
        });
        KeyboardTarget::modifiers(&self.0, seat, state, modifiers, serial);
    }
}

impl State {
    /// The keyboard objects of a surface's program.
    pub(super) fn keyboards(&self, surface: &WlSurface) -> Vec<WlKeyboard> {
        surface
            .client()
            .map(|client| self.keyboard.client_keyboards(&client).collect())
            .unwrap_or_default()
    }

    /// The program with the keyboard is told of a key: one that `Keys` keeps no
    /// count of is remembered here.
    pub(super) fn hears(&mut self, key: u32, down: bool) {
        if !down {
            self.heard.remove(&key);
        } else if !self.keys.repeats(key) {
            self.heard.insert(key);
        }
    }

    /// The desktop goes on repeating for the programs that leave it that:
    /// Smithay has just told them otherwise, with everybody.
    pub(super) fn say_who_repeats(&self) {
        for keyboard in &self.repeated {
            keyboard.repeat_info(0, REPEAT_DELAY);
        }
    }

    /// The input method's hold on the keyboard, while it has every key first.
    pub(super) fn method(&self) -> Option<ZwpInputMethodKeyboardGrabV2> {
        self.method
            .clone()
            .filter(|grab| grab.is_alive() && self.keyboard.is_grabbed())
    }
}

/// Offers the seat at version 10. Smithay 0.7.1 has it at 9, and all that is
/// new is that the desktop may say that a key repeats.
pub(super) fn offer_repeats(display: &DisplayHandle, offered: GlobalId) -> Result<(), String> {
    let backend = display.backend_handle();
    let handler = backend
        .get_global_handler::<State>(offered.clone())
        .map_err(|error| error.to_string())?;
    backend.create_global(WlSeat::interface(), TOLD_OF_REPEATS, handler);
    backend.remove_global::<State>(offered);
    Ok(())
}

impl Dispatch<WlSeat, SeatUserData<Self>> for State {
    fn request(
        state: &mut Self,
        client: &Client,
        seat: &WlSeat,
        request: wl_seat::Request,
        data: &SeatUserData<Self>,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        let keyboard = matches!(request, wl_seat::Request::GetKeyboard { .. });
        <SeatState<Self> as Dispatch<_, _, Self>>::request(
            state, client, seat, request, data, display, init,
        );
        if keyboard {
            // It was told how to repeat a key itself: these are not to.
            state.repeated.retain(Resource::is_alive);
            for keyboard in state.keyboard.client_keyboards(client) {
                if keyboard.version() >= TOLD_OF_REPEATS && !state.repeated.contains(&keyboard) {
                    keyboard.repeat_info(0, REPEAT_DELAY);
                    state.repeated.push(keyboard);
                }
            }
        }
    }

    fn destroyed(state: &mut Self, client: ClientId, seat: &WlSeat, data: &SeatUserData<Self>) {
        <SeatState<Self> as Dispatch<_, _, Self>>::destroyed(state, client, seat, data);
    }
}

/// The hold on the keyboard a client asks for in the request being looked at:
/// its object is there, and has nothing of Smithay's yet.
fn grab_asked_for(
    display: &DisplayHandle,
    client: &Client,
) -> Option<ZwpInputMethodKeyboardGrabV2> {
    let mut found = Vec::new();
    let name = ZwpInputMethodKeyboardGrabV2::interface().name;
    let _ = display
        .backend_handle()
        .with_all_objects_for(client.id(), |object| {
            if object.interface().name == name {
                found.push(object);
            }
        });
    found
        .into_iter()
        .filter_map(|id: ObjectId| ZwpInputMethodKeyboardGrabV2::from_id(display, id).ok())
        .find(|grab| grab.data::<InputMethodKeyboardUserData<State>>().is_none())
}

impl Dispatch<ZwpInputMethodV2, InputMethodUserData<Self>> for State {
    fn request(
        state: &mut Self,
        client: &Client,
        method: &ZwpInputMethodV2,
        request: zwp_input_method_v2::Request,
        data: &InputMethodUserData<Self>,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if matches!(request, zwp_input_method_v2::Request::GrabKeyboard { .. }) {
            late::way(|| "the input method takes the keyboard".into());
            state.method_takes(client.id());
            state.method = grab_asked_for(display, client);
        }
        <InputMethodManagerState as Dispatch<_, _, Self>>::request(
            state, client, method, request, data, display, init,
        );
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        method: &ZwpInputMethodV2,
        data: &InputMethodUserData<Self>,
    ) {
        <InputMethodManagerState as Dispatch<_, _, Self>>::destroyed(state, client, method, data);
    }
}

// What `delegate_seat!` writes, less the seat itself.
delegate_global_dispatch!(State: [WlSeat: SeatGlobalData<State>] => SeatState<State>);
delegate_dispatch!(State: [WlPointer: PointerUserData<State>] => SeatState<State>);
delegate_dispatch!(State: [WlKeyboard: KeyboardUserData<State>] => SeatState<State>);
delegate_dispatch!(State: [WlTouch: TouchUserData<State>] => SeatState<State>);
