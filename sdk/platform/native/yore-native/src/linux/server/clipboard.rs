//! The clipboard, as the desktop itself reads and writes it: what a program
//! copied, and what the desktop copied for programs to paste. Programs give
//! theirs to each other without it.

use std::ffi::c_int;
use std::fs::File;
use std::io::{ErrorKind, Write};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use smithay::input::Seat;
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
    /// The desktop's own, while that is what is there.
    own: Option<Offer>,
    /// The desktop's next, as it is put together.
    next: Vec<(String, Arc<[u8]>)>,
    /// Counts the copies.
    copies: u64,
    /// The last copy of a program kept apart: whose, and which one it was.
    pub(super) apart: Option<(u32, u64)>,
    /// A program left: what it had copied may have gone with it.
    pub(super) someone_left: Arc<AtomicBool>,
}

impl Clipboard {
    pub(super) fn types(&self) -> &[String] {
        &self.types
    }

    /// Which copy it is that is there now.
    pub(super) fn copy(&self) -> u64 {
        self.copies
    }
}

/// How much is being given now: a thread each.
static GIVING: AtomicUsize = AtomicUsize::new(0);
/// With more than this many, one whose reader takes nothing for `PATIENCE` is
/// given up: a program that asks and does not read has no thread for good.
const CROWD: usize = 16;
/// More than this many are never given at once.
const MOST: usize = 128;
const PATIENCE: Duration = Duration::from_secs(10);

/// Gives `data` to whoever reads `fd`, however slowly.
pub(super) fn give(data: Arc<[u8]>, fd: OwnedFd) {
    let giving = Giving::start();
    if GIVING.load(Ordering::Relaxed) > MOST {
        eprintln!("[wayland] too many programs are reading what they asked for");
        return;
    }
    let writing = thread::Builder::new()
        .name("yore-clipboard".into())
        .spawn(move || {
            let _giving = giving;
            let mut file = File::from(fd);
            // As much as a pipe that takes anything takes without waiting.
            for part in data.chunks(libc::PIPE_BUF) {
                // The reader may have had enough.
                if !awaits(&file, PATIENCE) || file.write_all(part).is_err() {
                    return;
                }
            }
        });
    if let Err(error) = writing {
        eprintln!("[wayland] what a program asked for was not given: {error}");
    }
}

/// Waits until `file` takes more; no after `patience` in a crowd.
fn awaits(file: &File, patience: Duration) -> bool {
    let patience = c_int::try_from(patience.as_millis()).unwrap_or(c_int::MAX);
    let mut ready = libc::pollfd {
        fd: file.as_raw_fd(),
        events: libc::POLLOUT,
        revents: 0,
    };
    loop {
        match unsafe { libc::poll(&raw mut ready, 1, patience) } {
            0 if GIVING.load(Ordering::Relaxed) > CROWD => return false,
            0 => {}
            -1 if std::io::Error::last_os_error().kind() == ErrorKind::Interrupted => {}
            // One that takes nothing any more says so when it is written to.
            _ => return true,
        }
    }
}

/// Counted in `GIVING` until it is dropped.
struct Giving;

impl Giving {
    fn start() -> Self {
        GIVING.fetch_add(1, Ordering::Relaxed);
        Self
    }
}

impl Drop for Giving {
    fn drop(&mut self) {
        GIVING.fetch_sub(1, Ordering::Relaxed);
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
        self.clipboard.copies += 1;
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
        if !self.give_copied(mime, to) {
            return Ok(None);
        }
        // Only the reader's end: a program may write as it likes.
        let from = from.into_raw_fd();
        unsafe { libc::fcntl(from, libc::F_SETFL, libc::O_NONBLOCK) };
        Ok(Some(from))
    }

    /// Gives the clipboard's data of type `mime` to whoever reads `to`; false
    /// when there is no such data.
    pub(super) fn give_copied(&self, mime: &str, to: OwnedFd) -> bool {
        match &self.clipboard.own {
            Some(own) => match find(own, mime) {
                Some(data) => {
                    give(data.clone(), to);
                    true
                }
                None => false,
            },
            None => request_data_device_client_selection(&self.seat, mime.to_string(), to).is_ok(),
        }
    }

    /// Tells the desktop when a program took what it had copied along.
    pub(super) fn look_after_clipboard(&mut self) {
        if !self.clipboard.someone_left.swap(false, Ordering::Relaxed)
            || self.clipboard.own.is_some()
            || self.clipboard.types.is_empty()
        {
            return;
        }
        if self.selection_left() {
            self.clipboard.types.clear();
            self.clipboard.copies += 1;
            let (display, seat) = (self.display.clone(), self.seat.clone());
            clear_data_device_selection(&display, &seat);
            self.emit(Kind::Copied, 0, &[1.0], &[]);
        }
    }

    /// Whether what was copied went with its program, whichever that was: the
    /// one in front when it was copied may be another (`wl-copy`).
    fn selection_left(&mut self) -> bool {
        if self.selection_is_gone() {
            return true;
        }
        // Smithay lets go of a dead program's when the focus changes. It goes
        // to a connection of our own and back, never to another program: having
        // it is being offered what was copied.
        let (mut display, seat) = (self.display.clone(), self.seat.clone());
        let Some(nobody) = UnixStream::pair()
            .ok()
            .and_then(|(ours, _)| display.insert_client(ours, Arc::new(())).ok())
        else {
            return false;
        };
        let focus = self.keyboard.current_focus();
        let focus = self.told_of_copies(focus.as_ref().map(|focus| &focus.0));
        set_data_device_focus(&display, &seat, Some(nobody));
        set_data_device_focus(&display, &seat, focus);
        self.selection_is_gone()
    }

    fn selection_is_gone(&self) -> bool {
        let Ok(nowhere) = File::options().write(true).open("/dev/null") else {
            return false;
        };
        let asked = request_data_device_client_selection(&self.seat, String::new(), nowhere.into());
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
        self.clipboard.copies += 1;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn pipe() -> (File, OwnedFd) {
        let mut ends = [0; 2];
        assert_eq!(
            unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) },
            0
        );
        let [from, to] = ends.map(|end| unsafe { OwnedFd::from_raw_fd(end) });
        (from.into(), to)
    }

    #[test]
    fn who_does_not_read_what_they_ask_for_is_given_up() {
        // More than a pipe holds.
        let data: Arc<[u8]> = vec![7; 1 << 20].into();
        let mut readers = Vec::new();
        for _ in 0..MOST + 20 {
            let (from, to) = pipe();
            give(data.clone(), to);
            readers.push(from);
        }
        assert_eq!(GIVING.load(Ordering::Relaxed), MOST);
        // One of them that reads after all has everything.
        let mut heard = Vec::new();
        readers[0].read_to_end(&mut heard).unwrap();
        assert_eq!(heard.len(), data.len());
        // In a crowd the wait has an end; the pipe is full by now.
        let (_from, to) = pipe();
        let full = File::from(to);
        unsafe { libc::fcntl(full.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) };
        while (&full).write(&data).is_ok() {}
        assert!(!awaits(&full, Duration::from_millis(1)));
    }
}
