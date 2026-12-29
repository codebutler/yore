//! The idle wait on Linux. Bun's own loop stays Bun's: a thread sleeps in
//! `poll` on the connections input arrives on, and wakes JavaScript when there
//! is something to read. After a wake it sleeps until the main thread has read
//! the connection (`arm`), so one arrival is one wake however long the main
//! thread takes to come to it.
//!
//! The session's own connection has other readers: Mesa in a swap, and a
//! thread of SDL's for the cursor. One of them can take what arrived for the
//! main thread off the socket before this thread has looked, and leave nothing
//! to see. So it is a reader of that one too (`wl_display_prepare_read`):
//! nothing is read while it has not heard of it.

use std::ffi::{c_int, c_void};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

#[link(name = "wayland-client")]
unsafe extern "C" {
    fn wl_display_get_fd(display: *mut c_void) -> c_int;
    fn wl_display_prepare_read(display: *mut c_void) -> c_int;
    fn wl_display_read_events(display: *mut c_void) -> c_int;
    fn wl_display_cancel_read(display: *mut c_void);
}

/// A `wl_display`: any thread may read it, as its protocol for that says.
#[derive(Clone, Copy)]
struct Connection(*mut c_void);
unsafe impl Send for Connection {}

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
    thread: Option<JoinHandle<()>>,
}

impl FdWake {
    /// Watches `fds` and the Wayland connection `display`, which must stay open
    /// until the watch is dropped.
    pub fn start(
        fds: Vec<RawFd>,
        display: Option<*mut c_void>,
        wake: Wake,
    ) -> Result<Self, String> {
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
        let connection = display.map(Connection);
        let thread = std::thread::Builder::new()
            .name("yore-wake".into())
            .spawn(move || watch(&watched, &fds, connection, wake))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            shared,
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

fn watch(shared: &Shared, watched: &[RawFd], connection: Option<Connection>, wake: Wake) {
    let display = connection.map_or(ptr::null_mut(), |connection| connection.0);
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
        // Refused exactly while something read already waits for the main
        // thread: no descriptor tells of that.
        let queued = !display.is_null() && unsafe { wl_display_prepare_read(display) } != 0;
        let mut gone = false;
        if !queued {
            // The stop comes first, then the connection, whatever else is
            // watched. `poll` passes over a descriptor of -1.
            let own = if display.is_null() {
                -1
            } else {
                unsafe { wl_display_get_fd(display) }
            };
            let mut fds: Vec<libc::pollfd> = [shared.stop.as_raw_fd(), own]
                .into_iter()
                .chain(watched.iter().copied())
                .map(|fd| libc::pollfd {
                    fd,
                    events: libc::POLLIN,
                    revents: 0,
                })
                .collect();
            let ready: c_int =
                unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, -1) };
            let interrupted = ready < 0
                && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted;
            // A reader that said it would read has to, or say it will not: the
            // others wait for it.
            if !display.is_null() {
                if ready > 0 && fds[0].revents == 0 && fds[1].revents != 0 {
                    gone = unsafe { wl_display_read_events(display) } < 0;
                } else {
                    unsafe { wl_display_cancel_read(display) };
                }
            }
            if interrupted {
                continue;
            }
            if ready < 0 || fds[0].revents != 0 {
                return;
            }
            let ended = libc::POLLHUP | libc::POLLERR | libc::POLLNVAL;
            gone |= fds.iter().any(|each| each.revents & ended != 0);
        }
        if let Ok(mut state) = shared.state.lock() {
            state.armed = false;
            state.wakes += 1;
        }
        wake();
        // A connection is gone: the main thread finds out from its own read.
        if gone {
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
        let wake = FdWake::start(vec![ends[0]], None, count).unwrap();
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
        // Dropped while asleep in either wait, it ends.
        drop(wake);
        unsafe { libc::close(ends[0]) };
        unsafe { libc::close(ends[1]) };
    }
}

