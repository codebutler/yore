//! Which windows are modal: a program says so with `xdg_dialog` (SDL, Qt,
//! GTK 4), or, in GTK 3, with GTK's own protocol. A window that waits
//! for one hands it the keyboard, and a Yore app says so of its sheets.

use std::collections::HashSet;

use smithay::reexports::wayland_server::backend::{ClientId, ObjectId};
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{
    Client, DataInit, Dispatch, DisplayHandle, GlobalDispatch, New, Resource,
};
use smithay::wayland::shell::xdg::ToplevelSurface;
use smithay::wayland::shell::xdg::dialog::{XdgDialogHandler, XdgDialogState};

use super::{Kind, State};
use protocol::gtk_shell1::{self, GtkShell1};
use protocol::gtk_surface1::{self, GtkSurface1};

mod protocol {
    #![allow(clippy::all, clippy::pedantic, unused)]
    use wayland_server;
    use wayland_server::protocol::*;

    pub mod __interfaces {
        use wayland_server::protocol::__interfaces::*;
        wayland_scanner::generate_interfaces!("src/linux/server/gtk-shell.xml");
    }
    use self::__interfaces::*;

    wayland_scanner::generate_server_code!("src/linux/server/gtk-shell.xml");
}

pub struct Dialogs {
    _xdg: XdgDialogState,
    modal: HashSet<ObjectId>,
}

impl Dialogs {
    pub fn start(display: &DisplayHandle) -> Self {
        display.create_global::<State, GtkShell1, _>(1, ());
        Self {
            _xdg: XdgDialogState::new::<State>(display),
            modal: HashSet::new(),
        }
    }

    pub fn is_modal(&self, surface: &WlSurface) -> bool {
        self.modal.contains(&surface.id())
    }
}

impl State {
    fn set_modal(&mut self, surface: &WlSurface, on: bool) {
        let changed = if on {
            self.dialogs.modal.insert(surface.id())
        } else {
            self.dialogs.modal.remove(&surface.id())
        };
        if changed && let Some(id) = self.announced(surface) {
            self.publish_modal(id, surface);
        }
    }

    pub(super) fn publish_modal(&mut self, id: u32, surface: &WlSurface) {
        let on = self.dialogs.is_modal(surface);
        self.emit(Kind::Modal, id, &[f64::from(u8::from(on))], &[]);
    }
}

impl XdgDialogHandler for State {
    fn modal_changed(&mut self, toplevel: ToplevelSurface, is_modal: bool) {
        self.set_modal(toplevel.wl_surface(), is_modal);
    }
}

smithay::delegate_xdg_dialog!(State);

impl GlobalDispatch<GtkShell1, ()> for State {
    fn bind(
        _: &mut Self,
        _: &DisplayHandle,
        _: &Client,
        shell: New<GtkShell1>,
        (): &(),
        init: &mut DataInit<'_, Self>,
    ) {
        // No menu of the desktop's own takes a program's in.
        init.init(shell, ()).capabilities(0);
    }
}

impl Dispatch<GtkShell1, ()> for State {
    fn request(
        _: &mut Self,
        _: &Client,
        _: &GtkShell1,
        request: gtk_shell1::Request,
        (): &(),
        _: &DisplayHandle,
        init: &mut DataInit<'_, Self>,
    ) {
        if let gtk_shell1::Request::GetGtkSurface {
            gtk_surface,
            surface,
        } = request
        {
            init.init(gtk_surface, surface);
        }
    }
}

impl Dispatch<GtkSurface1, WlSurface> for State {
    fn request(
        state: &mut Self,
        _: &Client,
        _: &GtkSurface1,
        request: gtk_surface1::Request,
        surface: &WlSurface,
        _: &DisplayHandle,
        _: &mut DataInit<'_, Self>,
    ) {
        match request {
            gtk_surface1::Request::SetModal => state.set_modal(surface, true),
            gtk_surface1::Request::UnsetModal => state.set_modal(surface, false),
            _ => {}
        }
    }

    fn destroyed(state: &mut Self, _: ClientId, _: &GtkSurface1, surface: &WlSurface) {
        state.dialogs.modal.remove(&surface.id());
    }
}
