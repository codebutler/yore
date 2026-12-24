//! Requests Smithay 0.7.1 takes at their word and must not: one that ends in a
//! panic there ends the desktop, and with it every program. Each is looked at
//! here first, and only then goes on to Smithay. When Smithay is updated,
//! what it has learned to refuse itself can go from here.

use std::fs::File;
use std::io::{self, Error, Write};
use std::os::fd::{FromRawFd, OwnedFd};
use std::os::unix::fs::FileExt;

use smithay::reexports::wayland_protocols::wp::text_input::zv3::server::zwp_text_input_manager_v3::ZwpTextInputManagerV3;
use smithay::reexports::wayland_protocols::wp::text_input::zv3::server::zwp_text_input_v3::{
    self, ChangeCause, ContentHint, ContentPurpose, ZwpTextInputV3,
};
use smithay::reexports::wayland_protocols_misc::zwp_virtual_keyboard_v1::server::zwp_virtual_keyboard_manager_v1::ZwpVirtualKeyboardManagerV1;
use smithay::reexports::wayland_protocols_misc::zwp_virtual_keyboard_v1::server::zwp_virtual_keyboard_v1::{
    self, ZwpVirtualKeyboardV1,
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_buffer::WlBuffer;
use smithay::reexports::wayland_server::protocol::wl_callback::WlCallback;
use smithay::reexports::wayland_server::protocol::wl_compositor::WlCompositor;
use smithay::reexports::wayland_server::protocol::wl_region::WlRegion;
use smithay::reexports::wayland_server::protocol::wl_shm::{self, WlShm};
use smithay::reexports::wayland_server::protocol::wl_shm_pool::{self, WlShmPool};
use smithay::reexports::wayland_server::protocol::wl_subcompositor::{self, WlSubcompositor};
use smithay::reexports::wayland_server::protocol::wl_subsurface::{self, WlSubsurface};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, Resource, WEnum, delegate_dispatch,
    delegate_global_dispatch,
};
use smithay::wayland::compositor::{
    CompositorState, RegionUserData, SubsurfaceUserData, SurfaceUserData, get_children, get_parent,
};
use smithay::wayland::shm::{ShmBufferUserData, ShmPoolUserData, ShmState};
use smithay::wayland::text_input::{TextInputManagerState, TextInputUserData};
use smithay::wayland::virtual_keyboard::{
    VirtualKeyboardManagerGlobalData, VirtualKeyboardManagerState, VirtualKeyboardUserData,
};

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

/// How many surfaces may be inside one another: far more than any program
/// has, and few enough for every walk of them, which calls itself for each.
pub(super) const DEEPEST: usize = 64;

/// Every surface of a tree is another call deeper there, on one stack.
fn check_nesting(
    subcompositor: &WlSubcompositor,
    request: wl_subcompositor::Request,
    (): &(),
) -> Option<wl_subcompositor::Request> {
    if let wl_subcompositor::Request::GetSubsurface {
        surface, parent, ..
    } = &request
    {
        let over = std::iter::successors(Some(parent.clone()), get_parent)
            .take(DEEPEST + 1)
            .count();
        let mut under = 0;
        let mut row = vec![surface.clone()];
        while !row.is_empty() && over + under <= DEEPEST {
            under += 1;
            row = row.iter().flat_map(get_children).collect();
        }
        if over + under > DEEPEST {
            subcompositor.post_error(
                wl_subcompositor::Error::BadParent,
                "too many surfaces inside one another",
            );
            return None;
        }
    }
    Some(request)
}

/// The highest number a key has on Linux (`KEY_MAX`).
const LAST_KEY: u32 = 0x2ff;

/// More than any keymap is.
const LARGEST_KEYMAP: u32 = 4 << 20;

/// A keymap is read there from the client's own file for as long as it says:
/// past the file's end that is a bus error, and the client can cut it at any
/// time. It gets a copy; one that cannot be made is left out, as it leaves out
/// one that makes no sense.
fn check_keymap(
    request: zwp_virtual_keyboard_v1::Request,
) -> Option<zwp_virtual_keyboard_v1::Request> {
    use zwp_virtual_keyboard_v1::Request;
    let Request::Keymap { format, fd, size } = request else {
        return Some(request);
    };
    match copy_of(&fd.into(), size) {
        Ok(fd) => Some(Request::Keymap { format, fd, size }),
        Err(error) => {
            eprintln!("[wayland] a virtual keyboard's keymap was not taken: {error}");
            None
        }
    }
}