#[cfg(test)]
mod shared_connection {
    use super::*;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    unsafe extern "C" {
        static wl_callback_interface: c_void;
        fn wl_display_connect_to_fd(fd: c_int) -> *mut c_void;
        fn wl_display_disconnect(display: *mut c_void);
        fn wl_display_create_queue(display: *mut c_void) -> *mut c_void;
        fn wl_event_queue_destroy(queue: *mut c_void);
        fn wl_display_prepare_read_queue(display: *mut c_void, queue: *mut c_void) -> c_int;
        fn wl_display_dispatch_pending(display: *mut c_void) -> c_int;
        fn wl_display_flush(display: *mut c_void) -> c_int;
        fn wl_proxy_marshal_flags(
            proxy: *mut c_void,
            opcode: u32,
            interface: *const c_void,
            version: u32,
            flags: u32,
            ...
        ) -> *mut c_void;
        fn wl_proxy_get_id(proxy: *mut c_void) -> u32;
        fn wl_proxy_destroy(proxy: *mut c_void);
    }

    static WAKES: AtomicU32 = AtomicU32::new(0);
    extern "C" fn count() {
        WAKES.fetch_add(1, Ordering::SeqCst);
    }

    #[derive(Clone, Copy)]
    struct Ptr(*mut c_void);
    unsafe impl Send for Ptr {}
    impl Ptr {
        fn get(self) -> *mut c_void {
            self.0
        }
    }

    /// SDL has a thread of its own that reads the connection. What it reads
    /// for the main thread is an arrival like any other.
    #[test]
    fn what_another_thread_reads_wakes_too() {
        let mut ends = [0; 2];
        assert_eq!(
            unsafe { libc::socketpair(libc::AF_UNIX, libc::SOCK_STREAM, 0, ends.as_mut_ptr()) },
            0
        );
        let display = Ptr(unsafe { wl_display_connect_to_fd(ends[0]) });
        assert!(!display.get().is_null());
        let over = Arc::new(AtomicBool::new(false));
        let other = {
            let over = Arc::clone(&over);
            std::thread::spawn(move || {
                let display = display;
                let queue = unsafe { wl_display_create_queue(display.get()) };
                while !over.load(Ordering::SeqCst) {
                    if unsafe { wl_display_prepare_read_queue(display.get(), queue) } != 0 {
                        continue;
                    }
                    let mut fd = libc::pollfd {
                        fd: unsafe { wl_display_get_fd(display.get()) },
                        events: libc::POLLIN,
                        revents: 0,
                    };
                    if unsafe { libc::poll(&raw mut fd, 1, 20) } > 0 {
                        unsafe { wl_display_read_events(display.get()) };
                    } else {
                        unsafe { wl_display_cancel_read(display.get()) };
                    }
                }
                unsafe { wl_event_queue_destroy(queue) };
            })
        };
        let wake = FdWake::start(vec![], Some(display.get()), count).unwrap();
        let mut missed = 0;
        for round in 0..400u32 {
            let callback = unsafe {
                wl_proxy_marshal_flags(
                    display.get(),
                    0,
                    &raw const wl_callback_interface,
                    1,
                    0,
                    ptr::null_mut::<c_void>(),
                )
            };
            unsafe { wl_display_flush(display.get()) };
            let before = WAKES.load(Ordering::SeqCst);
            // wl_callback.done
            let id = unsafe { wl_proxy_get_id(callback) };
            let message = [id, 12 << 16, round];
            unsafe { libc::write(ends[1], message.as_ptr().cast(), 12) };
            let since = Instant::now();
            while WAKES.load(Ordering::SeqCst) == before {
                if since.elapsed() > Duration::from_millis(100) {
                    missed += 1;
                    break;
                }
                std::hint::spin_loop();
            }
            // The main thread's turn: it handles what there is, and arms.
            while unsafe { wl_display_dispatch_pending(display.get()) } > 0 {}
            unsafe { wl_proxy_destroy(callback) };
            wake.arm();
        }
        drop(wake);
        over.store(true, Ordering::SeqCst);
        other.join().unwrap();
        unsafe { wl_display_disconnect(display.get()) };
        unsafe { libc::close(ends[1]) };
        assert_eq!(missed, 0);
    }
}
