//! What a program the user does not trust hears of the clipboard: nothing, but
//! for what the user pastes into it.

use std::io::Read;

use super::super::apart::{Pastes, known_as};
use super::wire::Say::{Number, Object, Text};
use super::*;

const LEFT_CTRL: u32 = 29;
const LEFT_ALT: u32 = 56;
const RIGHT_ALT: u32 = 100;
const V: u32 = 47;
const A: u32 = 30;

// Of `wl_data_device`.
const DATA_OFFER: u16 = 0;
const ENTER: u16 = 1;
const SELECTION: u16 = 5;

fn apart() -> Kept {
    Kept::Apart("berrrywine.game".into(), Pastes::Control)
}

/// A program with a window, and what it hears of the clipboard by.
struct Pasting {
    program: Program,
    window: u32,
    manager: u32,
    device: u32,
}

impl Pasting {
    fn connect(server: &mut Server, kept: Kept) -> Self {
        let mut wire = Wire::connect_as(server, kept);
        let compositor = wire.bind("wl_compositor");
        let shell = wire.bind("xdg_wm_base");
        let seat = wire.bind("wl_seat");
        let manager = wire.bind("wl_data_device_manager");
        let device = wire.id();
        wire.say(manager, 1, &[Object(device), Object(seat)]);
        let mut program = Program {
            wire,
            compositor,
            shell,
            seat,
        };
        let (_, _, window) = program.window(server);
        Self {
            program,
            window,
            manager,
            device,
        }
    }

    fn heard(&mut self, server: &mut Server, opcode: u16) -> usize {
        self.program.wire.talk(server);
        self.program.wire.count(self.device, opcode)
    }

    /// Copies `text/plain`; says how often it was told that it had not.
    fn copy(&mut self, server: &mut Server) -> usize {
        let wire = &mut self.program.wire;
        let source = wire.id();
        wire.say(self.manager, 0, &[Object(source)]);
        wire.say(source, 0, &[Text("text/plain")]);
        wire.say(self.device, 1, &[Object(source), Number(0)]);
        wire.talk(server);
        wire.count(source, 2)
    }

    /// What it reads from the offer it heard of last, as `mime`.
    fn read(&mut self, server: &mut Server, mime: &str) -> Vec<u8> {
        let wire = &mut self.program.wire;
        let offers = wire.heard.iter().rev();
        let offer = offers
            .into_iter()
            .find(|event| (event.object, event.opcode) == (self.device, DATA_OFFER))
            .map(|event| event.number(0))
            .unwrap();
        let (mut from, to) = std::io::pipe().unwrap();
        wire.say_with(offer, 1, &[Text(mime)], &[to.as_fd()]);
        drop(to);
        wire.talk(server);
        let mut data = Vec::new();
        from.read_to_end(&mut data).unwrap();
        data
    }
}

/// The desktop copies `text`, with a kind of its own beside it.
fn desktop_copies(server: &mut Server, text: &str) {
    for mime in ["text/plain", "application/x-secret"] {
        server.state.copy_next(mime.into(), text.as_bytes());
    }
    server.state.copy();
}

fn paste(server: &mut Server) {
    paste_with(server, LEFT_CTRL);
}

fn paste_with(server: &mut Server, modifier: u32) {
    type_key(server, modifier, true, true);
    type_key(server, V, true, true);
    type_key(server, V, false, true);
    type_key(server, modifier, false, true);
}

#[test]
fn a_program_of_the_mac_is_pasted_into_with_command() {
    let mut server = server();
    desktop_copies(&mut server, "a");
    let kept = Kept::Apart("executor.game".into(), Pastes::Command);
    let mut mac = Pasting::connect(&mut server, kept);
    server.state.activate(Some(mac.window));
    paste(&mut server);
    // Option+V types a character, also where the right Alt is an Alt to Linux.
    paste_with(&mut server, RIGHT_ALT);
    type_key(&mut server, LEFT_ALT, true, true);
    paste_with(&mut server, RIGHT_ALT);
    type_key(&mut server, LEFT_ALT, false, true);
    assert_eq!(mac.heard(&mut server, SELECTION), 0);
    paste_with(&mut server, LEFT_ALT);
    assert_eq!(mac.heard(&mut server, SELECTION), 1);
    assert_eq!(mac.read(&mut server, "text/plain"), b"a");

    let mut other = Pasting::connect(&mut server, apart());
    server.state.activate(Some(other.window));
    paste_with(&mut server, LEFT_ALT);
    assert_eq!(other.heard(&mut server, SELECTION), 0);
}

#[test]
fn a_program_kept_apart_is_known_as_who_started_it_said() {
    let mut server = server();
    let program = Pasting::connect(&mut server, apart());
    let surface = server.state.shown[&program.window].surface.clone();
    assert_eq!(known_as(&surface).as_deref(), Some("berrrywine.game"));
    let other = Pasting::connect(&mut server, Kept::Sandboxed);
    let surface = server.state.shown[&other.window].surface.clone();
    assert_eq!(known_as(&surface), None);
}

