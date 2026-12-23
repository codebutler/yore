//! `xx-zones`: a program says where its windows are relative to one another,
//! and is told where the user puts them. An emulator's windows are placed by
//! the program in it, which goes by where they are.
//!
//! There is one zone, the room windows have, and a program sees only its own
//! windows in it: a handle is not one to share.

use std::collections::HashMap;

use smithay::reexports::wayland_server::backend::{ClientId, ObjectId};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource,
};

use super::{Kind, State};
use protocol::xx_zone_item_v1::{self, XxZoneItemV1};
use protocol::xx_zone_manager_v1::{self, XxZoneManagerV1};
use protocol::xx_zone_v1::{self, XxZoneV1};

mod protocol {
    #![allow(clippy::all, clippy::pedantic, unused)]
    use smithay::reexports::wayland_protocols::xdg::shell::server::*;
    use wayland_server;
    use wayland_server::protocol::*;

    pub mod __interfaces {
        use smithay::reexports::wayland_protocols::xdg::shell::server::__interfaces::*;
        use wayland_server::protocol::__interfaces::*;
        wayland_scanner::generate_interfaces!("src/linux/server/xx-zones-v1.xml");
    }
    use self::__interfaces::*;

    wayland_scanner::generate_server_code!("src/linux/server/xx-zones-v1.xml");
}

struct Item {
    resource: XxZoneItemV1,
    zone: Option<XxZoneV1>,
    /// The zone it is in, or in none, from its window's next commit on.
    next_zone: Option<Option<XxZoneV1>>,
    next_place: Option<(i32, i32)>,
    /// It said where it wants to be, and the desktop has not heard it.
    wants: bool,
    /// Where it is, or wants to be.
    place: (i32, i32),
    /// The desktop's frame around it: top, bottom, left and right.
    frame: [i32; 4],
}

impl Item {
    fn say_place(&self) {
        self.resource.position(self.place.0, self.place.1);
    }

    fn say_frame(&self) {
        let [top, bottom, left, right] = self.frame;
        self.resource.frame_extents(top, bottom, left, right);
        self.say_place();
    }

    fn leave(&mut self) {
        if let Some(zone) = self.zone.take() {
            zone.item_left(&self.resource);
        }
    }
}

pub struct Zones {
    size: (i32, i32),
    zones: Vec<XxZoneV1>,
    /// By window.
    items: HashMap<ObjectId, Item>,
}

impl Zones {
    pub fn start(display: &DisplayHandle, size: (i32, i32)) -> Self {
        display.create_global::<State, XxZoneManagerV1, _>(1, ());
        Self {
            size,
            zones: Vec::new(),
            items: HashMap::new(),
        }
    }
}

impl State {
    /// The room windows have is another.
    pub(super) fn set_zone(&mut self, size: (i32, i32)) {
        if std::mem::replace(&mut self.zones.size, size) == size {
            return;
        }
        for zone in &self.zones.zones {
            zone.size(size.0, size.1);
        }
    }

    /// What was asked of a window's place counts from its commit on.
    pub(super) fn commit_zone(&mut self, surface: &WlSurface) {
        let Some(item) = self.zones.items.get_mut(&surface.id()) else {
            return;
        };
        let moved = item.next_place.take();
        if let Some(place) = moved {
            item.place = place;
        }
        match item.next_zone.take() {
            Some(Some(zone)) => {
                if item.zone.as_ref() != Some(&zone) {
                    item.leave();
                }
                zone.item_entered(&item.resource);
                item.zone = Some(zone);
                item.say_frame();
            }
            Some(None) => item.leave(),
            None => {}
        }
        if moved.is_some() {
            if item.zone.is_none() {
                item.resource.position_failed();
                return;
            }
            item.wants = true;
        }
        if let Some(id) = self.announced(surface) {
            self.publish_zone(id, surface);
        }
    }

    /// Tells the desktop where a window wants to be.
    pub(super) fn publish_zone(&mut self, id: u32, surface: &WlSurface) {
        let Some(item) = self.zones.items.get_mut(&surface.id()) else {
            return;
        };
        if std::mem::take(&mut item.wants) {
            let (x, y) = item.place;
            self.emit(Kind::Zoned, id, &[f64::from(x), f64::from(y)], &[]);
        }
    }

    /// The desktop put a window at `place`, or left it there.
    pub(super) fn zoned(&mut self, id: u32, place: (i32, i32)) {
        if let Some(item) = self.item_of(id) {
            item.place = place;
            item.say_place();
        }
    }

