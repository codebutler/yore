//! What clients ask through each protocol, turned into the desktop's events.

use smithay::backend::input::TabletToolDescriptor;
use smithay::backend::renderer::utils::on_commit_buffer_handler;
use smithay::input::pointer::{CursorImageStatus, CursorImageSurfaceData};
use smithay::input::{Seat, SeatHandler, SeatState};
use smithay::reexports::wayland_protocols::xdg::decoration::zv1::server::zxdg_toplevel_decoration_v1::Mode as XdgMode;
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_toplevel::{
    ResizeEdge, State as WindowState,
};
use smithay::reexports::wayland_protocols::xdg::shell::server::xdg_wm_base;
use smithay::reexports::wayland_protocols_misc::server_decoration::server::org_kde_kwin_server_decoration::{
    Mode as KdeMode, OrgKdeKwinServerDecoration,
};
pub use smithay::reexports::wayland_protocols_misc::server_decoration::server::org_kde_kwin_server_decoration_manager::Mode as KdeDefaultMode;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_output::WlOutput;
use smithay::reexports::wayland_server::protocol::wl_seat::WlSeat;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client as WaylandClient, Resource, WEnum};
use smithay::utils::{Logical, Point, Rectangle, SERIAL_COUNTER, Serial, Size};
use smithay::wayland::buffer::BufferHandler;
use smithay::wayland::compositor::{
    CompositorClientState, CompositorHandler, CompositorState, is_sync_subsurface,
    send_surface_state, with_states, with_surface_tree_downward, TraversalAction,
};
use smithay::wayland::fractional_scale::{FractionalScaleHandler, with_fractional_scale};
use smithay::wayland::output::OutputHandler;
use smithay::wayland::security_context::{
    SecurityContext, SecurityContextHandler, SecurityContextListenerSource,
};
use smithay::wayland::selection::data_device::{
    DataDeviceHandler, DataDeviceState, set_data_device_focus,
};
use smithay::wayland::selection::ext_data_control::{
    DataControlHandler as ExtDataControlHandler, DataControlState as ExtDataControlState,
};
use smithay::wayland::selection::primary_selection::{
    PrimarySelectionHandler, PrimarySelectionState, set_primary_focus,
};
use smithay::wayland::selection::wlr_data_control::{
    DataControlHandler as WlrDataControlHandler, DataControlState as WlrDataControlState,
};
use smithay::wayland::shell::kde::decoration::{KdeDecorationHandler, KdeDecorationState};
use smithay::wayland::shell::xdg::decoration::XdgDecorationHandler;
use smithay::wayland::shell::xdg::{
    PopupSurface, PositionerState, SurfaceCachedState, ToplevelSurface, XdgShellHandler,
    XdgShellState, XdgToplevelSurfaceData,
};
use smithay::wayland::shm::{ShmHandler, ShmState};
use smithay::wayland::tablet_manager::TabletSeatHandler;
use smithay::wayland::xdg_activation::{
    XdgActivationHandler, XdgActivationState, XdgActivationToken, XdgActivationTokenData,
};

use super::apart;
use super::contained::Contained;
use super::focus::Focus;
use super::{Client, Kept, Kind, Role, State, root_of, surfaces};

/// How many popups may be open from one another: more than any menu has, and
/// as many as the desktop can place in one go.
pub(super) const MOST_NESTED: usize = 32;

