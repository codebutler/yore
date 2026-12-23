//! Requests Smithay 0.7.1 takes at their word and must not: one that ends in a
//! panic there ends the desktop, and with it every program. Each is looked at
//! here first, and only then goes on to Smithay. When Smithay is updated,
//! what it has learned to refuse itself can go from here.

use smithay::reexports::wayland_protocols::wp::text_input::zv3::server::zwp_text_input_manager_v3::ZwpTextInputManagerV3;
use smithay::reexports::wayland_protocols::wp::text_input::zv3::server::zwp_text_input_v3::{
    self, ChangeCause, ContentHint, ContentPurpose, ZwpTextInputV3,
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_callback::WlCallback;
use smithay::reexports::wayland_server::protocol::wl_compositor::WlCompositor;
use smithay::reexports::wayland_server::protocol::wl_region::WlRegion;
use smithay::reexports::wayland_server::protocol::wl_shm::{self, WlShm};
use smithay::reexports::wayland_server::protocol::wl_shm_pool::{self, WlShmPool};
use smithay::reexports::wayland_server::protocol::wl_subcompositor::WlSubcompositor;
use smithay::reexports::wayland_server::protocol::wl_subsurface::{self, WlSubsurface};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, WEnum, delegate_dispatch,
    delegate_global_dispatch,
};
use smithay::wayland::compositor::{
    CompositorState, RegionUserData, SubsurfaceUserData, SurfaceUserData,
};
use smithay::wayland::shm::{ShmBufferUserData, ShmPoolUserData, ShmState};
use smithay::wayland::text_input::{TextInputManagerState, TextInputUserData};

use super::State;

/// Requests to an object go through `check`, then to Smithay. One `check`
/// gives nothing back for goes no further: its client was told why, or it was
/// nothing anybody has to know.
macro_rules! guarded {
    ($object:ty, $data:ty => $smithay:ty, $check:path) => {
        impl Dispatch<$object, $data> for State {
            fn request(
                state: &mut Self,
                client: &Client,
                object: &$object,
                request: <$object as Resource>::Request,
                data: &$data,
                display: &DisplayHandle,
                init: &mut DataInit<'_, Self>,
            ) {
                if let Some(request) = $check(object, request, data) {
                    <$smithay as Dispatch<$object, $data, Self>>::request(
                        state, client, object, request, data, display, init,
                    );
                }
            }

            fn destroyed(state: &mut Self, client: ClientId, object: &$object, data: &$data) {
                <$smithay as Dispatch<$object, $data, Self>>::destroyed(
                    state, client, object, data,
                );
            }
        }
    };
}

/// A pool of no size is not refused there, but unwrapped.
fn check_pool(
    pool: &WlShmPool,
    request: wl_shm_pool::Request,
    _: &ShmPoolUserData,
) -> Option<wl_shm_pool::Request> {
    if let wl_shm_pool::Request::Resize { size } = request
        && size <= 0
    {
        pool.post_error(wl_shm::Error::InvalidFd, "a pool has a size");
        return None;
    }
    Some(request)
}

/// A surface beside itself is taken out of the list, and put back past its end.
fn check_subsurface(
    subsurface: &WlSubsurface,
    request: wl_subsurface::Request,
    data: &SubsurfaceUserData,
) -> Option<wl_subsurface::Request> {
    if let wl_subsurface::Request::PlaceAbove { sibling }
    | wl_subsurface::Request::PlaceBelow { sibling } = &request
        && sibling == data.surface()
    {
        subsurface.post_error(
            wl_subsurface::Error::BadSurface,
            "a surface is not beside itself",
        );
        return None;
    }
    Some(request)
}

/// Values of a newer protocol, or of none, are unwrapped there: what a field
/// says of itself is a hint, so one nobody knows says nothing.
fn check_text_input(
    _: &ZwpTextInputV3,
    request: zwp_text_input_v3::Request,
    _: &TextInputUserData,
) -> Option<zwp_text_input_v3::Request> {
    use zwp_text_input_v3::Request;
    Some(match request {
        Request::SetTextChangeCause { cause } => Request::SetTextChangeCause {
            cause: WEnum::Value(cause.into_result().unwrap_or(ChangeCause::Other)),
        },
        Request::SetContentType { hint, purpose } => Request::SetContentType {
            hint: WEnum::Value(hint.into_result().unwrap_or(ContentHint::None)),
            purpose: WEnum::Value(purpose.into_result().unwrap_or(ContentPurpose::Normal)),
        },
        request => request,
    })
}

// The rest is what `delegate_shm!`, `delegate_compositor!` and
// `delegate_text_input_manager!` write, less the objects guarded above.

guarded!(WlShmPool, ShmPoolUserData => ShmState, check_pool);
delegate_global_dispatch!(State: [WlShm: ()] => ShmState);
delegate_dispatch!(State: [WlShm: ()] => ShmState);
delegate_dispatch!(State: [WlBuffer: ShmBufferUserData] => ShmState);

guarded!(WlSubsurface, SubsurfaceUserData => CompositorState, check_subsurface);
delegate_global_dispatch!(State: [WlCompositor: ()] => CompositorState);
delegate_global_dispatch!(State: [WlSubcompositor: ()] => CompositorState);
delegate_dispatch!(State: [WlCompositor: ()] => CompositorState);
delegate_dispatch!(State: [WlSurface: SurfaceUserData] => CompositorState);
delegate_dispatch!(State: [WlRegion: RegionUserData] => CompositorState);
delegate_dispatch!(State: [WlCallback: ()] => CompositorState);
delegate_dispatch!(State: [WlSubcompositor: ()] => CompositorState);

guarded!(ZwpTextInputV3, TextInputUserData => TextInputManagerState, check_text_input);
delegate_global_dispatch!(State: [ZwpTextInputManagerV3: ()] => TextInputManagerState);
delegate_dispatch!(State: [ZwpTextInputManagerV3: ()] => TextInputManagerState);