    /// The desktop's frame around a window is `frame` now.
    pub(super) fn framed(&mut self, id: u32, frame: [i32; 4]) {
        if let Some(item) = self.item_of(id)
            && std::mem::replace(&mut item.frame, frame) != frame
        {
            item.say_frame();
        }
    }

    fn item_of(&mut self, id: u32) -> Option<&mut Item> {
        let surface = &self.shown.get(&id)?.surface;
        self.zones
            .items
            .get_mut(&surface.id())
            .filter(|item| item.zone.is_some())
    }

    /// The window is gone.
    pub(super) fn end_zone_item(&mut self, surface: &WlSurface) {
        if let Some(mut item) = self.zones.items.remove(&surface.id()) {
            item.leave();
            item.resource.closed();
        }
    }

    fn new_zone(&mut self, zone: New<XxZoneV1>, init: &mut DataInit<'_, Self>) {
        let zone = init.init(zone, ());
        let (width, height) = self.zones.size;
        zone.size(width, height);
        zone.handle(format!("{}", zone.id()));
        zone.done();
        self.zones.zones.push(zone);
    }
}

impl GlobalDispatch<XxZoneManagerV1, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        manager: New<XxZoneManagerV1>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(manager, ());
    }
}

impl Dispatch<XxZoneManagerV1, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &XxZoneManagerV1,
        request: xx_zone_manager_v1::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        match request {
            xx_zone_manager_v1::Request::GetZoneItem { id, toplevel } => {
                let surface = state
                    .xdg_shell_state
                    .get_toplevel(&toplevel)
                    .map(|toplevel| toplevel.wl_surface().clone());
                let resource = init.init(id, surface.clone());
                let Some(surface) = surface else {
                    resource.closed();
                    return;
                };
                // A second one for the same window takes its place.
                if let Some(mut before) = state.zones.items.insert(
                    surface.id(),
                    Item {
                        resource,
                        zone: None,
                        next_zone: None,
                        next_place: None,
                        wants: false,
                        place: (0, 0),
                        frame: [0; 4],
                    },
                ) {
                    before.leave();
                    before.resource.closed();
                }
            }
            xx_zone_manager_v1::Request::GetZone { id, .. }
            | xx_zone_manager_v1::Request::GetZoneFromHandle { id, .. } => state.new_zone(id, init),
            _ => {}
        }
    }
}

impl Dispatch<XxZoneV1, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        zone: &XxZoneV1,
        request: xx_zone_v1::Request,
        (): &(),
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        let (item, next) = match request {
            xx_zone_v1::Request::AddItem { item } => (item, Some(zone.clone())),
            xx_zone_v1::Request::RemoveItem { item } => (item, None),
            _ => return,
        };
        let own = item
            .data::<Option<WlSurface>>()
            .and_then(Option::as_ref)
            .and_then(|surface| state.zones.items.get_mut(&surface.id()))
            .filter(|own| own.resource == item);
        if let Some(own) = own {
            own.next_zone = Some(next);
        }
    }

    fn destroyed(state: &mut Self, _: ClientId, zone: &XxZoneV1, (): &()) {
        state.zones.zones.retain(|each| each != zone);
        for item in state.zones.items.values_mut() {
            item.zone.take_if(|own| own == zone);
            item.next_zone
                .take_if(|next| next.as_ref().is_some_and(|next| next == zone));
        }
    }
}

impl Dispatch<XxZoneItemV1, Option<WlSurface>> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        resource: &XxZoneItemV1,
        request: xx_zone_item_v1::Request,
        surface: &Option<WlSurface>,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        if let xx_zone_item_v1::Request::SetPosition { x, y } = request
            && let Some(surface) = surface
            && let Some(item) = state
                .zones
                .items
                .get_mut(&surface.id())
                .filter(|item| item.resource == *resource)
        {
            item.next_place = Some((x, y));
        }
    }

    fn destroyed(
        state: &mut Self,
        _: ClientId,
        resource: &XxZoneItemV1,
        surface: &Option<WlSurface>,
    ) {
        let Some(surface) = surface else { return };
        let ours = state
            .zones
            .items
            .get(&surface.id())
            .is_some_and(|item| item.resource == *resource);
        if ours && let Some(mut item) = state.zones.items.remove(&surface.id()) {
            item.leave();
        }
    }
}
