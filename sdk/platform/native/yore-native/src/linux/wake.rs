//! The idle wait on Linux. Bun's own loop stays Bun's: a thread sleeps in
//! `poll` on the connections input arrives on, and wakes JavaScript when there
//! is something to read. It never reads itself. After a wake it sleeps until
//! the main thread has read the connection (`arm`), so one arrival is one
//! wake however long the main thread takes to come to it.

use std::ffi::c_int;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

/// Runs JavaScript: a callback that may be called from any thread.
pub type Wake = extern "C" fn();

#[derive(Default)]
struct State {
    armed: bool,
    stopping: bool,
    wakes: u64,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    /// Readable once the thread is to end, wherever it sleeps.
    stop: OwnedFd,
}

pub struct FdWake {
    shared: Arc<Shared>,
    wake: Wake,
    thread: Option<JoinHandle<()>>,
}

impl FdWake {
    /// Watches `fds`, which must stay open until the watch is dropped.
    pub fn start(fds: Vec<RawFd>, wake: Wake) -> Result<Self, String> {
        let raw = unsafe { libc::eventfd(0, libc::EFD_CLOEXEC | libc::EFD_NONBLOCK) };
        if raw < 0 {
            return Err(format!("eventfd: {}", std::io::Error::last_os_error()));
        }
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                armed: true,
                ..State::default()
            }),
            changed: Condvar::new(),
            stop: unsafe { OwnedFd::from_raw_fd(raw) },
        });
        let watched = Arc::clone(&shared);
        let thread = std::thread::Builder::new()
            .name("yore-wake".into())
            .spawn(move || watch(&watched, &fds, wake))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            shared,
            wake,
            thread: Some(thread),
        })
    }

    /// The main thread has read what there was: the next arrival wakes it.
    pub fn arm(&self) {
        if let Ok(mut state) = self.shared.state.lock()
            && !state.armed
        {
            state.armed = true;
            self.shared.changed.notify_one();
        }
    }

    /// Wakes for what was read off the connection already and waits to be
    /// handled: no descriptor tells of it.
    pub fn now(&self) {
        if let Ok(mut state) = self.shared.state.lock() {
            state.wakes += 1;
        }
        (self.wake)();
    }

    pub fn wakes(&self) -> u64 {
        self.shared.state.lock().map_or(0, |state| state.wakes)
    }
}

impl Drop for FdWake {
    /// Returns once the thread has ended: `wake` is not called after it.
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.state.lock() {
            state.stopping = true;
        }
        self.shared.changed.notify_one();
        let one = 1u64;
        unsafe { libc::write(self.shared.stop.as_raw_fd(), (&raw const one).cast(), 8) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn watch(shared: &Shared, watched: &[RawFd], wake: Wake) {
    loop {
        {
            let Ok(state) = shared.state.lock() else {
                return;
            };
            let Ok(state) = shared
                .changed
                .wait_while(state, |state| !state.armed && !state.stopping)
            else {
                return;
            };
            if state.stopping {
                return;
            }
        }
        // The stop comes first, whatever else is watched.
        let mut fds: Vec<libc::pollfd> = std::iter::once(shared.stop.as_raw_fd())
            .chain(watched.iter().copied())
            .map(|fd| libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            })
            .collect();
        let ready: c_int =
            unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, -1) };
        if fds[0].revents != 0 {
            return;
        }
        if ready < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return;
        }
        if let Ok(mut state) = shared.state.lock() {
            state.armed = false;
            state.wakes += 1;
        }
        wake();
        // A connection is gone: the main thread finds out from its own read.
        let gone = libc::POLLHUP | libc::POLLERR | libc::POLLNVAL;
        if fds.iter().any(|each| each.revents & gone != 0) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    static WAKES: AtomicU32 = AtomicU32::new(0);
    extern "C" fn count() {
        WAKES.fetch_add(1, Ordering::SeqCst);
    }

    #[test]
    fn one_arrival_is_one_wake_until_it_is_read() {
        let mut ends = [0; 2];
        assert_eq!(unsafe { libc::pipe(ends.as_mut_ptr()) }, 0);
        let wake = FdWake::start(vec![ends[0]], count).unwrap();
        let settle = || std::thread::sleep(Duration::from_millis(30));
        settle();
        assert_eq!(WAKES.load(Ordering::SeqCst), 0);
        unsafe { libc::write(ends[1], b"ab".as_ptr().cast(), 2) };
        settle();
        assert_eq!(WAKES.load(Ordering::SeqCst), 1);
        // Read in part and armed again: what is left wakes again, at once.
        let mut byte = 0u8;
        unsafe { libc::read(ends[0], (&raw mut byte).cast(), 1) };
        wake.arm();
        settle();
        assert_eq!(WAKES.load(Ordering::SeqCst), 2);
        unsafe { libc::read(ends[0], (&raw mut byte).cast(), 1) };
        wake.arm();
        settle();
        assert_eq!(WAKES.load(Ordering::SeqCst), 2);
        assert_eq!(wake.wakes(), 2);
        // What somebody else read for it is told at once.
        wake.now();
        assert_eq!(WAKES.load(Ordering::SeqCst), 3);
        // Dropped while asleep in either wait, it ends.
        drop(wake);
        unsafe { libc::close(ends[0]) };
        unsafe { libc::close(ends[1]) };
    }
}