impl State {
    /// A surface tree has a new picture, or its first, or none any more.
    pub(super) fn publish(&mut self, id: u32) {
        let Some(shown) = self.shown.get(&id) else {
            return;
        };
        let surface = shown.surface.clone();
        let Some(buffer) = surfaces::root_size(&surface) else {
            if shown.announced {
                self.withdraw(id);
            }
            return;
        };
        let role = shown.role.clone();
        let geometry = surfaces::geometry(&surface);
        let (place, parent) = match &role {
            Role::Popup(popup) => (
                popup.with_pending_state(|state| state.geometry.loc),
                popup
                    .get_parent_surface()
                    .and_then(|parent| self.id_of(&parent))
                    .unwrap_or(0),
            ),
            Role::Candidates(popup) => (
                popup.location(),
                popup
                    .get_parent()
                    .and_then(|parent| self.id_of(&parent.surface))
                    .unwrap_or(0),
            ),
            Role::Icon | Role::Toplevel(_) | Role::Layer(_) => (Point::default(), 0),
        };
        let first = !shown.announced;
        let same = !first && shown.size == geometry.size && shown.place == place;
        if let Some(shown) = self.shown.get_mut(&id) {
            shown.announced = true;
            shown.size = geometry.size;
            shown.place = place;
        }
        if first {
            self.enter_output(&surface);
            if let Role::Toplevel(toplevel) = &role {
                self.announce(id, toplevel);
            }
        }
        if let Role::Toplevel(_) = &role {
            self.publish_limits(id, &surface, first);
            let reach = surfaces::reach(&surface, geometry, buffer);
            if let Some(shown) = self.shown.get_mut(&id)
                && std::mem::replace(&mut shown.reach, reach) != reach
            {
                self.emit(Kind::Reach, id, &reach.map(f64::from), &[]);
            }
        }
        if same {
            self.emit(Kind::Drawn, id, &[], &[]);
            return;
        }
        let own = [
            geometry.size.w,
            geometry.size.h,
            if matches!(role, Role::Icon) {
                -1
            } else {
                parent as i32
            },
            place.x,
            place.y,
            geometry.loc.x,
            geometry.loc.y,
            geometry.size.w,
            geometry.size.h,
            buffer.0,
            buffer.1,
        ]
        .map(f64::from);
        self.emit(Kind::Content, id, &own, &[]);
    }

    /// Everything known of a toplevel that has just got something to show.
    fn announce(&mut self, id: u32, toplevel: &ToplevelSurface) {
        // First: the rest is about a window the desktop knows.
        let process = toplevel
            .wl_surface()
            .client()
            .and_then(|client| client.get_credentials(&self.display).ok())
            .map_or(0, |credentials| credentials.pid);
        self.emit(Kind::Created, id, &[f64::from(process)], &[]);
        self.publish_title(id, toplevel);
        self.publish_app_id(id, toplevel);
        self.publish_parent(id, toplevel);
        self.publish_modal(id, toplevel.wl_surface());
        self.publish_zone(id, toplevel.wl_surface());
        if let Some(own_frame) = self.shown.get(&id).and_then(|shown| shown.own_frame) {
            self.emit(Kind::Decoration, id, &[f64::from(u8::from(own_frame))], &[]);
        }
        // Asked for before it had anything to show (`mpv --fs`).
        for (state, kind) in [
            (WindowState::Maximized, Kind::Maximize),
            (WindowState::Fullscreen, Kind::Fullscreen),
        ] {
            if toplevel.with_pending_state(|pending| pending.states.contains(state)) {
                self.emit(kind, id, &[1.0], &[]);
            }
        }
    }

    /// The client took its window's picture away; it may map it again.
    fn withdraw(&mut self, id: u32) {
        self.emit(Kind::Destroyed, id, &[], &[]);
        self.grabs.retain(|&grab| grab != id);
        if self.active == Some(id) {
            self.active = None;
        }
        self.focus_keyboard();
        if let Some(shown) = self.shown.get_mut(&id) {
            shown.announced = false;
            shown.placing = false;
            shown.asked = None;
            shown.limits = (Size::default(), Size::default());
            shown.reach = [0; 4];
            match &shown.role {
                Role::Toplevel(toplevel) => toplevel.reset_initial_configure_sent(),
                Role::Popup(popup) => popup.reset_initial_configure_sent(),
                // Smithay starts one over by itself.
                Role::Layer(_) | Role::Candidates(_) | Role::Icon => {}
            }
        }
    }

