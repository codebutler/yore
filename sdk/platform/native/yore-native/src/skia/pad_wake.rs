//! When the idle wait must read gamepads (`native_loop.rs`).
//!
//! SDL reads a gamepad only when it is updated, and the wait does not pump.
//! A pad read through Apple's GameController framework announces each
//! change: a value-change handler on its `physicalInputProfile` wakes the
//! wait, which updates SDL then. Such a pad costs nothing while nobody
//! touches it. Every other kind (on macOS, a pad SDL reads through IOKit or
//! HIDAPI) announces nothing, so the wait polls it every `GAMEPAD_POLL_MS`.
//!
//! After an announced change the wait keeps polling for `PAD_SETTLE_MS`:
//! SDL finishes some changes only on later updates (a pause button's
//! release, reported 250 ms after its press), and a held stick reports only
//! while it moves.
//!
//! Pure: the clock is passed in, so the tests drive it.

/// How the open gamepads are read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PadReading {
    /// No gamepad is open.
    None,
    /// Every open pad announces its changes (GameController).
    Announced,
    /// At least one open pad announces nothing and must be polled.
    Polled,
}

impl PadReading {
    pub fn label(self) -> &'static str {
        match self {
            PadReading::None => "none",
            PadReading::Announced => "announced",
            PadReading::Polled => "polled",
        }
    }
}

/// How often the wait reads gamepads while it polls them, ms.
pub const GAMEPAD_POLL_MS: f64 = 8.0;

/// After an announced change, how long the wait keeps polling, ms.
pub const PAD_SETTLE_MS: f64 = 400.0;

/// SDL's driver signature for its GameController (MFi) joystick driver: byte
/// 14 of a joystick GUID (`SDL_IsJoystickMFI`).
pub const MFI_SIGNATURE: u8 = b'm';

/// Whether SDL reads the pad with this GUID through the GameController
/// framework, whose changes the wait hears.
pub fn announces_changes(guid: &[u8; 16]) -> bool {
    guid[14] == MFI_SIGNATURE
}

/// Whether `watched` controllers holding the change handler cover the
/// `announcing` open pads that need it. A pad the handler missed (not yet
/// listed by the framework, or with no input profile) would announce nothing
/// and never be read while idle, so it is polled instead.
pub fn covered(watched: usize, announcing: usize) -> bool {
    watched >= announcing
}

/// The reading the open pads need, from whether each one announces changes.
pub fn reading(announcing: impl IntoIterator<Item = bool>) -> PadReading {
    let mut reading = PadReading::None;
    for announces in announcing {
        if !announces {
            return PadReading::Polled;
        }
        reading = PadReading::Announced;
    }
    reading
}

/// The wait's gamepad state: until when announced pads are polled.
#[derive(Clone, Copy, Debug, Default)]
pub struct PadWake {
    settle_until: f64,
}

impl PadWake {
    /// A pad announced a change at `now`.
    pub fn changed(&mut self, now: f64) {
        self.settle_until = self.settle_until.max(now + PAD_SETTLE_MS);
    }

    /// The longest one run of the run loop may last before SDL must read the
    /// pads, ms; None for no limit.
    pub fn run_limit(&self, reading: PadReading, now: f64) -> Option<f64> {
        match reading {
            PadReading::None => None,
            PadReading::Polled => Some(GAMEPAD_POLL_MS),
            PadReading::Announced if now < self.settle_until => Some(GAMEPAD_POLL_MS),
            PadReading::Announced => None,
        }
    }

    /// Whether SDL reads the pads after a run: while they are polled, or for
    /// a change announced during it.
    pub fn should_update(&self, reading: PadReading, now: f64, announced: bool) -> bool {
        reading != PadReading::None && (announced || self.run_limit(reading, now).is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guid(signature: u8) -> [u8; 16] {
        let mut guid = [0u8; 16];
        guid[14] = signature;
        guid
    }

    #[test]
    fn a_pad_the_handler_missed_is_polled() {
        // Two GameController pads open, the handler on only one profile:
        // the second pad must not count as announcing.
        assert!(covered(1, 1));
        assert!(covered(2, 2));
        assert!(!covered(1, 2));
        assert!(!covered(0, 1));
        assert_eq!(reading([true, covered(1, 2)]), PadReading::Polled);
    }

    #[test]
    fn only_game_controller_pads_announce_changes() {
        assert!(announces_changes(&guid(b'm')));
        assert!(!announces_changes(&guid(b'h'))); // HIDAPI
        assert!(!announces_changes(&guid(0))); // IOKit
    }

    #[test]
    fn one_silent_pad_makes_the_wait_poll() {
        assert_eq!(reading([]), PadReading::None);
        assert_eq!(reading([true, true]), PadReading::Announced);
        assert_eq!(reading([true, false]), PadReading::Polled);
    }

    // The idle pad the iOS Simulator exposes: nothing moves, nothing polls.
    #[test]
    fn an_untouched_announcing_pad_sets_no_limit() {
        let pads = PadWake::default();
        assert_eq!(pads.run_limit(PadReading::Announced, 1000.0), None);
        assert!(!pads.should_update(PadReading::Announced, 1000.0, false));
        assert_eq!(pads.run_limit(PadReading::None, 1000.0), None);
        assert!(!pads.should_update(PadReading::None, 1000.0, true));
    }

    #[test]
    fn a_silent_pad_is_polled_always() {
        let pads = PadWake::default();
        assert_eq!(
            pads.run_limit(PadReading::Polled, 0.0),
            Some(GAMEPAD_POLL_MS)
        );
        assert!(pads.should_update(PadReading::Polled, 0.0, false));
    }

    #[test]
    fn a_change_updates_then_polls_until_it_settles() {
        let mut pads = PadWake::default();
        assert!(pads.should_update(PadReading::Announced, 100.0, true));
        pads.changed(100.0);
        assert_eq!(
            pads.run_limit(PadReading::Announced, 101.0),
            Some(GAMEPAD_POLL_MS)
        );
        assert!(pads.should_update(PadReading::Announced, 350.0, false));
        // A later change extends the settle; an earlier one never shortens it.
        pads.changed(300.0);
        pads.changed(200.0);
        assert!(pads.run_limit(PadReading::Announced, 650.0).is_some());
        assert_eq!(
            pads.run_limit(PadReading::Announced, 300.0 + PAD_SETTLE_MS),
            None
        );
    }
}
