//! The input that waits for JavaScript, one queue for all of an app's windows
//! (`skia/metal.rs`, `linux/host.rs`). Whoever sends more than is read must not
//! end the app: a full queue does without what the next event says anew.

use std::collections::VecDeque;

/// How many events wait to be read before some are dropped.
pub const MOST_EVENTS: usize = 8192;

/// One event as `ys_app_event` gives it (`abi.ts`).
#[derive(Default)]
pub struct Event {
    pub values: [f64; 16],
    pub text: Vec<u8>,
}

impl Event {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether a full queue may do without it: it only begins something, or
    /// the next of its kind says it anew. What ends something (a key or a
    /// button let go, the focus lost), a close, a size and a frame that may be
    /// drawn are said once, and always kept.
    pub fn may_be_missed(&self) -> bool {
        match self.values[0] as u32 {
            // The pointer moves, presses or scrolls; text.
            2 | 3 | 5 | 8 => true,
            // A key held down says so again. Its press counts: Caps Lock would
            // stay the wrong way round, and Ctrl+C become a "c".
            6 => self.values[9] != 0.0,
            // Text being composed, unless it is over.
            9 => !self.text.is_empty(),
            // A drag's place, a window's place.
            14 | 28 => true,
            // What a screen reader asks for.
            17..=21 => true,
            // A gamepad's button goes down.
            24 => self.values[4] != 0.0,
            // A finger comes down or moves.
            39 => self.values[4] == 1.0 || self.values[4] == 2.0,
            _ => false,
        }
    }

    /// Takes `next` in, when both are moves of the pointer in one window.
    fn goes_on(&mut self, next: &Event) -> bool {
        let is_move = self.values[0] == 2.0 && next.values[0] == 2.0;
        if !is_move || self.values[15] != next.values[15] {
            return false;
        }
        // How far it went since the event before.
        let (x, y) = (self.values[6], self.values[7]);
        self.values = next.values;
        self.values[6] += x;
        self.values[7] += y;
        true
    }
}

/// Puts `event` at the end of the queue. In a full one a move becomes part of
/// the move before it; for another event the oldest that may be missed goes.
/// Whether one was lost.
pub fn push(events: &mut VecDeque<Event>, event: Event) -> bool {
    if events.len() < MOST_EVENTS {
        events.push_back(event);
        return false;
    }
    if events.back_mut().is_some_and(|last| last.goes_on(&event)) {
        return false;
    }
    let oldest = events.iter().position(Event::may_be_missed);
    if let Some(at) = oldest {
        events.remove(at);
    } else if event.may_be_missed() {
        return true;
    }
    events.push_back(event);
    oldest.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: u32, state: f64, text: &str) -> Event {
        let mut event = Event::new();
        event.values[0] = f64::from(kind);
        event.values[4] = state;
        event.text = text.as_bytes().to_vec();
        event
    }

    fn moved(window: f64, x: f64, by: f64) -> Event {
        let mut event = event(2, 0.0, "");
        event.values[2] = x;
        event.values[6] = by;
        event.values[15] = window;
        event
    }

    /// A full queue of key releases that ends with `last`.
    fn full(last: Event) -> VecDeque<Event> {
        let mut events: VecDeque<Event> = (1..MOST_EVENTS).map(|_| event(7, 0.0, "")).collect();
        events.push_back(last);
        events
    }

    #[test]
    fn a_full_queue_misses_beginnings_and_no_ends() {
        for (kind, state, text) in [
            (2, 0.0, ""),
            (3, 1.0, ""),
            (8, 0.0, "a"),
            (9, 0.0, "ka"),
            (20, 0.0, ""),
            (24, 1.0, ""),
            (39, 2.0, ""),
        ] {
            assert!(event(kind, state, text).may_be_missed(), "{kind}");
        }
        for (kind, state) in [
            (1, 0.0),
            (4, 1.0),
            (6, 0.0),
            (7, 0.0),
            (9, 0.0),
            (10, 0.0),
            (12, 0.0),
            (16, 0.0),
            (24, 0.0),
            (35, 0.0),
            (37, 0.0),
            (38, 0.0),
            (39, 3.0),
            (39, 4.0),
            (42, 0.0),
        ] {
            assert!(!event(kind, state, "").may_be_missed(), "{kind}");
        }
        let mut held = event(6, 0.0, "A");
        held.values[9] = 1.0;
        assert!(held.may_be_missed());
    }

    #[test]
    fn moves_in_one_window_become_one_once_the_queue_is_full() {
        let mut events = full(moved(1.0, 10.0, 2.0));
        assert!(!push(&mut events, moved(1.0, 13.0, 3.0)));
        assert_eq!(events.len(), MOST_EVENTS);
        let last = events.back().unwrap();
        assert_eq!((last.values[2], last.values[6]), (13.0, 5.0));
        // In another window it is another move.
        assert!(push(&mut events, moved(2.0, 1.0, 1.0)));
        assert_eq!(events.back().unwrap().values[15], 2.0);
        // With room, each stays its own.
        let mut few = VecDeque::from([moved(1.0, 10.0, 2.0)]);
        assert!(!push(&mut few, moved(1.0, 13.0, 3.0)));
        assert_eq!(few.len(), 2);
    }

    #[test]
    fn the_oldest_that_may_be_missed_goes_and_a_release_never_does() {
        let mut events = full(event(8, 0.0, "old"));
        events[5] = event(8, 0.0, "oldest");
        assert!(push(&mut events, event(4, 1.0, "")));
        assert_eq!(events.len(), MOST_EVENTS);
        assert_eq!(events[5].values[0], 7.0);
        assert!(push(&mut events, event(7, 0.0, "")));
        assert!(!events.iter().any(Event::may_be_missed));
        // Nothing is left that may go: a release still comes in, a press not.
        assert!(!push(&mut events, event(7, 0.0, "")));
        assert_eq!(events.len(), MOST_EVENTS + 1);
        assert!(push(&mut events, event(3, 1.0, "")));
        assert_eq!(events.len(), MOST_EVENTS + 1);
        assert_eq!(events.iter().filter(|e| e.values[0] == 4.0).count(), 1);
    }
}