impl Dispatch<ZwpVirtualKeyboardV1, VirtualKeyboardUserData<Self>> for State {
    fn request(
        state: &mut Self,
        client: &Client,
        object: &ZwpVirtualKeyboardV1,
        request: zwp_virtual_keyboard_v1::Request,
        data: &VirtualKeyboardUserData<Self>,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        let Some(mut request) = check_keymap(request) else {
            return;
        };
        // No program has a use for a key that no keyboard has.
        if matches!(request, zwp_virtual_keyboard_v1::Request::Key { key, .. } if key > LAST_KEY) {
            return;
        }
        state.virtual_types(client, object, &request);
        let pressed = matches!(
            request,
            zwp_virtual_keyboard_v1::Request::Key { state: 1, .. }
        );
        let key = match &mut request {
            // Its own time may be of another clock, and a held key's repeats
            // all have the first press's: SDL takes the release for as late as
            // the key was held, and repeats it that long once more.
            zwp_virtual_keyboard_v1::Request::Key { key, time, .. } => {
                *time = state.time();
                Some(*key)
            }
            _ => None,
        };
        let hand_on = |state: &mut Self| {
            <VirtualKeyboardManagerState as Dispatch<_, _, Self>>::request(
                state, client, object, request, data, display, init,
            );
        };
        match key {
            Some(key) => state.typed_back(client, key, pressed, hand_on),
            None => hand_on(state),
        }
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        object: &ZwpVirtualKeyboardV1,
        data: &VirtualKeyboardUserData<Self>,
    ) {
        state.virtual_keys.remove(&object.id());
        <VirtualKeyboardManagerState as Dispatch<_, _, Self>>::destroyed(
            state, client, object, data,
        );
    }
}

fn copy_of(theirs: &File, size: u32) -> io::Result<OwnedFd> {
    // Reading a pipe could wait without end.
    if !theirs.metadata()?.is_file() || size == 0 || size > LARGEST_KEYMAP {
        return Err(Error::other("it is no file of a keymap's size"));
    }
    let mut keymap = vec![0; size as usize];
    theirs.read_exact_at(&mut keymap, 0)?;
    let fd = unsafe { libc::memfd_create(c"yore-keymap".as_ptr(), libc::MFD_CLOEXEC) };
    if fd < 0 {
        return Err(Error::last_os_error());
    }
    let mut ours = unsafe { File::from_raw_fd(fd) };
    ours.write_all(&keymap)?;
    Ok(ours.into())
}

/// Values of a newer protocol, or of none, are unwrapped there: what a field
/// says of itself is a hint, so one nobody knows says nothing.
fn check_text_input(request: zwp_text_input_v3::Request) -> zwp_text_input_v3::Request {
    use zwp_text_input_v3::Request;
    match request {
        Request::SetTextChangeCause { cause } => Request::SetTextChangeCause {
            cause: WEnum::Value(cause.into_result().unwrap_or(ChangeCause::Other)),
        },
        Request::SetContentType { hint, purpose } => Request::SetContentType {
            hint: WEnum::Value(hint.into_result().unwrap_or(ContentHint::None)),
            purpose: WEnum::Value(purpose.into_result().unwrap_or(ContentPurpose::Normal)),
        },
        request => request,
    }
}

// The rest is what `delegate_shm!`, `delegate_compositor!`,
// `delegate_text_input_manager!` and `delegate_virtual_keyboard_manager!`
// write, less the objects guarded above.

guarded!(WlShmPool, ShmPoolUserData => ShmState, check_pool);
delegate_global_dispatch!(State: [WlShm: ()] => ShmState);
delegate_dispatch!(State: [WlShm: ()] => ShmState);
delegate_dispatch!(State: [WlBuffer: ShmBufferUserData] => ShmState);

guarded!(WlSubsurface, SubsurfaceUserData => CompositorState, check_subsurface);
guarded!(WlSubcompositor, () => CompositorState, check_nesting);
delegate_global_dispatch!(State: [WlCompositor: ()] => CompositorState);
delegate_global_dispatch!(State: [WlSubcompositor: ()] => CompositorState);
delegate_dispatch!(State: [WlCompositor: ()] => CompositorState);
delegate_dispatch!(State: [WlSurface: SurfaceUserData] => CompositorState);
delegate_dispatch!(State: [WlRegion: RegionUserData] => CompositorState);
delegate_dispatch!(State: [WlCallback: ()] => CompositorState);

/// A field that is turned off, or gone, is what stops an input method.
impl Dispatch<ZwpTextInputV3, TextInputUserData> for State {
    fn request(
        state: &mut Self,
        client: &Client,
        field: &ZwpTextInputV3,
        request: zwp_text_input_v3::Request,
        data: &TextInputUserData,
        display: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        let composed = state.composes();
        <TextInputManagerState as Dispatch<_, _, Self>>::request(
            state,
            client,
            field,
            check_text_input(request),
            data,
            display,
            init,
        );
        if composed && !state.composes() {
            state.method_stops();
        }
    }

    fn destroyed(
        state: &mut Self,
        client: ClientId,
        field: &ZwpTextInputV3,
        data: &TextInputUserData,
    ) {
        <TextInputManagerState as Dispatch<_, _, Self>>::destroyed(state, client, field, data);
        if !state.composes() {
            state.method_stops();
        }
    }
}
delegate_global_dispatch!(State: [ZwpTextInputManagerV3: ()] => TextInputManagerState);
delegate_dispatch!(State: [ZwpTextInputManagerV3: ()] => TextInputManagerState);

delegate_global_dispatch!(State: [ZwpVirtualKeyboardManagerV1: VirtualKeyboardManagerGlobalData] => VirtualKeyboardManagerState);
delegate_dispatch!(State: [ZwpVirtualKeyboardManagerV1: ()] => VirtualKeyboardManagerState);
