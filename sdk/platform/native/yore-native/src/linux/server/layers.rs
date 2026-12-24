//! `zwlr_layer_shell_v1`: panels, launchers and wallpapers other programs
//! put on the desktop outside any window. The desktop is told what each asks
//! and answers with its size (`SIZE`); where it goes is the desktop's.

use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::protocol::wl_output::WlOutput;
use smithay::wayland::compositor::with_states;
use smithay::wayland::shell::wlr_layer::{
    KeyboardInteractivity, Layer, LayerSurface, LayerSurfaceCachedState, LayerSurfaceData,
    WlrLayerShellHandler, WlrLayerShellState,
};
use smithay::wayland::shell::xdg::PopupSurface;

use super::{Kind, Role, State};

/// What a layer surface asks, as the desktop is told it: `Kind::Layer`'s
/// `[4..14]`.
pub type Asked = [i32; 10];

pub fn was_configured(layer: &LayerSurface) -> bool {
    with_states(layer.wl_surface(), |states| {
        states
            .data_map
            .get::<LayerSurfaceData>()
            .and_then(|data| data.lock().ok().map(|data| data.initial_configure_sent))
            .unwrap_or(false)
    })
}

fn asked(layer: &LayerSurface) -> Asked {
    let state = with_states(layer.wl_surface(), |states| {
        *states
            .cached_state
            .get::<LayerSurfaceCachedState>()
            .current()
    });
    [
        match state.layer {
            Layer::Background => 0,
            Layer::Bottom => 1,
            Layer::Top => 2,
            Layer::Overlay => 3,
        },
        state.anchor.bits() as i32,
        state.exclusive_zone.into(),
        state.margin.top,
        state.margin.right,
        state.margin.bottom,
        state.margin.left,
        match state.keyboard_interactivity {
            KeyboardInteractivity::None => 0,
            KeyboardInteractivity::Exclusive => 1,
            KeyboardInteractivity::OnDemand => 2,
        },
        state.size.w,
        state.size.h,
    ]
}

impl State {
    /// Tells the desktop what the surface asks, when it is new or changed. A
    /// new one waits for its size before it draws.
    pub(super) fn commit_layer(&mut self, id: u32, layer: &LayerSurface) {
        let asked = asked(layer);
        let Some(shown) = self.shown.get_mut(&id) else {
            return;
        };
        if shown.asked != Some(asked) {
            shown.asked = Some(asked);
            let process = layer
                .wl_surface()
                .client()
                .and_then(|client| client.get_credentials(&self.display).ok())
                .map_or(0, |credentials| credentials.pid);
            let mut own = [0.0; 11];
            for (value, asked) in own.iter_mut().zip(asked) {
                *value = f64::from(asked);
            }
            own[10] = f64::from(process);
            self.emit(Kind::Layer, id, &own, &[]);
        }
        if was_configured(layer) {
            self.publish(id);
        }
    }
}

impl WlrLayerShellHandler for State {
    fn shell_state(&mut self) -> &mut WlrLayerShellState {
        &mut self.layer_shell_state
    }

    fn new_layer_surface(
        &mut self,
        surface: LayerSurface,
        _output: Option<WlOutput>,
        _layer: Layer,
        _namespace: String,
    ) {
        self.show(&surface.wl_surface().clone(), Role::Layer(surface));
    }

    /// `new_popup` came first and showed it; its parent is known only now.
    fn new_popup(&mut self, _parent: LayerSurface, _popup: PopupSurface) {}

    fn layer_destroyed(&mut self, surface: LayerSurface) {
        if let Some(id) = self.id_of(surface.wl_surface()) {
            self.unshow(id);
        }
    }
}

smithay::delegate_layer_shell!(State);