    /// Tells every surface of a tree where it is, and how sharp to be there;
    /// what one was told already is not said again.
    pub(super) fn enter_output(&self, surface: &WlSurface) {
        let scale = self.output.current_scale();
        with_surface_tree_downward(
            surface,
            (),
            |_, _, ()| TraversalAction::DoChildren(()),
            |surface, states, ()| {
                self.output.enter(surface);
                send_surface_state(
                    surface,
                    states,
                    scale.integer_scale(),
                    self.output.current_transform(),
                );
                with_fractional_scale(states, |fractional| {
                    fractional.set_preferred_scale(scale.fractional_scale());
                });
            },
            |_, _, ()| true,
        );
    }

    pub(super) fn announced(&self, surface: &WlSurface) -> Option<u32> {
        self.id_of(surface)
            .filter(|id| self.shown.get(id).is_some_and(|shown| shown.announced))
    }

    fn toplevel_text(
        toplevel: &ToplevelSurface,
        read: impl FnOnce(
            &smithay::wayland::shell::xdg::XdgToplevelSurfaceRoleAttributes,
        ) -> Option<String>,
    ) -> Option<String> {
        with_states(toplevel.wl_surface(), |states| {
            states
                .data_map
                .get::<XdgToplevelSurfaceData>()
                .and_then(|data| data.lock().ok().and_then(|data| read(&data)))
        })
    }

    fn publish_title(&mut self, id: u32, toplevel: &ToplevelSurface) {
        if let Some(title) = Self::toplevel_text(toplevel, |data| data.title.clone()) {
            self.emit(Kind::Title, id, &[], title.as_bytes());
        }
    }

    fn publish_app_id(&mut self, id: u32, toplevel: &ToplevelSurface) {
        if let Some(app) = apart::known_as(toplevel.wl_surface()) {
            self.emit(Kind::AppId, id, &[], app.as_bytes());
        } else if let Some(app) = Self::toplevel_text(toplevel, |data| data.app_id.clone()) {
            self.emit(Kind::AppId, id, &[], app.as_bytes());
        }
    }

    fn publish_parent(&mut self, id: u32, toplevel: &ToplevelSurface) {
        let parent = toplevel
            .parent()
            .and_then(|parent| self.id_of(&parent))
            .unwrap_or(0);
        self.emit(Kind::Parent, id, &[f64::from(parent)], &[]);
    }

    fn publish_limits(&mut self, id: u32, surface: &WlSurface, first: bool) {
        let limits: (Size<i32, Logical>, Size<i32, Logical>) = with_states(surface, |states| {
            let mut cached = states.cached_state.get::<SurfaceCachedState>();
            let current = cached.current();
            (current.min_size, current.max_size)
        });
        let Some(shown) = self.shown.get_mut(&id) else {
            return;
        };
        if shown.limits == limits && !(first && limits != Default::default()) {
            return;
        }
        shown.limits = limits;
        let own = [limits.0.w, limits.0.h, limits.1.w, limits.1.h].map(f64::from);
        self.emit(Kind::Limits, id, &own, &[]);
    }

    fn set_own_frame(&mut self, surface: &WlSurface, own_frame: bool) {
        let Some(id) = self.id_of(surface) else {
            return;
        };
        let Some(shown) = self.shown.get_mut(&id) else {
            return;
        };
        if shown.own_frame.replace(own_frame) != Some(own_frame) && shown.announced {
            self.emit(Kind::Decoration, id, &[f64::from(u8::from(own_frame))], &[]);
        }
    }

    fn set_xdg_mode(&mut self, toplevel: &ToplevelSurface, mode: XdgMode) {
        toplevel.with_pending_state(|state| state.decoration_mode = Some(mode));
        if toplevel.is_initial_configure_sent() {
            toplevel.send_pending_configure();
        }
        self.set_own_frame(toplevel.wl_surface(), mode == XdgMode::ClientSide);
    }

