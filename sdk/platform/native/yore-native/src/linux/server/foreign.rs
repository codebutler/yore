//! `xdg_foreign`: a program names one of its windows with a handle, and
//! another makes a window of its own a dialog of it. The desktop itself reads
//! the same handles: a portal's caller says with one which of its windows a
//! picker is for, so only that window can get it.

use std::collections::HashMap;

use smithay::reexports::wayland_protocols::xdg::foreign::zv2::server::{
    zxdg_exported_v2::{self, ZxdgExportedV2},
    zxdg_exporter_v2::{self, ZxdgExporterV2},
    zxdg_imported_v2::{self, ZxdgImportedV2},
    zxdg_importer_v2::{self, ZxdgImporterV2},
};
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource,
};
use smithay::wayland::compositor::with_states;
use smithay::wayland::shell::xdg::{XdgShellHandler, XdgToplevelSurfaceData};

use super::State;

#[derive(Default)]
pub struct Foreign {
    /// The windows named, by their handles.
    exported: HashMap<String, WlSurface>,
    /// The windows that are dialogs of one named: `(the import, its window)`.
    children: Vec<(ZxdgImportedV2, WlSurface)>,
}

impl Foreign {
    pub fn start(display: &DisplayHandle) -> Self {
        display.create_global::<State, ZxdgExporterV2, _>(1, ());
        display.create_global::<State, ZxdgImporterV2, _>(1, ());
        Self::default()
    }

    /// The window `handle` names.
    pub fn named(&self, handle: &str) -> Option<&WlSurface> {
        self.exported.get(handle)
    }
}

/// 128 bits nobody can guess: having the handle is being told it.
fn new_handle() -> String {
    let mut bytes = [0u8; 16];
    let read = unsafe { libc::getrandom(bytes.as_mut_ptr().cast(), bytes.len(), 0) };
    assert_eq!(read, bytes.len() as isize, "the system has no random bytes");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn parent_of(surface: &WlSurface) -> Option<WlSurface> {
    with_states(surface, |states| {
        states
            .data_map
            .get::<XdgToplevelSurfaceData>()
            .and_then(|data| data.lock().ok().and_then(|data| data.parent.clone()))
    })
}

impl State {
    /// Makes `child` a dialog of `parent`, or of none. False when that would
    /// make a window its own ancestor.
    fn set_foreign_parent(&mut self, child: &WlSurface, parent: Option<&WlSurface>) -> bool {
        let mut above = parent.cloned();
        while let Some(surface) = above {
            if surface == *child {
                return false;
            }
            above = parent_of(&surface);
        }
        with_states(child, |states| {
            if let Some(data) = states.data_map.get::<XdgToplevelSurfaceData>()
                && let Ok(mut data) = data.lock()
            {
                data.parent = parent.cloned();
            }
        });
        let toplevel = self
            .xdg_shell_state
            .toplevel_surfaces()
            .iter()
            .find(|toplevel| toplevel.wl_surface() == child)
            .cloned();
        if let Some(toplevel) = toplevel {
            self.parent_changed(toplevel);
        }
        true
    }

    /// Ends what `gone` says of the windows it was used for.
    fn orphan(&mut self, gone: impl Fn(&ZxdgImportedV2, &WlSurface) -> bool) {
        let (ended, kept) = std::mem::take(&mut self.foreign.children)
            .into_iter()
            .partition(|(import, child)| gone(import, child));
        self.foreign.children = kept;
        for (_, child) in ended {
            if child.is_alive() {
                self.set_foreign_parent(&child, None);
            }
        }
    }
}

impl GlobalDispatch<ZxdgExporterV2, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<ZxdgExporterV2>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(resource, ());
    }
}

impl Dispatch<ZxdgExporterV2, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &ZxdgExporterV2,
        request: zxdg_exporter_v2::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let zxdg_exporter_v2::Request::ExportToplevel { id, surface } = request {
            let handle = new_handle();
            init.init(id, handle.clone()).handle(handle.clone());
            state.foreign.exported.insert(handle, surface);
        }
    }
}

impl Dispatch<ZxdgExportedV2, String> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &ZxdgExportedV2,
        _: zxdg_exported_v2::Request,
        _: &String,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
    }

    fn destroyed(state: &mut Self, _: ClientId, _: &ZxdgExportedV2, handle: &String) {
        state.foreign.exported.remove(handle);
        state.orphan(|import, _| import.data::<String>() == Some(handle));
    }
}

impl GlobalDispatch<ZxdgImporterV2, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        resource: New<ZxdgImporterV2>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        init.init(resource, ());
    }
}

impl Dispatch<ZxdgImporterV2, ()> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &ZxdgImporterV2,
        request: zxdg_importer_v2::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let zxdg_importer_v2::Request::ImportToplevel { id, handle } = request {
            let known = state.foreign.exported.contains_key(&handle);
            let imported = init.init(id, handle);
            if !known {
                imported.destroyed();
            }
        }
    }
}

impl Dispatch<ZxdgImportedV2, String> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        import: &ZxdgImportedV2,
        request: zxdg_imported_v2::Request,
        handle: &String,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        let zxdg_imported_v2::Request::SetParentOf { surface: child } = request else {
            return;
        };
        let Some(parent) = state.foreign.exported.get(handle).cloned() else {
            return;
        };
        if !state.set_foreign_parent(&child, Some(&parent)) {
            import.post_error(
                zxdg_imported_v2::Error::InvalidSurface,
                "a window cannot be its own dialog",
            );
            return;
        }
        state.foreign.children.retain(|(_, other)| *other != child);
        state.foreign.children.push((import.clone(), child));
    }

    fn destroyed(state: &mut Self, _: ClientId, import: &ZxdgImportedV2, _: &String) {
        state.orphan(|other, _| other == import);
    }
}
