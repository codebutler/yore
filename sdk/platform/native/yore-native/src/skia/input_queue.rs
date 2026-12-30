//! The input that waits for JavaScript, one queue for all of an app's windows
//! (`skia/metal.rs`, `linux/host.rs`). Whoever sends more than is read must not
//! end the app: a full queue does without what the next event says anew.

use std::collections::VecDeque;
use std::ops::{Deref, DerefMut};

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

    /// The button that this presses (true) or lets go.
    fn button(&self) -> Option<(Button, bool)> {
        let [kind, _, which, number, state, finger, ..] = self.values;
        match kind as u32 {
            // Whatever window it is over by then: there is one mouse.
            3 | 4 => Some(([3.0, 0.0, state], kind == 3.0)),
            24 => Some(([24.0, which, number], state != 0.0)),
            // (Of a finger's phases 2 is a move.)
            39 if state != 2.0 => Some(([39.0, 0.0, finger], state == 1.0)),
            _ => None,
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

/// A button of the mouse or of a gamepad, or a finger: the kind of the event
/// that presses it, which gamepad, and its number there.
type Button = [f64; 3];

/// The events that wait, the oldest first.
#[derive(Default)]
pub struct InputQueue {
    events: VecDeque<Event>,
    /// What was pressed by an event that was dropped, and is not let go yet.
    missed: Vec<Button>,
    /// That events were dropped has been said.
    overflowed: bool,
}

impl Deref for InputQueue {
    type Target = VecDeque<Event>;
    fn deref(&self) -> &Self::Target {
        &self.events
    }
}

impl DerefMut for InputQueue {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.events
    }
}

impl InputQueue {
    /// Puts `event` at the end. In a full queue a move becomes part of the move
    /// before it; for another event the oldest that may be missed goes, and
    /// with a press what lets it go.
    pub fn push(&mut self, event: Event) {
        loop {
            if self.ends_missed(&event) {
                return;
            }
            if self.events.len() < MOST_EVENTS {
                break;
            }
            if self
                .events
                .back_mut()
                .is_some_and(|last| last.goes_on(&event))
            {
                return;
            }
            let oldest = self.events.iter().position(Event::may_be_missed);
            if oldest.is_none() && !event.may_be_missed() {
                break;
            }
            if !self.overflowed {
                self.overflowed = true;
                eprintln!("[input] {MOST_EVENTS} events wait to be read: some are dropped");
            }
            let Some(at) = oldest else {
                self.miss(&event, self.events.len());
                return;
            };
            if let Some(lost) = self.events.remove(at) {
                self.miss(&lost, at);
            }
        }
        self.events.push_back(event);
    }

    /// Whether `event` lets go what was never seen pressed. (A new press of it
    /// counts again.)
    fn ends_missed(&mut self, event: &Event) -> bool {
        let Some((button, down)) = event.button() else {
            return false;
        };
        let Some(at) = self.missed.iter().position(|one| *one == button) else {
            return false;
        };
        self.missed.swap_remove(at);
        !down
    }

    /// `lost`, which was before the event at `from`, is dropped.
    fn miss(&mut self, lost: &Event, from: usize) {
        let Some((button, true)) = lost.button() else {
            return;
        };
        let lets_go = |event: &Event| event.button() == Some((button, false));
        let after = self.events.iter().skip(from).position(lets_go);
        match after {
            Some(at) => drop(self.events.remove(from + at)),
            None => self.missed.push(button),
        }
    }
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
    fn full(last: Event) -> InputQueue {
        let mut queue = InputQueue::default();
        for _ in 1..MOST_EVENTS {
            queue.push(event(7, 0.0, ""));
        }
        queue.push(last);
        queue
    }

    fn count(queue: &InputQueue, kind: f64) -> usize {
        queue.iter().filter(|e| e.values[0] == kind).count()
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
        let mut queue = full(moved(1.0, 10.0, 2.0));
        queue.push(moved(1.0, 13.0, 3.0));
        assert_eq!(queue.len(), MOST_EVENTS);
        let last = queue.back().unwrap();
        assert_eq!((last.values[2], last.values[6]), (13.0, 5.0));
        assert!(!queue.overflowed);
        // In another window it is another move.
        queue.push(moved(2.0, 1.0, 1.0));
        assert_eq!(queue.len(), MOST_EVENTS);
        assert_eq!(queue.back().unwrap().values[15], 2.0);
        assert!(queue.overflowed);
        // With room, each stays its own.
        let mut few = InputQueue::default();
        few.push(moved(1.0, 10.0, 2.0));
        few.push(moved(1.0, 13.0, 3.0));
        assert_eq!(few.len(), 2);
    }

    #[test]
    fn the_oldest_that_may_be_missed_goes_and_a_release_never_does() {
        let mut queue = full(event(8, 0.0, "old"));
        queue[5] = event(8, 0.0, "oldest");
        queue.push(event(4, 1.0, ""));
        assert_eq!(queue.len(), MOST_EVENTS);
        assert_eq!(queue[5].values[0], 7.0);
        assert_eq!(count(&queue, 8.0), 1);
        queue.push(event(7, 0.0, ""));
        assert!(!queue.iter().any(Event::may_be_missed));
        // Nothing is left that may go: what lets go still comes in.
        queue.push(event(7, 0.0, ""));
        assert_eq!(queue.len(), MOST_EVENTS + 1);
        assert_eq!(count(&queue, 4.0), 1);
    }

    #[test]
    fn a_press_that_is_dropped_takes_its_release_with_it() {
        // Both wait: another button's release stays.
        let mut queue = full(event(4, 1.0, ""));
        queue[3] = event(3, 1.0, "");
        queue[4] = event(4, 2.0, "");
        queue.push(event(7, 0.0, ""));
        assert_eq!((count(&queue, 3.0), count(&queue, 4.0)), (0, 1));
        assert_eq!(queue[3].values[4], 2.0);

        // The release is what the press had to go for.
        let mut queue = full(event(3, 1.0, ""));
        queue.push(event(4, 1.0, ""));
        assert_eq!((count(&queue, 3.0), count(&queue, 4.0)), (0, 0));

        // The press never got in, and the release comes later.
        let mut queue = full(event(7, 0.0, ""));
        queue.push(event(3, 1.0, ""));
        queue.push(event(4, 1.0, ""));
        assert_eq!((count(&queue, 3.0), count(&queue, 4.0)), (0, 0));

        // The next press of that button counts, with its release.
        queue.clear();
        queue.push(event(3, 1.0, ""));
        queue.push(event(4, 1.0, ""));
        assert_eq!((count(&queue, 3.0), count(&queue, 4.0)), (1, 1));
    }

    #[test]
    fn so_does_a_finger_and_a_button_of_a_gamepad() {
        for (kind, up) in [(39, 3.0), (39, 4.0), (24, 0.0)] {
            let mut queue = full(event(7, 0.0, ""));
            queue.push(event(kind, 1.0, ""));
            // Another finger, a button of another gamepad.
            let mut other = event(kind, up, "");
            other.values[5] = 1.0;
            other.values[2] = 1.0;
            queue.push(other);
            queue.push(event(kind, up, ""));
            assert_eq!(count(&queue, f64::from(kind)), 1, "{kind} {up}");
        }
    }
}