#[test]
fn a_flatpak_has_the_clipboard_with_the_keyboard() {
    let mut server = server();
    desktop_copies(&mut server, "a");
    let mut program = Pasting::connect(&mut server, Kept::Sandboxed);
    server.state.activate(Some(program.window));
    assert_eq!(program.heard(&mut server, SELECTION), 1);
    assert_eq!(program.read(&mut server, "text/plain"), b"a");
}

#[test]
fn a_program_kept_apart_is_handed_what_the_user_pastes_and_no_more() {
    let mut server = server();
    let mut program = Pasting::connect(&mut server, apart());
    desktop_copies(&mut server, "first");
    server.state.activate(Some(program.window));
    desktop_copies(&mut server, "second");
    type_key(&mut server, V, true, true);
    type_key(&mut server, V, false, true);
    assert_eq!(program.heard(&mut server, DATA_OFFER), 0);
    assert_eq!(program.heard(&mut server, SELECTION), 0);

    paste(&mut server);
    assert_eq!(program.heard(&mut server, SELECTION), 1);
    assert_eq!(program.read(&mut server, "text/plain"), b"second");
    assert_eq!(program.read(&mut server, "application/x-secret"), b"");
    // What is copied next is not in what it was handed.
    desktop_copies(&mut server, "third");
    assert_eq!(program.heard(&mut server, SELECTION), 1);
    assert_eq!(program.read(&mut server, "text/plain"), b"");
}

#[test]
fn a_program_kept_apart_is_told_that_there_is_nothing_for_it() {
    let mut server = server();
    let mut program = Pasting::connect(&mut server, apart());
    server.state.activate(Some(program.window));
    server
        .state
        .copy_next("application/x-secret".into(), b"files");
    server.state.copy();
    paste(&mut server);
    assert_eq!(program.heard(&mut server, DATA_OFFER), 0);
    assert_eq!(program.heard(&mut server, SELECTION), 1);
    // What it copied itself is not handed back to it.
    assert_eq!(program.copy(&mut server), 0);
    let heard = program.heard(&mut server, SELECTION);
    paste(&mut server);
    assert_eq!(program.heard(&mut server, SELECTION), heard);
}

#[test]
fn a_program_kept_apart_is_told_when_it_did_not_copy() {
    let mut server = server();
    let mut program = Pasting::connect(&mut server, apart());
    let other = Pasting::connect(&mut server, Kept::Not);
    server.state.activate(Some(program.window));
    type_key(&mut server, A, true, true);
    // The user went on to another before it came to it.
    server.state.activate(Some(other.window));
    assert_eq!(program.copy(&mut server), 1);
    assert_eq!(server.state.clipboard_types(), "");
}

#[test]
fn a_program_kept_apart_is_not_handed_what_is_pasted_elsewhere() {
    let mut server = server();
    let mut apart = Pasting::connect(&mut server, apart());
    let mut other = Pasting::connect(&mut server, Kept::Not);
    desktop_copies(&mut server, "a");
    server.state.activate(Some(other.window));
    paste(&mut server);
    assert_eq!(other.heard(&mut server, SELECTION), 1);
    assert_eq!(apart.heard(&mut server, SELECTION), 0);
}

#[test]
fn a_program_kept_apart_copies_only_in_answer_to_the_user() {
    let mut server = server();
    let mut program = Pasting::connect(&mut server, apart());
    desktop_copies(&mut server, "the user's");
    server.state.activate(Some(program.window));
    assert_eq!(program.copy(&mut server), 1);
    assert_eq!(
        server.state.clipboard_types(),
        "text/plain\napplication/x-secret"
    );
    type_key(&mut server, A, true, true);
    assert_eq!(program.copy(&mut server), 0);
    assert_eq!(server.state.clipboard_types(), "text/plain");
    // Long after is no answer.
    let (to, at) = server.state.last_input.unwrap();
    server.state.last_input = Some((to, at - Duration::from_secs(60)));
    assert_eq!(program.copy(&mut server), 1);
}

#[test]
fn a_drag_passes_over_a_program_kept_apart() {
    for (kept, entered) in [(Kept::Not, 1), (apart(), 0)] {
        let mut server = server();
        let mut program = Pasting::connect(&mut server, kept);
        let surface = server.state.shown[&program.window].surface.clone();
        // Where the pointer is does not matter here, but whom it is over.
        server.state.drag_files(b"file:///home/a\r\n");
        let under = (surface, (0.0, 0.0).into());
        let under = Some(under).filter(|(surface, _)| server.state.may_hear_drag(surface));
        let event = MotionEvent {
            location: (1.0, 1.0).into(),
            serial: SERIAL_COUNTER.next_serial(),
            time: 0,
        };
        let pointer = server.state.pointer.clone();
        pointer.motion(&mut server.state, under, &event);
        assert_eq!(program.heard(&mut server, ENTER), entered);
    }
}
