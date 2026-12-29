//! What programs type of what the user does, on a desktop whose loop stands
//! still now and then. Time is counted here, a millisecond a step, so none of
//! it depends on how busy the computer is.

mod chords;

use std::collections::BTreeMap;

use smithay::input::keyboard::xkb;

use super::wire::Say::{Number, Object};
use super::*;
use crate::linux::display::heard::{Heard, Repeating, Waiting, What};

const KEY: u16 = 3;
const LETTERS: [u32; 6] = [30, 31, 32, 33, 34, 35];
/// A turn of the loop, when nothing holds it up.
const TURN: u32 = 16;
/// As programs repeat a key.
const DELAY: u32 = 400;
const EVERY: u32 = 33;

/// A program that types: a letter for each press, and for each repeat, its own
/// or the desktop's.
struct Typing {
    program: Program,
    keyboard: u32,
    window: u32,
    /// None once the desktop said that it does the repeating.
    repeating: Option<(u32, u32)>,
    repeats: bool,
    down: Vec<u32>,
    typed: Vec<u32>,
    /// How often a letter came by a repeat.
    repeated: usize,
}

impl Typing {
    fn connect(server: &mut Server, seat_version: u32) -> Self {
        let mut wire = Wire::connect(server);
        let compositor = wire.bind("wl_compositor");
        let shell = wire.bind("xdg_wm_base");
        let seat = wire.bind_at("wl_seat", seat_version);
        let mut program = Program {
            wire,
            compositor,
            shell,
            seat,
        };
        let keyboard = program.wire.id();
        program.wire.say(seat, 1, &[Object(keyboard)]);
        let (_, _, window) = program.window(server);
        Self {
            program,
            keyboard,
            window,
            repeating: None,
            repeats: true,
            down: Vec::new(),
            typed: Vec::new(),
            repeated: 0,
        }
    }

    fn live(&mut self, now: u32) {
        self.program.wire.listen();
        for heard in std::mem::take(&mut self.program.wire.heard) {
            if heard.object != self.keyboard {
                continue;
            }
            match heard.opcode {
                // The keyboard is its own, with what is down: that types
                // nothing.
                1 => {
                    let down = heard.number(2) as usize / 4;
                    self.down = (0..down).map(|at| heard.number(3 + at)).collect();
                }
                // It lost the keyboard.
                2 => {
                    self.repeating = None;
                    self.down.clear();
                }
                KEY => self.hear(heard.number(2), heard.number(3), now),
                5 => self.repeats = heard.number(0) > 0,
                _ => {}
            }
        }
        while let Some((key, due)) = self.repeating.filter(|(_, due)| *due <= now) {
            self.typed.push(key);
            self.repeated += 1;
            self.repeating = Some((key, due + EVERY));
        }
    }

    fn hear(&mut self, key: u32, state: u32, now: u32) {
        match state {
            0 => {
                assert!(self.down.contains(&key), "{key} is let go twice");
                self.down.retain(|down| *down != key);
                self.repeating = self.repeating.filter(|(repeating, _)| *repeating != key);
            }
            1 => {
                assert!(!self.down.contains(&key), "{key} is pressed twice");
                self.down.push(key);
                self.typed.push(key);
                self.repeating = self.repeats.then_some((key, now + DELAY));
            }
            _ => {
                assert!(self.down.contains(&key), "{key} repeats and is up");
                assert!(!self.repeats, "both of them repeat {key}");
                self.typed.push(key);
                self.repeated += 1;
            }
        }
    }
}

/// An input method that hands every key on, as Fcitx does: it repeats a held
/// one with a release and a press.
struct Method {
    program: Program,
    grab: u32,
    keyboard: u32,
    repeating: Option<(u32, u32)>,
    /// How long it takes to answer.
    slow: u32,
    answers: Vec<(u32, u32, i32)>,
}

impl Method {
    fn connect(server: &mut Server, slow: u32) -> Self {
        let mut program = Program::connect(server);
        let manager = program.wire.bind("zwp_input_method_manager_v2");
        let (method, grab) = (program.wire.id(), program.wire.id());
        let create = [Object(program.seat), Object(method)];
        program.wire.say(manager, 0, &create);
        program.wire.say(method, 5, &[Object(grab)]);
        let manager = program.wire.bind("zwp_virtual_keyboard_manager_v1");
        let keyboard = program.wire.id();
        let create = [Object(program.seat), Object(keyboard)];
        program.wire.say(manager, 0, &create);
        set_keymap(server, &mut program.wire, keyboard);
        assert!(program.wire.is_answered(server));
        Self {
            program,
            grab,
            keyboard,
            repeating: None,
            slow,
            answers: Vec::new(),
        }
    }

