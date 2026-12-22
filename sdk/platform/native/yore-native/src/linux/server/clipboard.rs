//! The clipboard, as the desktop itself reads and writes it: what a program
//! copied, and what the desktop copied for programs to paste. Programs give
//! theirs to each other without it.

use std::fs::File;
use std::io::Write;
use std::os::fd::{FromRawFd, IntoRawFd, OwnedFd, RawFd};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

use smithay::input::Seat;
use smithay::reexports::wayland_server::Resource;
use smithay::reexports::wayland_server::backend::ClientId;
use smithay::wayland::selection::data_device::{
    SelectionRequestError, clear_data_device_selection, request_data_device_client_selection,
    set_data_device_focus, set_data_device_selection,
};
use smithay::wayland::selection::{SelectionHandler, SelectionSource, SelectionTarget};

use super::{Kind, State};

/// Data by its MIME type.
pub type Offer = Arc<Vec<(String, Arc<[u8]>)>>;

#[derive(Default)]
pub struct Clipboard {
    /// What it can be pasted as.
    types: Vec<String>,
    /// The program in front when it was copied: most often whose it is.
    holder: Option<ClientId>,
    /// The desktop's own, while that is what is there.
    own: Option<Offer>,
    /// The desktop's next, as it is put together.
    next: Vec<(String, Arc<[u8]>)>,
}

/// A program left: what it had copied may have gone with it.
pub static SOMEONE_LEFT: AtomicBool = AtomicBool::new(false);

/// Gives `data` to whoever reads `fd`, however slowly.
fn give(data: Arc<[u8]>, fd: OwnedFd) {
    let writing = thread::Builder::new()
        .name("yore-clipboard".into())
        .spawn(move || {
            // The reader may have had enough.
            let _ = File::from(fd).write_all(&data);
        });
    if let Err(error) = writing {
        eprintln!("[wayland] the clipboard was not given: {error}");
    }
}

fn find<'a>(offer: &'a Offer, mime: &str) -> Option<&'a Arc<[u8]>> {
    offer
        .iter()
        .find(|(name, _)| name == mime)
        .map(|(_, data)| data)
}

impl State {
    pub(super) fn copy_next(&mut self, mime: String, data: &[u8]) {
        self.clipboard.next.push((mime, data.into()));
    }

    /// Puts what `copy_next` gathered on the clipboard; nothing clears it.
    pub(super) fn copy(&mut self) {
        let next = std::mem::take(&mut self.clipboard.next);
        let types: Vec<String> = next.iter().map(|(mime, _)| mime.clone()).collect();
        let (display, seat) = (self.display.clone(), self.seat.clone());
        self.clipboard.types.clone_from(&types);
        if next.is_empty() {
            self.clipboard.own = None;
            clear_data_device_selection(&display, &seat);
            return;
        }
        let offer: Offer = Arc::new(next);
        self.clipboard.own = Some(offer.clone());
        set_data_device_selection::<Self>(&display, &seat, types, offer);
    }

    pub(super) fn clipboard_types(&self) -> String {
        self.clipboard.types.join("\n")
    }

    /// The end of a pipe the clipboard's data of type `mime` comes out of;
    /// none when there is no such data.
    pub(super) fn paste(&mut self, mime: &str) -> Result<Option<RawFd>, String> {
        let mut ends = [0; 2];
        if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let [from, to] = ends.map(|end| unsafe { OwnedFd::from_raw_fd(end) });
        if let Some(own) = &self.clipboard.own {
            let Some(data) = find(own, mime) else {
                return Ok(None);
            };
            give(data.clone(), to);
        } else if request_data_device_client_selection(&self.seat, mime.to_string(), to).is_err() {
            return Ok(None);
        }
        // Only the reader's end: a program may write as it likes.
        let from = from.into_raw_fd();
        unsafe { libc::fcntl(from, libc::F_SETFL, libc::O_NONBLOCK) };
        Ok(Some(from))
    }

    /// Tells the desktop when a program took what it had copied along.
    pub(super) fn look_after_clipboard(&mut self) {
        if !SOMEONE_LEFT.swap(false, Ordering::Relaxed)
            || self.clipboard.own.is_some()
            || self.clipboard.types.is_empty()
        {
            return;
        }
        if self.holder_left() || self.selection_left() {
            self.clipboard.types.clear();
            let (display, seat) = (self.display.clone(), self.seat.clone());
            clear_data_device_selection(&display, &seat);
            self.emit(Kind::Copied, 0, &[1.0], &[]);
        }
    }

    /// Whether the program that was in front when something was copied is gone.
    fn holder_left(&self) -> bool {
        self.clipboard.holder.as_ref().is_some_and(|holder| {
            self.display
                .backend_handle()
                .get_client_data(holder.clone())
                .is_err()
        })
    }

    /// Whether what was copied went with its program, whichever that was.
    fn selection_left(&mut self) -> bool {
        // Smithay lets go of a dead program's when the focus changes. It goes
        // to nobody and back, never to another program: having it is being
        // offered what was copied. With nobody in front this waits.
        let focus = self
            .keyboard
            .current_focus()
            .and_then(|surface| surface.client());
        if focus.is_none() {
            SOMEONE_LEFT.store(true, Ordering::Relaxed);
            return false;
        }
        let (display, seat) = (self.display.clone(), self.seat.clone());
        set_data_device_focus(&display, &seat, None);
        set_data_device_focus(&display, &seat, focus);
        let Ok(nowhere) = File::options().write(true).open("/dev/null") else {
            return false;
        };
        let asked =
            request_data_device_client_selection(&self.seat, String::new(), nowhere.into());
        matches!(asked, Err(SelectionRequestError::NoSelection))
    }
}

impl SelectionHandler for State {
    type SelectionUserData = Offer;

    fn new_selection(
        &mut self,
        ty: SelectionTarget,
        source: Option<SelectionSource>,
        _: Seat<Self>,
    ) {
        if ty != SelectionTarget::Clipboard {
            return;
        }
        self.clipboard.own = None;
        self.clipboard.holder = self
            .keyboard
            .current_focus()
            .and_then(|surface| surface.client())
            .map(|client| client.id());
        self.clipboard.types = source.map(|source| source.mime_types()).unwrap_or_default();
        let types = self.clipboard_types();
        self.emit(Kind::Copied, 0, &[0.0], types.as_bytes());
    }

    fn send_selection(
        &mut self,
        ty: SelectionTarget,
        mime: String,
        fd: OwnedFd,
        _: Seat<Self>,
        offer: &Offer,
    ) {
        if ty == SelectionTarget::Clipboard
            && let Some(data) = find(offer, &mime)
        {
            give(data.clone(), fd);
        }
    }
}
