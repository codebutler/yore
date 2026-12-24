//! Programs the user runs without trusting them, each in a sandbox of Yore's
//! ("Run" for a Windows program). Other sandboxes' programs have the clipboard
//! as every program has: while they have the keyboard. These are told of no
//! copy at all. The user's own Ctrl+V (Command+V in a program of the Mac) hands
//! one over, and what they copy is taken only in answer to a key or a click.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use smithay::input::keyboard::{Keysym, KeysymHandle, ModifiersState};
use smithay::reexports::wayland_protocols::wp::primary_selection::zv1::server::zwp_primary_selection_device_manager_v1::ZwpPrimarySelectionDeviceManagerV1;
use smithay::reexports::wayland_protocols::wp::primary_selection::zv1::server::zwp_primary_selection_device_v1::{
    self, ZwpPrimarySelectionDeviceV1,
};
use smithay::reexports::wayland_protocols::wp::primary_selection::zv1::server::zwp_primary_selection_source_v1::ZwpPrimarySelectionSourceV1;
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_data_device::{self, WlDataDevice};
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::WlDataDeviceManager;
use smithay::reexports::wayland_server::protocol::wl_data_offer::{self, WlDataOffer};
use smithay::reexports::wayland_server::protocol::wl_data_source::WlDataSource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client as WaylandClient, DataInit, Dispatch, DisplayHandle, Resource, delegate_dispatch,
    delegate_global_dispatch,
};
use smithay::wayland::selection::data_device::{
    DataDeviceState, DataDeviceUserData, DataSourceUserData,
};
use smithay::wayland::selection::primary_selection::{
    PrimaryDeviceManagerGlobalData, PrimaryDeviceUserData, PrimarySelectionState,
    PrimarySourceUserData,
};

use super::{Client, Kept, State};

/// What Yore's own sandbox says it is (`wp_security_context_v1`), and for a
/// program of the Macintosh.
const ENGINE: &str = "computer.yore.apart";
const MAC_ENGINE: &str = "computer.yore.apart.mac";

/// The key that makes Paste of a V, as who started the program said.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Pastes {
    Control,
    /// Command, which is beside the space bar.
    Command,
}

/// None for another's sandbox.
pub(super) fn pastes_with(engine: &str) -> Option<Pastes> {
    match engine {
        ENGINE => Some(Pastes::Control),
        MAC_ENGINE => Some(Pastes::Command),
        _ => None,
    }
}

/// How long after a key or a click a copy is still an answer to it. (An
/// emulated program may be slow.)
const ANSWER: Duration = Duration::from_secs(3);

pub(super) fn is_apart(client: &WaylandClient) -> bool {
    client
        .get_data::<Client>()
        .is_some_and(|data| matches!(data.kept, Kept::Apart(..)))
}

/// What the desktop knows the program of a window kept apart as. It cannot say
/// itself that it is another.
pub(super) fn known_as(window: &WlSurface) -> Option<Arc<str>> {
    match &window.client()?.get_data::<Client>()?.kept {
        Kept::Apart(app, _) => Some(Arc::clone(app)),
        Kept::Not | Kept::Sandboxed => None,
    }
}

/// Whether Command+V is typed with `evdev`, `held` being what the program knows
/// is down. An emulated Mac goes by the keys and not by what is written on them:
/// Alt and the logo keys are Command. The right Alt is Option, on every layout,
/// and with it V types a character.
fn is_command_v(evdev: u32, held: &HashMap<u32, bool>) -> bool {
    const V: u32 = 47;
    const COMMAND: [u32; 3] = [56, 125, 126];
    const OTHERS: [u32; 3] = [29, 97, 100];
    let any = |keys: [u32; 3]| keys.iter().any(|key| held.contains_key(key));
    evdev == V && any(COMMAND) && !any(OTHERS)
}

/// Whether the user pastes into the program of `focus` with this key.
pub(super) fn pastes(
    focus: &WlSurface,
    modifiers: &ModifiersState,
    key: &KeysymHandle<'_>,
    evdev: u32,
    held: &HashMap<u32, bool>,
) -> bool {
    let client = focus.client();
    let kept = client
        .as_ref()
        .and_then(|client| client.get_data::<Client>());
    if let Some(Kept::Apart(_, Pastes::Command)) = kept.map(|data| &data.kept) {
        return is_command_v(evdev, held);
    }
    if modifiers.alt || modifiers.logo {
        return false;
    }
    match key.raw_latin_sym_or_raw_current_sym() {
        Some(Keysym::v) => modifiers.ctrl,
        Some(Keysym::Insert) => modifiers.shift && !modifiers.ctrl,
        _ => false,
    }
}

/// Whether what was copied can be handed over as `mime`: text and pictures.
/// Programs put more beside them for their own kind, and the user does not see
/// what is in that; nor would a list of files name any it can open.
fn is_plain(mime: &str) -> bool {
    let kind = mime.split(';').next().unwrap_or_default().trim();
    kind != "text/uri-list"
        && (kind.starts_with("text/")
            || kind.starts_with("image/")
            || ["UTF8_STRING", "STRING", "TEXT"].contains(&kind))
}

/// One copy, handed over once: it is for nothing when another was copied since.
pub(super) struct Handed {
    copy: u64,
}

impl State {
    /// Who hears of what is copied when the keyboard goes to `focus`.
    pub(super) fn told_of_copies(&self, focus: Option<&WlSurface>) -> Option<WaylandClient> {
        focus
            .and_then(Resource::client)
            .filter(|client| !is_apart(client))
    }