    fn ask_popup_place(&mut self, popup: &PopupSurface) {
        let Some(id) = self.id_of(popup.wl_surface()) else {
            return;
        };
        let parent = popup
            .get_parent_surface()
            .and_then(|parent| self.id_of(&parent))
            .unwrap_or(0);
        let at = popup.with_pending_state(|state| state.positioner.get_geometry());
        self.emit_popup_place(id, parent, at);
    }

    pub(super) fn emit_popup_place(&mut self, id: u32, parent: u32, at: Rectangle<i32, Logical>) {
        self.emit(
            Kind::PopupPlace,
            id,
            &[
                f64::from(parent),
                f64::from(at.loc.x),
                f64::from(at.loc.y),
                f64::from(at.size.w),
                f64::from(at.size.h),
            ],
            &[],
        );
    }

    /// Whether a popup's parents come to an end. Smithay lets one be opened
    /// from itself, or from what was opened from it, and the desktop places
    /// each in its parent.
    fn has_end(&self, popup: &PopupSurface) -> bool {
        let mut parent = popup.get_parent_surface();
        for _ in 0..=MOST_NESTED {
            let Some(surface) = parent else { return true };
            if surface == *popup.wl_surface() {
                return false;
            }
            let shown = self.id_of(&surface).and_then(|id| self.shown.get(&id));
            parent = match shown.map(|shown| &shown.role) {
                Some(Role::Popup(popup)) => popup.get_parent_surface(),
                _ => None,
            };
        }
        false
    }

    /// The desktop moves or sizes the window from here: the pointer is taken
    /// from the client until the button is let go.
    fn take_pointer(&mut self) {
        let time = self.time();
        let pointer = self.pointer.clone();
        pointer.unset_grab(self, SERIAL_COUNTER.next_serial(), time);
        self.leave();
    }

    fn show_cursor_surface(&mut self, surface: &WlSurface) {
        let hotspot = with_states(surface, |states| {
            states
                .data_map
                .get::<CursorImageSurfaceData>()
                .and_then(|data| data.lock().ok().map(|data| data.hotspot))
                .unwrap_or_default()
        });
        if let Some((width, height, pixels)) = surfaces::cursor_pixels(surface) {
            let own = [width, height, hotspot.x, hotspot.y].map(f64::from);
            self.emit(Kind::CursorImage, 0, &own, &pixels);
        }
    }
}

impl CompositorHandler for State {
    fn compositor_state(&mut self) -> &mut CompositorState {
        &mut self.compositor_state
    }

    fn client_compositor_state<'a>(&self, client: &'a WaylandClient) -> &'a CompositorClientState {
        client
            .get_data::<Client>()
            .map(|client| &client.compositor)
            .expect("every client is inserted with its data")
    }

    /// The tree was told where it is when it came to show something.
    fn new_subsurface(&mut self, surface: &WlSurface, parent: &WlSurface) {
        if self.announced(&root_of(parent)).is_some() {
            self.enter_output(surface);
        }
    }

    fn commit(&mut self, surface: &WlSurface) {
        on_commit_buffer_handler::<Self>(surface);
        if is_sync_subsurface(surface) {
            return;
        }
        let root = root_of(surface);
        let Some(id) = self.id_of(&root) else {
            if self.cursor.as_ref() == Some(&root) {
                self.show_cursor_surface(&root);
            }
            // Nothing is drawn for it, so nothing else would let it go on.
            self.send_frames_soon(root);
            return;
        };
        self.commit_zone(&root);
        match self.shown.get(&id).map(|shown| shown.role.clone()) {
            Some(Role::Toplevel(toplevel)) if !toplevel.is_initial_configure_sent() => {
                toplevel.send_configure();
            }
            Some(Role::Popup(popup)) if !popup.is_initial_configure_sent() => {
                if let Some(shown) = self.shown.get_mut(&id)
                    && !std::mem::replace(&mut shown.placing, true)
                {
                    self.ask_popup_place(&popup);
                }
            }
            Some(Role::Candidates(popup)) => self.draw_candidates(id, &popup),
            Some(Role::Layer(layer)) => self.commit_layer(id, &layer),
            Some(_) => self.publish(id),
            None => {}
        }
    }

    fn destroyed(&mut self, surface: &WlSurface) {
        if self.cursor.as_ref() == Some(surface) {
            self.cursor = None;
        }
        if let Some(id) = self.id_of(surface) {
            self.unshow(id);
        }
    }
}

