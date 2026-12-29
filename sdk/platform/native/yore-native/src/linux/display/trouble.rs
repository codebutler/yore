//! What becomes of a screen that refuses its frames. The seat may be on its
//! way to another session, or the screen just unplugged: that is heard of a
//! moment later, and the frame is drawn again until then. A mode the hardware
//! never showed anything in may be one it cannot show: another is tried. Only
//! a screen that refuses everything for seconds is given up.

use std::time::{Duration, Instant};

/// How long frames may be refused before nobody waits for them any more.
const PATIENCE: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Answer {
    /// The frame is drawn again; whether this is news.
    Again {
        news: bool,
    },
    /// The mode is one the hardware refuses.
    OtherMode,
    GiveUp,
}

/// How it has gone with one screen in the mode it has.
#[derive(Default)]
pub struct Trouble {
    worked: bool,
    since: Option<Instant>,
}

impl Trouble {
    /// The hardware took a frame; whether that is the first in this mode.
    pub fn over(&mut self) -> bool {
        self.since = None;
        !std::mem::replace(&mut self.worked, true)
    }

    /// What happened while the screen was another session's, or off, counts
    /// for nothing.
    pub fn forget(&mut self) {
        self.since = None;
    }

    pub fn is_over(&self) -> bool {
        self.since.is_none()
    }

    /// `of_mode`: the hardware refused the mode, not only the frame; `other`:
    /// there is another to try.
    pub fn refused(&mut self, now: Instant, of_mode: bool, other: bool) -> Answer {
        if of_mode && other && !self.worked {
            return Answer::OtherMode;
        }
        let news = self.since.is_none();
        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) < PATIENCE {
            Answer::Again { news }
        } else {
            Answer::GiveUp
        }
    }
}

/// The first of `wanted` that was not refused; the first, if they all were.
pub fn pick<T: Copy + PartialEq>(
    wanted: impl IntoIterator<Item = Option<T>>,
    refused: &[T],
) -> Option<T> {
    let mut first = None;
    for mode in wanted.into_iter().flatten() {
        if !refused.contains(&mode) {
            return Some(mode);
        }
        first = first.or(Some(mode));
    }
    first
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_frame_is_drawn_again_until_it_has_been_seconds() {
        let start = Instant::now();
        let after = |seconds: u64| start + Duration::from_secs(seconds);
        let mut trouble = Trouble::default();
        assert!(trouble.over());
        assert!(!trouble.over());
        assert_eq!(
            trouble.refused(start, false, true),
            Answer::Again { news: true }
        );
        assert_eq!(
            trouble.refused(after(4), false, true),
            Answer::Again { news: false }
        );
        // One that is taken in between starts it over.
        trouble.over();
        assert_eq!(
            trouble.refused(after(6), false, true),
            Answer::Again { news: true }
        );
        // So does the seat coming back.
        trouble.forget();
        assert_eq!(
            trouble.refused(after(600), false, true),
            Answer::Again { news: true }
        );
        assert_eq!(trouble.refused(after(605), false, true), Answer::GiveUp);
    }

    #[test]
    fn a_mode_that_never_showed_anything_makes_way_for_another() {
        let now = Instant::now();
        let mut trouble = Trouble::default();
        // The seat going away says nothing about the mode.
        assert_eq!(
            trouble.refused(now, false, true),
            Answer::Again { news: true }
        );
        assert_eq!(trouble.refused(now, true, true), Answer::OtherMode);
        // With no other left, it is a refused frame like any.
        assert_eq!(
            trouble.refused(now, true, false),
            Answer::Again { news: false }
        );
        trouble.over();
        assert_eq!(
            trouble.refused(now, true, true),
            Answer::Again { news: true }
        );
    }

    #[test]
    fn a_refused_mode_makes_way_for_the_one_before_or_the_screens_own() {
        let (chosen, before, own) = (Some(3), Some(2), Some(1));
        assert_eq!(pick([chosen, before, own], &[]), Some(3));
        assert_eq!(pick([chosen, before, own], &[3]), Some(2));
        assert_eq!(pick([chosen, None, own], &[3]), Some(1));
        assert_eq!(pick([chosen, before, own], &[1, 2, 3]), Some(3));
        assert_eq!(pick::<i32>([None, None], &[]), None);
    }
}