    /// Hands the program of `surface` what is on the clipboard, if it is one
    /// that has to be handed it: before the key the user pastes with.
    pub(super) fn hand_over(&mut self, surface: &WlSurface) {
        let Some(client) = surface.client().filter(is_apart) else {
            return;
        };
        let types: Vec<String> = self
            .clipboard
            .types()
            .iter()
            .filter(|mime| is_plain(mime))
            .cloned()
            .collect();
        let copy = self.clipboard.copy();
        // What it copied itself it has, and with more to it than this.
        let id = client.get_data::<Client>().map(|data| data.id);
        if id.is_some() && self.clipboard.apart == id.map(|id| (id, copy)) {
            return;
        }
        for device in self.data_devices(&client) {
            // It may have what was copied before, and is not to paste that.
            if types.is_empty() {
                device.selection(None);
                continue;
            }
            let Ok(offer) = client.create_resource::<WlDataOffer, _, Self>(
                &self.display,
                device.version(),
                Handed { copy },
            ) else {
                continue;
            };
            device.data_offer(&offer);
            for mime in &types {
                offer.offer(mime.clone());
            }
            device.selection(Some(&offer));
        }
    }

    fn data_devices(&self, client: &WaylandClient) -> Vec<WlDataDevice> {
        let mut found = Vec::new();
        let name = WlDataDevice::interface().name;
        let _ = self
            .display
            .backend_handle()
            .with_all_objects_for(client.id(), |object| {
                if object.interface().name == name {
                    found.push(object);
                }
            });
        found
            .into_iter()
            .filter_map(|id| WlDataDevice::from_id(&self.display, id).ok())
            .collect()
    }

    /// Whether the user has just typed or clicked in a window of `client`.
    fn answers_user(&self, client: &WaylandClient) -> bool {
        let id = client.get_data::<Client>().map(|data| data.id);
        self.last_input
            .is_some_and(|(to, at)| Some(to) == id && Instant::now() - at < ANSWER)
    }
}

impl Dispatch<WlDataOffer, Handed> for State {
    fn request(
        state: &mut Self,
        _client: &WaylandClient,
        _offer: &WlDataOffer,
        request: wl_data_offer::Request,
        handed: &Handed,
        _display: &DisplayHandle,
        _init: &mut DataInit<'_, Self>,
    ) {
        // The others are a drag's.
        if let wl_data_offer::Request::Receive { mime_type, fd } = request
            && handed.copy == state.clipboard.copy()
            && is_plain(&mime_type)
        {
            state.give_copied(&mime_type, fd);
        }
    }
}

impl Dispatch<WlDataDevice, DataDeviceUserData> for State {
    fn request(
        state: &mut Self,
        client: &WaylandClient,
        device: &WlDataDevice,
        request: wl_data_device::Request,
        data: &DataDeviceUserData,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let wl_data_device::Request::SetSelection { source, .. } = &request
            && is_apart(client)
        {
            let source = source.clone();
            let before = state.clipboard.copy();
            if source.is_some() && state.answers_user(client) {
                <DataDeviceState as Dispatch<_, _, Self>>::request(
                    state, client, device, request, data, display, init,
                );
            }
            // Smithay says nothing to one that has not got the keyboard.
            let copy = state.clipboard.copy();
            if copy != before {
                state.clipboard.apart = client.get_data::<Client>().map(|data| (data.id, copy));
            } else if let Some(source) = source {
                source.cancelled();
            }
            return;
        }
        <DataDeviceState as Dispatch<_, _, Self>>::request(
            state, client, device, request, data, display, init,
        );
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        device: &WlDataDevice,
        data: &DataDeviceUserData,
    ) {
        <DataDeviceState as Dispatch<_, _, Self>>::destroyed(state, client, device, data);
    }
}

impl Dispatch<ZwpPrimarySelectionDeviceV1, PrimaryDeviceUserData> for State {
    /// What is selected is no copy the user makes: these neither hear of it
    /// nor say it.
    fn request(
        state: &mut Self,
        client: &WaylandClient,
        device: &ZwpPrimarySelectionDeviceV1,
        request: zwp_primary_selection_device_v1::Request,
        data: &PrimaryDeviceUserData,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let zwp_primary_selection_device_v1::Request::SetSelection { source, .. } = &request
            && is_apart(client)
        {
            if let Some(source) = source {
                source.cancelled();
            }
            return;
        }
        <PrimarySelectionState as Dispatch<_, _, Self>>::request(
            state, client, device, request, data, display, init,
        );
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        device: &ZwpPrimarySelectionDeviceV1,
        data: &PrimaryDeviceUserData,
    ) {
        <PrimarySelectionState as Dispatch<_, _, Self>>::destroyed(state, client, device, data);
    }
}

// What `delegate_data_device!` and `delegate_primary_selection!` write, less
// the devices themselves.
delegate_global_dispatch!(State: [WlDataDeviceManager: ()] => DataDeviceState);
delegate_dispatch!(State: [WlDataDeviceManager: ()] => DataDeviceState);
delegate_dispatch!(State: [WlDataSource: DataSourceUserData] => DataDeviceState);
delegate_global_dispatch!(State: [
    ZwpPrimarySelectionDeviceManagerV1: PrimaryDeviceManagerGlobalData
] => PrimarySelectionState);
delegate_dispatch!(State: [ZwpPrimarySelectionDeviceManagerV1: ()] => PrimarySelectionState);
delegate_dispatch!(State: [
    ZwpPrimarySelectionSourceV1: PrimarySourceUserData
] => PrimarySelectionState);