impl BufferHandler for State {
    fn buffer_destroyed(&mut self, _buffer: &WlBuffer) {}
}

impl ShmHandler for State {
    fn shm_state(&self) -> &ShmState {
        &self.shm_state
    }
}

impl XdgShellHandler for State {
    fn xdg_shell_state(&mut self) -> &mut XdgShellState {
        &mut self.xdg_shell_state
    }

    fn new_toplevel(&mut self, surface: ToplevelSurface) {
        self.show(&surface.wl_surface().clone(), Role::Toplevel(surface));
    }

    fn new_popup(&mut self, surface: PopupSurface, positioner: PositionerState) {
        if !self.has_end(&surface) {
            surface.xdg_popup().post_error(
                xdg_wm_base::Error::InvalidPopupParent,
                "a popup is opened from a window, through others or not",
            );
            return;
        }
        surface.with_pending_state(|state| state.geometry = positioner.get_geometry());
        self.show(&surface.wl_surface().clone(), Role::Popup(surface));
    }

    fn reposition_request(
        &mut self,
        surface: PopupSurface,
        positioner: PositionerState,
        token: u32,
    ) {
        surface.with_pending_state(|state| {
            state.geometry = positioner.get_geometry();
            state.positioner = positioner;
        });
        surface.send_repositioned(token);
        self.ask_popup_place(&surface);
    }

    /// A popup holds the keyboard only when the user's own input opened it, in
    /// the active window's program or from a panel; any other is told it is over.
    fn grab(&mut self, surface: PopupSurface, _seat: WlSeat, serial: Serial) {
        if let Some(id) = self.id_of(surface.wl_surface()) {
            let client = self.client_of(surface.wl_surface());
            if self.shut
                || !self.answers_input(serial, surface.wl_surface())
                || !(self.has_panel(client) || self.is_active_client(client))
            {
                surface.send_popup_done();
                return;
            }
            self.grabs.retain(|&grab| grab != id);
            self.grabs.push(id);
            self.focus_keyboard();
        }
    }

