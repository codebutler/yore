//! Things dragged between programs, and between them and the desktop. Two
//! programs settle it among themselves; the desktop is told of the drag so
//! the pointer reaches whatever is under it, and may take or give files.

use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::os::fd::{AsFd, AsRawFd, FromRawFd, OwnedFd};
use std::path::PathBuf;
use std::time::Duration;

use smithay::input::Seat;
use smithay::input::pointer::GrabStartData;
use smithay::reexports::calloop::generic::Generic;
use smithay::reexports::calloop::timer::{TimeoutAction, Timer};
use smithay::reexports::calloop::{Interest, Mode as Trigger, PostAction, RegistrationToken};
use smithay::reexports::wayland_server::protocol::wl_data_device_manager::DndAction;
use smithay::reexports::wayland_server::protocol::wl_data_source::WlDataSource;
use smithay::reexports::wayland_server::protocol::wl_surface::WlSurface;
use smithay::reexports::wayland_server::{Client as WaylandClient, Resource};
use smithay::utils::SERIAL_COUNTER;
use smithay::wayland::selection::data_device::{
    ClientDndGrabHandler, ServerDndGrabHandler, SourceMetadata, start_dnd, with_source_metadata,
};

use super::apart::is_apart;
use super::clipboard::give;
use super::{Kind, Role, State, unsandboxed};

const FILES: &str = "text/uri-list";
/// Says the files come from Yore, whose apps move what they are given
/// (`client-drag.cc`).
const OWN: &str = "application/x-yore-files";
/// The most a list of dropped files may take.
const LIST_LIMIT: usize = 1 << 20;
/// How long a program may take to give them: it may still be writing them.
const PATIENCE: Duration = Duration::from_secs(10);

/// What is being dragged.
#[derive(Default)]
pub struct Drag {
    on: bool,
    source: Option<WlDataSource>,
    /// The program it comes from is one of Yore's.
    yore: bool,
    icon: Option<u32>,
    /// What ends the wait for its files, let go on the desktop.
    asked: Option<RegistrationToken>,
}

impl Drag {
    /// Whether it says its files are Yore's. Asked each time: a program may
    /// add a kind to what it is already dragging.
    fn says_own(&self) -> bool {
        self.source
            .as_ref()
            .is_some_and(|source| offers(source, OWN))
    }

    /// Said to be Yore's by another program: it reaches nobody, since what
    /// takes Yore's files moves them.
    pub(super) fn forged(&self) -> bool {
        !self.yore && self.says_own()
    }
}

fn pipe() -> std::io::Result<(OwnedFd, OwnedFd)> {
    let mut ends = [0; 2];
    if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // Safety: both were just made, and are nobody else's.
    Ok(unsafe { (OwnedFd::from_raw_fd(ends[0]), OwnedFd::from_raw_fd(ends[1])) })
}

impl State {
    /// Whether the pointer may be over `surface` now, for all that is dragged:
    /// whoever a drag only passes over is given it.
    pub(super) fn may_hear_drag(&self, surface: &WlSurface) -> bool {
        let is_apart = || surface.client().is_some_and(|client| is_apart(&client));
        !self.drag.forged() && !(self.drag.on && is_apart())
    }

    /// Whether a client is one of the desktop's own apps: it runs the program
    /// the desktop itself runs, outside any sandbox.
    fn is_yore(&self, client: &WaylandClient) -> bool {
        // An upgrade under a running program marks its old file so.
        let program = |path: std::io::Result<PathBuf>| {
            let path = path.ok()?.to_str()?.to_owned();
            Some(path.strip_suffix(" (deleted)").unwrap_or(&path).to_owned())
        };
        let own = program(std::env::current_exe());
        own.is_some()
            && unsandboxed(client)
            && client
                .get_credentials(&self.display)
                .is_ok_and(|who| own == program(fs::read_link(format!("/proc/{}/exe", who.pid))))
    }

    fn end_drag(&mut self, taken: bool) {
        let drag = std::mem::take(&mut self.drag);
        if let Some(icon) = drag.icon {
            self.unshow(icon);
        }
        self.emit(Kind::DragEnded, 0, &[f64::from(u8::from(taken))], &[]);
    }

    /// The desktop's own files are dragged from where the pointer is.
    pub(super) fn drag_files(&mut self, list: &[u8]) {
        self.leave();
        // The press that began it was the desktop's: programs are told of
        // none, but its release ends the drag.
        self.button(0, false);
        // Kept after the drop: a program may read it then.
        self.dragged = list.to_vec();
        self.drag.on = true;
        let start = GrabStartData {
            focus: None,
            button: 0x110,
            location: self.pointer.current_location(),
        };
        let (display, seat) = (self.display.clone(), self.seat.clone());
        start_dnd(
            &display,
            &seat,
            self,
            SERIAL_COUNTER.next_serial(),
            Some(start),
            None,
            SourceMetadata {
                mime_types: vec![FILES.into(), OWN.into()],
                dnd_action: DndAction::Copy | DndAction::Move,
            },
        );
        self.emit(Kind::DragStarted, 0, &[0.0, 0.0], &[]);
    }

