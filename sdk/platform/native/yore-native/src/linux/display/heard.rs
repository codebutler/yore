//! What the seat's devices did, as the thread that reads them hands it to the
//! desktop's loop, and the queue between the two. A turn of the loop may be
//! long: no key, button or finger is ever left out, and movement that waits
//! adds up instead of piling up.

use std::collections::VecDeque;
use std::time::Duration;

use crate::linux::keys::{REPEAT_DELAY, REPEAT_RATE};

use super::strangers::News;

/// The clock of every `time` is CLOCK_MONOTONIC, in milliseconds: the
/// kernel's own stamp.
#[derive(Clone, Debug, PartialEq)]
pub struct Heard {
    pub time: f64,
    pub what: What,
}

#[derive(Clone, Debug, PartialEq)]
pub enum What {
    Key {
        key: u32,
        down: bool,
    },
    /// The key is held on.
    Repeat {
        key: u32,
    },
    /// The pointer went.
    Went {
        x: f64,
        y: f64,
    },
    /// The pointer is at this part of the screen that is touched, from 0 to 1 (a
    /// tablet, a virtual machine's pointer).
    At {
        x: f64,
        y: f64,
    },
    /// evdev's number of a button.
    Button {
        code: u32,
        down: bool,
    },
    /// In lines, positive up and to the right.
    Wheel {
        x: f64,
        y: f64,
    },
    PinchBegan,
    /// How far apart the fingers are, of what they were when it began.
    Pinch {
        scale: f64,
    },
    Touch {
        slot: u32,
        finger: Finger,
    },
    /// About a device of Bluetooth that nobody has said yes to; the digit it
    /// typed.
    Stranger {
        news: News,
        digit: u32,
    },
    /// All that is held is let go: a device that was heard is not any more.
    LetGo,
}

/// A finger, where on the screen that is touched it is from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Finger {
    Down(f64, f64),
    Moved(f64, f64),
    Up,
    Cancelled,
}

/// How many movements wait one by one: a tenth of a second and more of a mouse
/// that says 500 a second.
const MOST_MOVES: usize = 64;

#[derive(Default)]
pub struct Waiting {
    heard: VecDeque<Heard>,
    /// How many of them are movement.
    moves: usize,
}

impl What {
    fn is_movement(&self) -> bool {
        matches!(
            self,
            Self::Went { .. }
                | Self::At { .. }
                | Self::Wheel { .. }
                | Self::Pinch { .. }
                | Self::Touch {
                    finger: Finger::Moved(..),
                    ..
                }
        )
    }

    /// Takes in `next`, when the two are one movement.
    fn takes_in(&mut self, next: &Self) -> bool {
        match (self, next) {
            (Self::Went { x, y }, Self::Went { x: dx, y: dy })
            | (Self::Wheel { x, y }, Self::Wheel { x: dx, y: dy }) => {
                *x += dx;
                *y += dy;
            }
            (at @ Self::At { .. }, Self::At { .. })
            | (at @ Self::Pinch { .. }, Self::Pinch { .. }) => *at = next.clone(),
            (
                Self::Touch {
                    slot,
                    finger: finger @ Finger::Moved(..),
                },
                Self::Touch {
                    slot: same,
                    finger: moved @ Finger::Moved(..),
                },
            ) if slot == same => *finger = *moved,
            _ => return false,
        }
        true
    }
}

impl Waiting {
    pub fn add(&mut self, next: Heard) {
        let movement = next.what.is_movement();
        if movement && self.moves >= MOST_MOVES {
            // Several fingers move by turns: past the others' movement, but
            // never past anything else.
            let mut run = self.heard.iter_mut().rev();
            while let Some(last) = run.next().filter(|last| last.what.is_movement()) {
                if last.what.takes_in(&next.what) {
                    last.time = next.time;
                    return;
                }
            }
        }
        // A key held while nobody looked is repeated once, not as often as it
        // would have been: nothing goes on after it is let go.
        if let What::Repeat { key } = next.what
            && let Some(last) = self.heard.back_mut()
            && last.what == (What::Repeat { key })
        {
            last.time = next.time;
            return;
        }
        self.moves += usize::from(movement);
        self.heard.push_back(next);
    }

    pub fn take(&mut self) -> VecDeque<Heard> {
        self.moves = 0;
        std::mem::take(&mut self.heard)
    }
}

/// The key that repeats: the last one pressed, until it or the next is up.
pub struct Repeating {
    next: Option<Next>,
    /// The wait and what is between repeats, in milliseconds; none, and no key
    /// repeats.
    pace: Option<(f64, f64)>,
}

#[derive(Clone, Copy)]
struct Next {
    key: u32,
    due: f64,
    every: f64,
}

impl Default for Repeating {
    fn default() -> Self {
        let mut made = Self {
            next: None,
            pace: None,
        };
        made.pace(REPEAT_DELAY.cast_unsigned(), REPEAT_RATE.cast_unsigned());
        made
    }
}

impl Repeating {
    /// Repeats `rate` times a second after `delay` milliseconds; for a rate of
    /// 0 never. For the next key: the one now held goes on as it is.
    pub fn pace(&mut self, delay: u32, rate: u32) {
        self.pace = (rate > 0).then(|| (f64::from(delay), 1000.0 / f64::from(rate)));
    }

    pub fn moved(&mut self, key: u32, down: bool, time: f64) {
        if down {
            self.next = self.pace.map(|(delay, every)| Next {
                key,
                due: time + delay,
                every,
            });
        } else if self.next.is_some_and(|next| next.key == key) {
            self.next = None;
        }
    }

    pub fn stop(&mut self) {
        self.next = None;
    }

    /// How long until a key is due; none is held without one.
    pub fn wait(&self, now: f64) -> Option<Duration> {
        self.next
            .map(|next| Duration::from_secs_f64((next.due - now).max(0.0) / 1000.0))
    }