    fn move_request(&mut self, surface: ToplevelSurface, _seat: WlSeat, serial: Serial) {
        if !self.answers_input(serial, surface.wl_surface()) {
            return;
        }
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.take_pointer();
            self.emit(Kind::Move, id, &[], &[]);
        }
    }

    fn resize_request(
        &mut self,
        surface: ToplevelSurface,
        _seat: WlSeat,
        serial: Serial,
        edges: ResizeEdge,
    ) {
        if !self.answers_input(serial, surface.wl_surface()) {
            return;
        }
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.take_pointer();
            self.emit(Kind::Resize, id, &[f64::from(edges as u32)], &[]);
        }
    }

    fn maximize_request(&mut self, surface: ToplevelSurface) {
        surface.with_pending_state(|state| state.states.set(WindowState::Maximized));
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.emit(Kind::Maximize, id, &[1.0], &[]);
        }
    }

    fn unmaximize_request(&mut self, surface: ToplevelSurface) {
        surface.with_pending_state(|state| state.states.unset(WindowState::Maximized));
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.emit(Kind::Maximize, id, &[0.0], &[]);
        }
    }

    fn fullscreen_request(&mut self, surface: ToplevelSurface, _output: Option<WlOutput>) {
        surface.with_pending_state(|state| state.states.set(WindowState::Fullscreen));
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.emit(Kind::Fullscreen, id, &[1.0], &[]);
        }
    }

    fn unfullscreen_request(&mut self, surface: ToplevelSurface) {
        surface.with_pending_state(|state| state.states.unset(WindowState::Fullscreen));
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.emit(Kind::Fullscreen, id, &[0.0], &[]);
        }
    }

    fn minimize_request(&mut self, surface: ToplevelSurface) {
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.emit(Kind::Minimize, id, &[], &[]);
        }
    }

    fn show_window_menu(
        &mut self,
        surface: ToplevelSurface,
        _seat: WlSeat,
        serial: Serial,
        location: Point<i32, Logical>,
    ) {
        if !self.answers_input(serial, surface.wl_surface()) {
            return;
        }
        if let Some(id) = self.announced(surface.wl_surface()) {
            let own = [f64::from(location.x), f64::from(location.y)];
            self.emit(Kind::WindowMenu, id, &own, &[]);
        }
    }

    fn title_changed(&mut self, surface: ToplevelSurface) {
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.publish_title(id, &surface);
        }
    }

    fn app_id_changed(&mut self, surface: ToplevelSurface) {
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.publish_app_id(id, &surface);
        }
    }

    fn parent_changed(&mut self, surface: ToplevelSurface) {
        if let Some(id) = self.announced(surface.wl_surface()) {
            self.publish_parent(id, &surface);
        }
    }

    fn toplevel_destroyed(&mut self, surface: ToplevelSurface) {
        self.end_zone_item(surface.wl_surface());
        if let Some(id) = self.id_of(surface.wl_surface()) {
            self.unshow(id);
        }
    }

    fn popup_destroyed(&mut self, surface: PopupSurface) {
        if let Some(id) = self.id_of(surface.wl_surface()) {
            self.unshow(id);
        }
    }
}

impl XdgDecorationHandler for State {
    /// The desktop's own frame, unless the client asks to draw one.
    fn new_decoration(&mut self, toplevel: ToplevelSurface) {
        self.set_xdg_mode(&toplevel, XdgMode::ServerSide);
    }

    fn request_mode(&mut self, toplevel: ToplevelSurface, mode: XdgMode) {
        self.set_xdg_mode(&toplevel, mode);
    }

    fn unset_mode(&mut self, toplevel: ToplevelSurface) {
        self.set_xdg_mode(&toplevel, XdgMode::ServerSide);
    }
}

/// GTK 3's way of asking the same.
impl KdeDecorationHandler for State {
    fn kde_decoration_state(&self) -> &KdeDecorationState {
        &self.kde_decoration_state
    }

    fn request_mode(
        &mut self,
        surface: &WlSurface,
        decoration: &OrgKdeKwinServerDecoration,
        mode: WEnum<KdeMode>,
    ) {
        if let WEnum::Value(mode) = mode {
            decoration.mode(mode);
            self.set_own_frame(surface, mode != KdeMode::Server);
        }
    }
}

impl SeatHandler for State {
    type KeyboardFocus = Focus;
    type PointerFocus = WlSurface;
    type TouchFocus = WlSurface;

    fn seat_state(&mut self) -> &mut SeatState<Self> {
        &mut self.seat_state
    }

    fn focus_changed(&mut self, seat: &Seat<Self>, focused: Option<&Focus>) {
        let client = self.told_of_copies(focused.map(|focus| &focus.0));
        set_data_device_focus(&self.display, seat, client.clone());
        set_primary_focus(&self.display, seat, client);
    }

    fn cursor_image(&mut self, _seat: &Seat<Self>, image: CursorImageStatus) {
        self.cursor = None;
        match image {
            CursorImageStatus::Hidden => self.emit(Kind::Cursor, 0, &[], b"none"),
            CursorImageStatus::Named(icon) => {
                self.emit(Kind::Cursor, 0, &[], icon.name().as_bytes());
            }
            CursorImageStatus::Surface(surface) => {
                self.show_cursor_surface(&surface);
                self.cursor = Some(surface);
            }
        }
    }
}

