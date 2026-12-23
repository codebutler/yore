//! The timer a held key repeats by.

use std::cell::Cell;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::time::Duration;

/// How long a held key waits before it repeats, and between repeats.
const DELAY: Duration = Duration::from_millis(400);
const EVERY: Duration = Duration::from_millis(33);

pub struct HeldKey {
    timer: OwnedFd,
    /// The wait and what is between repeats; none, and no key repeats.
    pace: Cell<Option<(Duration, Duration)>>,
}

impl HeldKey {
    pub fn new() -> std::io::Result<Self> {
        let timer = unsafe {
            libc::timerfd_create(
                libc::CLOCK_MONOTONIC,
                libc::TFD_NONBLOCK | libc::TFD_CLOEXEC,
            )
        };
        if timer < 0 {
            return Err(std::io::Error::last_os_error());
        }
        // Safety: the descriptor is new, and this one's.
        Ok(Self {
            timer: unsafe { OwnedFd::from_raw_fd(timer) },
            pace: Cell::new(Some((DELAY, EVERY))),
        })
    }

    /// A key that repeats went down.
    pub fn down(&self) {
        match self.pace.get() {
            Some((delay, every)) => self.set(delay, every),
            None => self.up(),
        }
    }

    /// Repeats `rate` times a second after `delay` milliseconds; for a rate of
    /// 0 never. For the next key: the one now held goes on as it is.
    pub fn pace(&self, delay: u32, rate: u32) {
        self.pace.set((rate > 0).then(|| {
            (
                // A timer of no time would not run at all.
                Duration::from_millis(u64::from(delay.max(1))),
                Duration::from_secs(1) / rate,
            )
        }));
    }

    /// No key repeats.
    pub fn up(&self) {
        self.set(Duration::ZERO, Duration::ZERO);
    }

    /// Whether the key now held is to be typed again. A turn the timer was
    /// woken for may be about a key that is up by now, or another's.
    pub fn is_due(&self) -> bool {
        let mut times = 0_u64;
        // Safety: a timer gives eight bytes, or none.
        unsafe { libc::read(self.timer.as_raw_fd(), (&raw mut times).cast(), 8) == 8 }
    }

    fn set(&self, first: Duration, every: Duration) {
        let time = |span: Duration| libc::timespec {
            tv_sec: span.as_secs() as libc::time_t,
            tv_nsec: span.subsec_nanos() as _,
        };
        let when = libc::itimerspec {
            it_value: time(first),
            it_interval: time(every),
        };
        unsafe { libc::timerfd_settime(self.timer.as_raw_fd(), 0, &when, std::ptr::null_mut()) };
    }
}

impl AsFd for HeldKey {
    fn as_fd(&self) -> BorrowedFd<'_> {
        self.timer.as_fd()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;

    #[test]
    fn a_wake_up_for_an_earlier_key_types_nothing() {
        let held = HeldKey::new().unwrap();
        let late = || {
            held.set(Duration::from_millis(1), Duration::from_secs(3600));
            sleep(Duration::from_millis(20));
        };
        late();
        assert!(held.is_due());
        // It is typed once however late the turn is.
        assert!(!held.is_due());
        // Let go, or another key pressed, before the turn came.
        late();
        held.up();
        assert!(!held.is_due());
        late();
        held.down();
        assert!(!held.is_due());
    }

    #[test]
    fn a_key_repeats_as_fast_as_it_is_told() {
        let held = HeldKey::new().unwrap();
        held.pace(0, 1000);
        held.down();
        sleep(Duration::from_millis(20));
        assert!(held.is_due());
        held.pace(0, 0);
        held.down();
        sleep(Duration::from_millis(20));
        assert!(!held.is_due());
    }
}