    /// What a program drags is let go on the desktop: its files are asked for,
    /// and only then is it told that the drag is over. One told so first may
    /// throw away what it was about to give. The desktop always hears what came
    /// of it, if only that nothing did.
    pub(super) fn drop_here(&mut self) -> Result<(), String> {
        let asked = self.ask_files();
        if !matches!(asked, Ok(true)) {
            self.dropped_here(false, &[]);
        }
        asked.map(|_| ())
    }

    /// Asks what is dragged for its files; false when it has none to give.
    fn ask_files(&mut self) -> Result<bool, String> {
        if self.drag.asked.is_some() {
            return Ok(true);
        }
        let source = self
            .drag
            .source
            .clone()
            .filter(|source| source.is_alive() && !self.drag.forged() && offers(source, FILES));
        let Some(source) = source else {
            return Ok(false);
        };
        let own = self.drag.yore && self.drag.says_own();
        let (read, write) = pipe().map_err(|error| error.to_string())?;
        unsafe { libc::fcntl(read.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) };
        source.target(Some(FILES.into()));
        source.send(FILES.into(), write.as_fd());
        drop(write);
        let mut heard = Vec::new();
        let list = Generic::new(File::from(read), Interest::READ, Trigger::Level);
        let answer = self
            .handle
            .insert_source(list, move |_, file, state| {
                let mut part = [0; 8192];
                // Safety: the file is not dropped here.
                match unsafe { file.get_mut() }.read(&mut part) {
                    Ok(length) if length > 0 && heard.len() + length <= LIST_LIMIT => {
                        heard.extend_from_slice(&part[..length]);
                        Ok(PostAction::Continue)
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            ErrorKind::WouldBlock | ErrorKind::Interrupted
                        ) =>
                    {
                        Ok(PostAction::Continue)
                    }
                    ended => {
                        let whole = matches!(ended, Ok(0));
                        state.dropped_here(own, if whole { &heard } else { &[] });
                        Ok(PostAction::Remove)
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        let late = Timer::from_duration(PATIENCE);
        let limit = self
            .handle
            .insert_source(late, move |_, (), state| {
                state.handle.remove(answer);
                state.dropped_here(own, &[]);
                TimeoutAction::Drop
            })
            .map_err(|error| {
                self.handle.remove(answer);
                error.to_string()
            })?;
        self.drag.asked = Some(limit);
        Ok(true)
    }

    /// The program gave its files, or will not.
    fn dropped_here(&mut self, own: bool, list: &[u8]) {
        if let Some(limit) = self.drag.asked.take() {
            self.handle.remove(limit);
        }
        self.button(0, true);
        self.emit(Kind::Dropped, 0, &[f64::from(u8::from(own))], list);
    }
}

fn offers(source: &WlDataSource, kind: &str) -> bool {
    with_source_metadata(source, |data| {
        data.mime_types.iter().any(|mime| mime == kind)
    })
    .unwrap_or(false)
}

impl ClientDndGrabHandler for State {
    fn started(
        &mut self,
        source: Option<WlDataSource>,
        icon: Option<WlSurface>,
        _seat: Seat<Self>,
    ) {
        let files = source.as_ref().is_some_and(|source| offers(source, FILES));
        let icon = icon.map(|surface| {
            let id = self.show(&surface, Role::Icon);
            // Its picture may be there already.
            self.publish(id);
            id
        });
        let yore = source
            .as_ref()
            .and_then(Resource::client)
            .is_some_and(|client| self.is_yore(&client));
        self.drag = Drag {
            on: true,
            source,
            yore,
            icon,
            asked: None,
        };
        let own = [f64::from(icon.unwrap_or(0)), f64::from(u8::from(files))];
        self.emit(Kind::DragStarted, 0, &own, &[]);
    }

    fn dropped(&mut self, _target: Option<WlSurface>, validated: bool, _seat: Seat<Self>) {
        self.end_drag(validated);
    }
}

impl ServerDndGrabHandler for State {
    fn send(&mut self, mime_type: String, fd: OwnedFd, _seat: Seat<Self>) {
        if mime_type != FILES {
            return;
        }
        give(self.dragged.as_slice().into(), fd);
    }

    fn dropped(&mut self, _seat: Seat<Self>) {
        self.end_drag(true);
    }

    fn cancelled(&mut self, _seat: Seat<Self>) {
        self.end_drag(false);
    }
}