    fn live(&mut self, now: u32) {
        self.program.wire.listen();
        for heard in std::mem::take(&mut self.program.wire.heard) {
            if (heard.object, heard.opcode) != (self.grab, 1) {
                continue;
            }
            let (key, down) = (heard.number(2), heard.number(3));
            if down == 1 {
                self.repeating = Some((key, now + DELAY));
            } else {
                self.repeating = self.repeating.filter(|(repeating, _)| *repeating != key);
            }
            self.answers.push((now + self.slow, key, down as i32));
        }
        if let Some((key, due)) = self.repeating.filter(|(_, due)| *due <= now) {
            self.answers.extend([(now, key, 0), (now, key, 1)]);
            self.repeating = Some((key, due + EVERY));
        }
        let due: Vec<_> = self
            .answers
            .extract_if(.., |answer| answer.0 <= now)
            .collect();
        for (_, key, state) in due {
            let key = [Number(0), Number(key as i32), Number(state)];
            self.program.wire.say(self.keyboard, 1, &key);
        }
    }
}

/// The devices' thread and the desktop's loop, without a display.
struct Desk {
    server: Server,
    waiting: Waiting,
    repeating: Repeating,
    method: Option<Method>,
    /// What the user does, by when.
    hands: BTreeMap<u32, Vec<(u32, bool)>>,
    /// Counted from here, as the server's own clock goes on.
    start: u32,
    now: u32,
}

impl Desk {
    fn new() -> Self {
        let server = server();
        server.state.keys.read_apart(true);
        let start = server.state.time();
        Self {
            server,
            waiting: Waiting::default(),
            repeating: Repeating::default(),
            method: None,
            hands: BTreeMap::new(),
            start,
            now: 0,
        }
    }

    fn hold(&mut self, key: u32, from: u32, long: u32) {
        self.hands.entry(from).or_default().push((key, true));
        self.hands
            .entry(from + long)
            .or_default()
            .push((key, false));
    }

    /// Types `count` letters, one each `gap`; each is let go after `long`.
    fn type_letters(&mut self, from: u32, count: usize, gap: u32, long: u32) -> Vec<u32> {
        let keys: Vec<u32> = LETTERS.into_iter().cycle().take(count).collect();
        for (at, key) in keys.iter().enumerate() {
            self.hold(*key, from + at as u32 * gap, long);
        }
        keys
    }

    fn devices(&mut self) {
        let time = f64::from(self.start + self.now);
        let what = self.hands.remove(&self.now).unwrap_or_default();
        for (key, down) in what {
            let keys = &self.server.state.keys;
            keys.moved(key, down, time as u32);
            if !down || keys.repeats(key) {
                self.repeating.moved(key, down, time);
            }
            let what = What::Key { key, down };
            self.waiting.add(Heard { time, what });
        }
        if let Some(key) = self.repeating.due(time) {
            let what = What::Repeat { key };
            self.waiting.add(Heard { time, what });
        }
    }

    fn turn(&mut self) {
        // What programs asked is answered before the keys are looked at.
        self.server.dispatch().unwrap();
        for Heard { time, what } in self.waiting.take() {
            match what {
                What::Key { key, down } => {
                    self.server.state.key(key, down, true, time as u32);
                }
                What::Repeat { key } => {
                    let time = time as u32;
                    self.server.state.keys.told().repeat(key, time);
                }
                _ => {}
            }
        }
    }

    /// Until `end`. The loop stands still in each of `still`: what it was
    /// about to send stays with it.
    fn run(&mut self, end: u32, still: &[(u32, u32)], programs: &mut [&mut Typing]) {
        while self.now < end {
            self.devices();
            let stands = still
                .iter()
                .any(|(from, long)| (*from..from + long).contains(&self.now));
            if !stands && self.now.is_multiple_of(TURN) {
                self.turn();
            } else if !stands && self.now % TURN == TURN - 1 {
                // It has drawn.
                self.server.flush();
            }
            if let Some(method) = &mut self.method {
                method.live(self.now);
            }
            for program in &mut *programs {
                program.live(self.now);
            }
            self.now += 1;
        }
    }

    fn front(&mut self, program: &mut Typing) {
        self.server.state.activate(Some(program.window));
        program.program.wire.talk(&mut self.server);
        // What it was told when it came up.
        program.live(0);
    }
}

/// A program that repeats keys itself, and one that leaves it to the desktop.
const SEATS: [u32; 2] = [8, 10];