    /// The key to be repeated now. However late this is asked it is once: what
    /// was missed is not made up for.
    pub fn due(&mut self, now: f64) -> Option<u32> {
        let held = self.next.as_mut().filter(|held| held.due <= now)?;
        held.due += held.every;
        if held.due < now {
            held.due = now + held.every;
        }
        Some(held.key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(time: f64, what: What) -> Heard {
        Heard { time, what }
    }

    #[test]
    fn a_key_is_repeated_from_when_it_was_pressed() {
        let mut repeating = Repeating::default();
        assert_eq!(repeating.wait(0.0), None);
        repeating.moved(30, true, 1000.0);
        assert_eq!(repeating.due(1399.0), None);
        assert_eq!(repeating.wait(1390.0), Some(Duration::from_millis(10)));
        assert_eq!(repeating.due(1401.0), Some(30));
        assert_eq!(repeating.due(1432.0), None);
        assert_eq!(repeating.due(1434.0), Some(30));
        // Another key up leaves it, its own ends it.
        repeating.moved(31, false, 1440.0);
        assert_eq!(repeating.due(1467.0), Some(30));
        repeating.moved(30, false, 1470.0);
        assert_eq!(repeating.due(9000.0), None);
    }

    #[test]
    fn a_key_repeats_as_fast_as_it_is_told() {
        let mut repeating = Repeating::default();
        repeating.moved(30, true, 0.0);
        repeating.pace(0, 1000);
        // The one that is held goes on as it was.
        assert_eq!(repeating.due(399.0), None);
        assert_eq!(repeating.due(400.0), Some(30));
        assert_eq!(repeating.due(402.0), None);
        repeating.moved(31, true, 500.0);
        assert_eq!(repeating.due(500.0), Some(31));
        assert_eq!(repeating.due(501.0), Some(31));
        repeating.pace(250, 0);
        repeating.moved(30, true, 600.0);
        assert_eq!(repeating.wait(600.0), None);
        assert_eq!(repeating.due(9000.0), None);
    }

    #[test]
    fn what_was_missed_is_not_made_up_for() {
        let mut repeating = Repeating::default();
        repeating.moved(30, true, 0.0);
        assert_eq!(repeating.due(2000.0), Some(30));
        assert_eq!(repeating.due(2030.0), None);
        assert_eq!(repeating.due(2034.0), Some(30));
    }

    #[test]
    fn a_held_key_waits_once() {
        let mut waiting = Waiting::default();
        waiting.add(at(
            0.0,
            What::Key {
                key: 30,
                down: true,
            },
        ));
        for time in [400.0, 433.0, 466.0] {
            waiting.add(at(time, What::Repeat { key: 30 }));
        }
        let key = What::Key {
            key: 30,
            down: false,
        };
        waiting.add(at(470.0, key.clone()));
        let heard: Vec<Heard> = waiting.take().into();
        assert_eq!(heard.len(), 3);
        assert_eq!(heard[1], at(466.0, What::Repeat { key: 30 }));
        assert_eq!(heard[2], at(470.0, key));
    }

    #[test]
    fn movement_adds_up_and_nothing_else_is_left_out() {
        let mut waiting = Waiting::default();
        let button = |down| What::Button { code: 0x110, down };
        for turn in 0..10 {
            let time = f64::from(turn) * 1000.0;
            for step in 0..1000 {
                let went = What::Went { x: 1.0, y: -0.5 };
                waiting.add(at(time + f64::from(step), went));
            }
            waiting.add(at(time + 1000.0, button(turn % 2 == 0)));
        }
        let heard = waiting.take();
        let buttons: Vec<_> = heard
            .iter()
            .filter(|heard| !heard.what.is_movement())
            .map(|heard| heard.what.clone())
            .collect();
        assert_eq!(
            buttons,
            (0..10).map(|n| button(n % 2 == 0)).collect::<Vec<_>>()
        );
        assert!(heard.len() < MOST_MOVES + 30, "{} wait", heard.len());
        let far = heard
            .iter()
            .fold((0.0, 0.0), |far, heard| match heard.what {
                What::Went { x, y } => (far.0 + x, far.1 + y),
                _ => far,
            });
        assert_eq!(far, (10000.0, -5000.0));
        // All of it before the last button.
        assert_eq!(
            heard.back().map(|heard| heard.what.clone()),
            Some(button(false))
        );
        assert_eq!(waiting.take().len(), 0);
    }

    #[test]
    fn two_fingers_keep_their_own_places() {
        let mut waiting = Waiting::default();
        let touch = |slot, finger| What::Touch { slot, finger };
        waiting.add(at(0.0, touch(0, Finger::Down(0.0, 0.0))));
        waiting.add(at(0.0, touch(1, Finger::Down(1.0, 1.0))));
        for step in 1..=500 {
            let part = f64::from(step) / 1000.0;
            waiting.add(at(part, touch(0, Finger::Moved(part, 0.0))));
            waiting.add(at(part, touch(1, Finger::Moved(1.0 - part, 1.0))));
        }
        waiting.add(at(1.0, touch(0, Finger::Up)));
        let heard: Vec<Heard> = waiting.take().into();
        assert!(heard.len() < MOST_MOVES + 5);
        let last = |slot| {
            heard.iter().rev().find_map(|heard| match heard.what {
                What::Touch {
                    slot: its,
                    finger: Finger::Moved(x, y),
                } if its == slot => Some((x, y)),
                _ => None,
            })
        };
        assert_eq!(last(0), Some((0.5, 0.0)));
        assert_eq!(last(1), Some((0.5, 1.0)));
        assert_eq!(heard.last().unwrap().what, touch(0, Finger::Up));
    }
}