impl TabletSeatHandler for State {
    fn tablet_tool_image(&mut self, _tool: &TabletToolDescriptor, _image: CursorImageStatus) {}
}

/// Whether the client made the token in answer to the user's input.
struct Earned(bool);

impl XdgActivationHandler for State {
    fn activation_state(&mut self) -> &mut XdgActivationState {
        &mut self.xdg_activation_state
    }

    /// A client's own token brings a window forward by itself only when it made
    /// it in answer to the user's input. With another it only says which window
    /// it would have there. (The desktop's tokens do not come here.)
    fn token_created(&mut self, _token: XdgActivationToken, data: XdgActivationTokenData) -> bool {
        let earned = match (data.serial, &data.surface) {
            (Some((serial, _)), Some(surface)) => self.answers_input(serial, surface),
            _ => false,
        };
        data.user_data
            .insert_if_missing_threadsafe(|| Earned(earned));
        self.xdg_activation_state
            .retain_tokens(|_, data| data.timestamp.elapsed().as_secs() < 60);
        true
    }

    fn request_activation(
        &mut self,
        token: XdgActivationToken,
        data: XdgActivationTokenData,
        surface: WlSurface,
    ) {
        self.xdg_activation_state.remove_token(&token);
        if data.timestamp.elapsed().as_secs() < 60
            && let Some(id) = self.announced(&root_of(&surface))
        {
            let earned = data.user_data.get::<Earned>().is_none_or(|by| by.0);
            self.emit(Kind::FocusRequested, id, &[f64::from(earned)], &[]);
        }
    }
}

impl FractionalScaleHandler for State {
    fn new_fractional_scale(&mut self, surface: WlSurface) {
        let scale = self.output.current_scale().fractional_scale();
        with_states(&surface, |states| {
            with_fractional_scale(states, |fractional| fractional.set_preferred_scale(scale));
        });
    }
}

impl SecurityContextHandler for State {
    /// A sandbox (Flatpak, or Yore's own) made a socket for its program.
    fn context_created(&mut self, source: SecurityContextListenerSource, of: SecurityContext) {
        let ours = of.sandbox_engine.as_deref().and_then(apart::pastes_with);
        let kept = ours.map_or(Kept::Sandboxed, |with| {
            Kept::Apart(of.app_id.unwrap_or_default().into(), with)
        });
        let source = Contained::new(source, "a sandbox's socket", false);
        let listening = self.handle.insert_source(source, move |stream, (), state| {
            if let Err(error) = state.admit(stream, kept.clone()) {
                eprintln!("[wayland] a sandboxed client could not connect: {error}");
            }
        });
        if let Err(error) = listening {
            eprintln!("[wayland] a sandbox's socket could not be served: {error}");
        }
    }
}

impl DataDeviceHandler for State {
    fn data_device_state(&self) -> &DataDeviceState {
        &self.data_device_state
    }
}

impl PrimarySelectionHandler for State {
    fn primary_selection_state(&self) -> &PrimarySelectionState {
        &self.primary_selection_state
    }
}

impl WlrDataControlHandler for State {
    fn data_control_state(&self) -> &WlrDataControlState {
        &self.wlr_data_control_state
    }
}

impl ExtDataControlHandler for State {
    fn data_control_state(&self) -> &ExtDataControlState {
        &self.ext_data_control_state
    }
}

impl OutputHandler for State {}

smithay::delegate_xdg_shell!(State);
smithay::delegate_xdg_decoration!(State);
smithay::delegate_kde_decoration!(State);
smithay::delegate_tablet_manager!(State);
smithay::delegate_cursor_shape!(State);
smithay::delegate_output!(State);
smithay::delegate_data_control!(State);
smithay::delegate_ext_data_control!(State);
smithay::delegate_xdg_activation!(State);
smithay::delegate_viewporter!(State);
smithay::delegate_fractional_scale!(State);
smithay::delegate_presentation!(State);
smithay::delegate_single_pixel_buffer!(State);
smithay::delegate_security_context!(State);