#[test]
fn a_key_pressed_once_is_typed_once_however_long_a_turn_is() {
    for (seat, method) in SEATS.into_iter().flat_map(|seat| {
        // None, one that answers at once, and one that takes its time.
        [None, Some(0), Some(30)].map(|method| (seat, method))
    }) {
        // As one types, and as a barcode scanner does: there the next key is
        // down before the last is up.
        for (gap, long) in [(120, 90), (20, 30)] {
            // The loop stands still from every part of a letter on.
            for from in (500..500 + gap).step_by(7) {
                let mut desk = Desk::new();
                let mut program = Typing::connect(&mut desk.server, seat);
                desk.front(&mut program);
                desk.method = method.map(|slow| Method::connect(&mut desk.server, slow));
                let keys = desk.type_letters(50, 4000 / gap as usize, gap, long);
                let still = [(from, 1200), (2500, 600), (3300, 450)];
                desk.run(5500, &still, &mut [&mut program]);
                assert_eq!(
                    program.typed, keys,
                    "seat {seat}, method {method:?}, {gap} ms a key, still from {from}"
                );
                assert!(program.down.is_empty(), "all of them are up");
            }
        }
    }
}

#[test]
fn a_held_key_repeats_once_whoever_does_it() {
    for seat in SEATS {
        for method in [false, true] {
            let mut desk = Desk::new();
            let mut program = Typing::connect(&mut desk.server, seat);
            desk.front(&mut program);
            if method {
                desk.method = Some(Method::connect(&mut desk.server, 0));
            }
            desk.hold(30, 100, 1500);
            desk.run(3000, &[], &mut [&mut program]);
            assert!(program.typed.iter().all(|key| *key == 30));
            // 1100 ms of repeating, a turn more or less.
            let typed = program.typed.len();
            assert!((33..=36).contains(&typed), "seat {seat}, {method}: {typed}");
        }
    }
}

#[test]
fn a_program_is_told_who_repeats() {
    for (seat, rate) in [(8, 30), (9, 30), (10, 0)] {
        let mut desk = Desk::new();
        let mut program = Typing::connect(&mut desk.server, seat);
        let told = |program: &Typing| {
            let wire = &program.program.wire;
            let mut heard = wire.heard.iter();
            heard
                .rfind(|heard| (heard.object, heard.opcode) == (program.keyboard, 5))
                .map(|heard| (heard.number(0), heard.number(1)))
        };
        program.program.wire.talk(&mut desk.server);
        assert_eq!(told(&program), Some((rate, 400)), "seat {seat}");
    }
}

#[test]
fn repeating_ends_with_the_focus() {
    for seat in SEATS {
        let mut desk = Desk::new();
        let mut first = Typing::connect(&mut desk.server, seat);
        let mut second = Typing::connect(&mut desk.server, seat);
        desk.front(&mut first);
        desk.hold(30, 100, 2000);
        desk.run(1000, &[], &mut [&mut first, &mut second]);
        let typed = first.typed.len();
        assert!(typed > 10);
        desk.server.state.activate(Some(second.window));
        desk.server.flush();
        // It is held on, and the desktop's loop says so.
        desk.run(2050, &[], &mut [&mut first, &mut second]);
        assert_eq!(first.typed.len(), typed);
        assert!(second.typed.is_empty());
        // Let go, it is an ordinary key of the second's.
        desk.run(2200, &[], &mut [&mut first, &mut second]);
        desk.hold(30, 2300, 50);
        desk.run(3000, &[], &mut [&mut first, &mut second]);
        assert_eq!(first.typed.len(), typed);
        assert_eq!(second.typed, [30]);
        assert!(second.down.is_empty());
    }
}

#[test]
fn a_key_that_is_up_is_not_down_in_the_next_program() {
    let mut desk = Desk::new();
    let mut first = Typing::connect(&mut desk.server, 8);
    let mut second = Typing::connect(&mut desk.server, 8);
    desk.front(&mut first);
    desk.hold(30, 100, 400);
    desk.run(200, &[], &mut [&mut first, &mut second]);
    // It is let go while the loop stands still, which then first changes the
    // window.
    desk.run(600, &[(200, 400)], &mut [&mut first, &mut second]);
    assert!(first.down.is_empty());
    desk.server.state.activate(Some(second.window));
    desk.server.flush();
    let wire = &mut second.program.wire;
    wire.listen();
    let enter = wire
        .heard
        .iter()
        .find(|heard| (heard.object, heard.opcode) == (second.keyboard, 1))
        .unwrap();
    assert_eq!(enter.number(2), 0, "no key is down");
    desk.run(1600, &[], &mut [&mut first, &mut second]);
    assert_eq!((first.typed.len(), second.typed.len()), (1, 0));
}

/// With another layout Caps Lock may be a key that repeats.
#[test]
fn a_key_is_let_go_once_when_the_layout_changes_under_it() {
    const CAPS_LOCK: u32 = 58;
    let backspace = Setup {
        options: "caps:backspace".into(),
        ..Default::default()
    };
    let context = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
    let keymaps = [Setup::default(), backspace].map(|setup| setup.keymap(&context).unwrap());
    for (before, after) in [(0, 1), (1, 0)] {
        let mut desk = Desk::new();
        let mut program = Typing::connect(&mut desk.server, 10);
        desk.front(&mut program);
        desk.server.state.keys.set_keymap(&keymaps[before]);
        desk.hold(CAPS_LOCK, 100, 200);
        desk.run(200, &[], &mut [&mut program]);
        assert_eq!(program.down, [CAPS_LOCK]);
        desk.server.state.keys.set_keymap(&keymaps[after]);
        // It asserts itself that nothing is let go twice.
        desk.run(3000, &[], &mut [&mut program]);
        assert!(program.down.is_empty());
        assert_eq!(program.typed, [CAPS_LOCK]);
    }
}

#[test]
fn locking_the_screen_lets_go_of_what_is_held() {
    for seat in SEATS {
        for method in [false, true] {
            let mut desk = Desk::new();
            let mut program = Typing::connect(&mut desk.server, seat);
            desk.front(&mut program);
            if method {
                desk.method = Some(Method::connect(&mut desk.server, 0));
            }
            desk.hold(30, 100, 2000);
            desk.run(1000, &[], &mut [&mut program]);
            desk.server.state.let_go();
            desk.server.flush();
            program.live(1000);
            let typed = program.typed.len();
            desk.run(3000, &[], &mut [&mut program]);
            assert!(program.typed.len() <= typed + 1, "seat {seat}, {method}");
            assert!(program.down.is_empty());
        }
    }
}

#[test]
fn letters_keep_the_shift_they_were_typed_with() {
    const SHIFT: u32 = 42;
    const MODIFIERS: u16 = 4;
    let mut desk = Desk::new();
    let mut program = Typing::connect(&mut desk.server, 8);
    desk.front(&mut program);
    // aBc, all of it while the loop stands still.
    desk.hold(30, 100, 30);
    desk.hold(SHIFT, 150, 60);
    desk.hold(48, 170, 60);
    desk.hold(46, 250, 30);
    let keyboard = program.keyboard;
    desk.run(1500, &[(90, 1200)], &mut []);
    let wire = &mut program.program.wire;
    wire.listen();
    let mut shifted = false;
    let mut typed = Vec::new();
    for heard in wire.heard.iter().filter(|heard| heard.object == keyboard) {
        match heard.opcode {
            MODIFIERS => shifted = heard.number(1) & 1 != 0,
            KEY if heard.number(3) == 1 && heard.number(2) != SHIFT => {
                typed.push((heard.number(2), shifted));
            }
            _ => {}
        }
    }
    assert_eq!(typed, [(30, false), (48, true), (46, false)]);
}

#[test]
fn a_menu_opens_in_answer_to_a_key_let_go_beside_the_loop() {
    let mut desk = Desk::new();
    let mut program = Typing::connect(&mut desk.server, 8);
    desk.front(&mut program);
    desk.hold(30, 100, 50);
    desk.run(149, &[], &mut []);
    program.program.wire.listen();
    program.program.wire.heard.clear();
    // Heard without a turn of the loop.
    desk.run(152, &[(149, 100)], &mut []);
    let wire = &mut program.program.wire;
    wire.listen();
    let release = wire
        .heard
        .iter()
        .find(|heard| (heard.object, heard.opcode) == (program.keyboard, KEY))
        .map(|heard| (heard.number(0), heard.number(3)))
        .unwrap();
    assert_eq!(release.1, 0);
    let surface = wire.id();
    wire.say(program.program.compositor, 0, &[Object(surface)]);
    wire.talk(&mut desk.server);
    let shown = desk.server.state.shown[&program.window].surface.clone();
    let answers = |serial: u32| desk.server.state.answers_input(serial.into(), &shown);
    assert!(answers(release.0));
    assert!(!answers(release.0.wrapping_add(1000)));
}

/// SDL repeats a key for as long as its release is after its press.
#[test]
fn a_keys_times_are_of_one_clock_and_in_order() {
    for method in [false, true] {
        let mut desk = Desk::new();
        let mut program = Typing::connect(&mut desk.server, 8);
        desk.front(&mut program);
        if method {
            desk.method = Some(Method::connect(&mut desk.server, 0));
        }
        desk.type_letters(100, 6, 50, 40);
        desk.run(1500, &[(120, 700)], &mut []);
        let wire = &mut program.program.wire;
        wire.listen();
        let mut since = HashMap::new();
        let mut strokes = 0;
        for heard in &wire.heard {
            if (heard.object, heard.opcode) != (program.keyboard, KEY) {
                continue;
            }
            let (time, key) = (heard.number(1), heard.number(2));
            assert!(time >= desk.start && time < desk.start + 60_000);
            if heard.number(3) == 1 {
                since.insert(key, time);
            } else {
                let long = time.wrapping_sub(since.remove(&key).unwrap());
                assert!(long < 200, "held for {long} ms");
                strokes += 1;
            }
        }
        assert_eq!(strokes, 6);
    }
}
