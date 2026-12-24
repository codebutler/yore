//! What no client may do to the desktop, and what a client's menu may not do
//! to the user: each said by a client over the wire (`wire.rs`).

mod apart;
mod keys;
mod wire;
mod zones;

use std::fs::File;
use std::io::Write;
use std::os::fd::{AsFd, FromRawFd};
use std::time::Instant;

use super::guards::DEEPEST;
use super::handlers::MOST_NESTED;
use super::*;
use wire::Say::{Number, Object, Text};
use wire::{Wire, server};

/// Skia's own is in the library this one is part of, which no test links.
#[unsafe(no_mangle)]
extern "C" fn yore_skia_gl_reset_state(_: *mut c_void) {}

fn memory(bytes: u64) -> File {
    let fd = unsafe { libc::memfd_create(c"yore-test".as_ptr(), libc::MFD_CLOEXEC) };
    assert!(fd >= 0);
    let file = unsafe { File::from_raw_fd(fd) };
    file.set_len(bytes).unwrap();
    file
}

/// A key as the desktop's loop hands it on, typed now.
fn type_key(server: &mut Server, key: u32, down: bool, forward: bool) {
    let time = server.state.time();
    server.state.key(key, down, forward, time);
}

/// A client of `wl_compositor` and `xdg_wm_base`.
struct Program {
    wire: Wire,
    compositor: u32,
    shell: u32,
    seat: u32,
}

impl Program {
    fn connect(server: &mut Server) -> Self {
        let mut wire = Wire::connect(server);
        let compositor = wire.bind("wl_compositor");
        let shell = wire.bind("xdg_wm_base");
        let seat = wire.bind("wl_seat");
        Self {
            wire,
            compositor,
            shell,
            seat,
        }
    }

    fn surface(&mut self) -> u32 {
        let id = self.wire.id();
        self.wire.say(self.compositor, 0, &[Object(id)]);
        id
    }

    /// A surface and its `xdg_surface`.
    fn xdg_surface(&mut self) -> (u32, u32) {
        let surface = self.surface();
        let id = self.wire.id();
        self.wire.say(self.shell, 2, &[Object(id), Object(surface)]);
        (surface, id)
    }

    /// A window: its surface, its `xdg_surface`, and the server's number of it.
    fn window(&mut self, server: &mut Server) -> (u32, u32, u32) {
        let (surface, xdg) = self.xdg_surface();
        let toplevel = self.wire.id();
        self.wire.say(xdg, 1, &[Object(toplevel)]);
        self.wire.talk(server);
        (surface, xdg, server.state.next_id - 1)
    }
}

#[test]
fn a_pool_of_no_size_costs_only_its_client() {
    let mut server = server();
    let mut other = Wire::connect(&mut server);
    let mut wire = Wire::connect(&mut server);
    let shm = wire.bind("wl_shm");
    let pool = wire.id();
    let memory = memory(4096);
    wire.say_with(shm, 0, &[Object(pool), Number(4096)], &[memory.as_fd()]);
    wire.say(pool, 2, &[Number(8192)]);
    assert!(wire.is_answered(&mut server));
    wire.say(pool, 2, &[Number(0)]);
    wire.talk(&mut server);
    assert_eq!(wire.refused().map(|(object, _)| object), Some(pool));
    assert!(other.is_answered(&mut server));
}

#[test]
fn a_surface_is_not_placed_beside_itself() {
    let mut server = server();
    let mut other = Wire::connect(&mut server);
    for opcode in [2, 3] {
        let mut program = Program::connect(&mut server);
        let (parent, child) = (program.surface(), program.surface());
        let wire = &mut program.wire;
        let subcompositor = wire.bind("wl_subcompositor");
        let subsurface = wire.id();
        wire.say(
            subcompositor,
            1,
            &[Object(subsurface), Object(child), Object(parent)],
        );
        wire.say(subsurface, opcode, &[Object(parent)]);
        assert!(wire.is_answered(&mut server));
        wire.say(subsurface, opcode, &[Object(child)]);
        wire.talk(&mut server);
        assert_eq!(wire.refused(), Some((subsurface, 0)));
    }
    assert!(other.is_answered(&mut server));
}

#[test]
fn what_a_text_field_says_that_nobody_knows_is_left_out() {
    let mut server = server();
    let mut method = Wire::connect(&mut server);
    let manager = method.bind("zwp_input_method_manager_v2");
    let seat = method.bind("wl_seat");
    let instance = method.id();
    method.say(manager, 0, &[Object(seat), Object(instance)]);
    method.talk(&mut server);

    let mut program = Program::connect(&mut server);
    let (surface, _, window) = program.window(&mut server);
    let seat = program.seat;
    let wire = &mut program.wire;
    let manager = wire.bind("zwp_text_input_manager_v3");
    let field = wire.id();
    wire.say(manager, 1, &[Object(field), Object(seat)]);
    wire.talk(&mut server);
    server.state.activate(Some(window));
    wire.talk(&mut server);
    // It was told that it has the focus: what it says is listened to.
    assert_eq!(wire.count(field, 0), 1);
    let _ = surface;
    wire.say(field, 1, &[]);
    wire.say(field, 3, &[Text("abc"), Number(3), Number(3)]);
    wire.say(field, 4, &[Number(77)]);
    wire.say(field, 5, &[Number(1 << 30), Number(3)]);
    wire.say(field, 5, &[Number(1), Number(99)]);
    wire.say(field, 7, &[]);
    assert!(wire.is_answered(&mut server));
    assert_eq!(wire.refused(), None);
    method.talk(&mut server);
    // Text no key makes is written there: commit_string, then done.
    let before = program.wire.count(field, 5);
    assert!(server.state.write_text("é"));
    program.wire.talk(&mut server);
    assert_eq!(program.wire.count(field, 3), 1);
    assert_eq!(program.wire.count(field, 5), before + 1);
    // Whatever somebody sends, the program's connection goes on.
    assert!(!server.state.write_text("\0\u{1b}"));
    assert!(server.state.write_text(&"a\0\u{20ac}".repeat(50_000)));
    assert!(program.wire.is_answered(&mut server));
    assert_eq!(program.wire.refused(), None);
    assert_eq!(program.wire.count(field, 3), 6);
    assert_eq!(program.wire.count(field, 5), before + 6);
    // Another keyboard's letter is written where the key here types another,
    // and not where it is the same: evdev 16 is Q.
    assert!(!server.state.write_key(16, "q"));
    assert!(server.state.write_key(16, "a"));
    assert!(program.wire.is_answered(&mut server));
    assert_eq!(program.wire.count(field, 3), 7);
    // The rest of it reached the input method.
    assert_eq!(
        (method.count(instance, 0), method.count(instance, 2)),
        (1, 1)
    );
}

#[test]
fn a_sandbox_whose_socket_does_not_listen_costs_only_itself() {
    let mut server = server();
    let mut other = Wire::connect(&mut server);
    let mut wire = Wire::connect(&mut server);
    let manager = wire.bind("wp_security_context_manager_v1");
    let context = wire.id();
    // One end of a pair is no socket that anybody can connect to, and with
    // something to read in it the server looks at it.
    let (deaf, mut close) = std::os::unix::net::UnixStream::pair().unwrap();
    close.write_all(b"?").unwrap();
    wire.say_with(
        manager,
        1,
        &[Object(context)],
        &[deaf.as_fd(), close.as_fd()],
    );
    wire.say(context, 4, &[]);
    assert!(wire.is_answered(&mut server));
    assert!(other.is_answered(&mut server));
}

impl Program {
    /// A popup on `xdg`, opened from the `xdg_surface` `parent`.
    fn popup(&mut self, xdg: u32, parent: u32) -> u32 {
        let (positioner, popup) = (self.wire.id(), self.wire.id());
        self.wire.say(self.shell, 1, &[Object(positioner)]);
        self.wire.say(positioner, 1, &[Number(50), Number(50)]);
        self.wire
            .say(positioner, 2, &[Number(0), Number(0), Number(1), Number(1)]);
        self.wire
            .say(xdg, 2, &[Object(popup), Object(parent), Object(positioner)]);
        popup
    }
}

const INVALID_POPUP_PARENT: u32 = 3;

#[test]
fn a_popup_is_not_opened_from_itself() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, xdg) = program.xdg_surface();
    let popup = program.popup(xdg, xdg);
    program.wire.talk(&mut server);
    assert_eq!(program.wire.refused(), Some((popup, INVALID_POPUP_PARENT)));
}

#[test]
fn popups_are_not_opened_from_each_other() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, window, _) = program.window(&mut server);
    let ((_, one), (_, other)) = (program.xdg_surface(), program.xdg_surface());
    let first = program.popup(one, window);
    program.popup(other, one);
    assert!(program.wire.is_answered(&mut server));
    // The first is opened again, from the one that was opened from it.
    program.wire.say(first, 0, &[]);
    let again = program.popup(one, other);
    program.wire.talk(&mut server);
    assert_eq!(program.wire.refused(), Some((again, INVALID_POPUP_PARENT)));
}

#[test]
fn a_menu_is_moved_into_the_room_the_desktop_gives_it() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, window, parent) = program.window(&mut server);
    let (surface, xdg) = program.xdg_surface();
    let (positioner, popup) = (program.wire.id(), program.wire.id());
    let wire = &mut program.wire;
    wire.say(program.shell, 1, &[Object(positioner)]);
    wire.say(positioner, 1, &[Number(50), Number(60)]);
    wire.say(
        positioner,
        2,
        &[Number(30), Number(40), Number(1), Number(1)],
    );
    // From the top left, down and to the right; it may be slid either way.
    wire.say(positioner, 3, &[Number(5)]);
    wire.say(positioner, 4, &[Number(8)]);
    wire.say(positioner, 5, &[Number(1 | 2)]);
    wire.say(
        xdg,
        2,
        &[Object(popup), Object(window), Object(positioner)],
    );
    server.state.events.clear();
    wire.say(surface, 6, &[]);
    wire.talk(&mut server);
    let asked = server
        .state
        .events
        .iter()
        .find(|event| event.values[0] == f64::from(Kind::PopupPlace as i32))
        .unwrap();
    assert_eq!(
        asked.values[4..9],
        [f64::from(parent), 30.0, 40.0, 50.0, 60.0]
    );
    let id = asked.values[1] as u32;
    // The room ends 60 right of and 85 under the window's corner.
    let room = Rectangle::new((-100, -100).into(), (160, 185).into());
    server.state.place_popup(id, room);
    wire.talk(&mut server);
    let placed = wire
        .heard
        .iter()
        .find(|heard| (heard.object, heard.opcode) == (popup, 0))
        .unwrap();
    assert_eq!((0..4).map(|at| placed.number(at)).collect::<Vec<_>>(), [10, 25, 50, 60]);
}

#[test]
fn menus_open_from_menus_but_not_without_end() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, mut parent, _) = program.window(&mut server);
    for _ in 0..MOST_NESTED {
        let (_, xdg) = program.xdg_surface();
        program.popup(xdg, parent);
        parent = xdg;
    }
    assert!(program.wire.is_answered(&mut server));
    let (_, xdg) = program.xdg_surface();
    let popup = program.popup(xdg, parent);
    program.wire.talk(&mut server);
    assert_eq!(program.wire.refused(), Some((popup, INVALID_POPUP_PARENT)));
}

impl Program {
    /// The user types in its window, which a menu may be opened in answer to:
    /// the menu of `xdg_surface` `parent`, which holds the keyboard. Gives its
    /// `xdg_surface`, its `xdg_popup` and the server's number of it.
    fn menu(&mut self, server: &mut Server, parent: u32) -> (u32, u32, u32) {
        type_key(server, 30, true, true);
        type_key(server, 30, false, true);
        let serial: u32 = server.state.input.back().unwrap().0.into();
        let (_, xdg) = self.xdg_surface();
        let popup = self.popup(xdg, parent);
        self.wire
            .say(popup, 1, &[Object(self.seat), Number(serial as i32)]);
        self.wire.talk(server);
        (xdg, popup, server.state.next_id - 1)
    }

    fn was_ended(&self, popup: u32) -> bool {
        self.wire.count(popup, 1) == 1
    }
}

/// The number of the surface that hears the keys.
fn typed_in(server: &Server) -> Option<u32> {
    let focus = server.state.keyboard.current_focus()?;
    server.state.id_of(&focus.0)
}

#[test]
fn a_dismissed_menu_does_not_keep_the_keyboard() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, xdg, window) = program.window(&mut server);
    server.state.activate(Some(window));
    let (menu_xdg, menu, first) = program.menu(&mut server, xdg);
    assert_eq!(typed_in(&server), Some(first));
    let (_, submenu, second) = program.menu(&mut server, menu_xdg);
    assert_eq!(typed_in(&server), Some(second));
    // A press inside its own program is the program's to answer.
    server.state.dismiss_popups(window);
    assert_eq!(typed_in(&server), Some(second));
    // One elsewhere ends both, whether the program answers or not.
    server.state.dismiss_popups(0);
    assert_eq!(typed_in(&server), Some(window));
    assert!(server.state.grabs.is_empty());
    program.wire.talk(&mut server);
    let ended: Vec<u32> = program
        .wire
        .heard
        .iter()
        .filter(|heard| heard.opcode == 1 && [menu, submenu].contains(&heard.object))
        .map(|heard| heard.object)
        .collect();
    assert_eq!(ended, [submenu, menu]);
    // One that is ended alone takes those opened from it with it.
    let (outer_xdg, _, outer) = program.menu(&mut server, xdg);
    program.menu(&mut server, outer_xdg);
    server.state.close(outer);
    assert_eq!(typed_in(&server), Some(window));
    assert!(server.state.grabs.is_empty());
    // It takes them down, and the window is typed in all the same.
    program.wire.say(submenu, 0, &[]);
    program.wire.say(menu, 0, &[]);
    assert!(program.wire.is_answered(&mut server));
    assert_eq!(typed_in(&server), Some(window));
}

#[test]
fn a_menu_ends_when_another_window_becomes_active() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let mut other = Program::connect(&mut server);
    let (_, xdg, window) = program.window(&mut server);
    let (_, _, second) = program.window(&mut server);
    let (_, _, others) = other.window(&mut server);
    for next in [Some(others), Some(second), None] {
        server.state.activate(Some(window));
        let (_, menu, number) = program.menu(&mut server, xdg);
        assert_eq!(typed_in(&server), Some(number));
        // Its own window, said to be active once more, changes nothing.
        server.state.activate(Some(window));
        assert_eq!(typed_in(&server), Some(number));
        server.state.activate(next);
        assert_eq!(typed_in(&server), next);
        assert!(server.state.grabs.is_empty());
        program.wire.talk(&mut server);
        assert!(program.was_ended(menu));
    }
}

#[test]
fn a_panels_menu_stays_whatever_window_is_active() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let (_, _, window) = program.window(&mut server);
    let mut panel = Program::connect(&mut server);
    let shell = panel.wire.bind("zwlr_layer_shell_v1");
    let (surface, layer) = (panel.surface(), panel.wire.id());
    panel.wire.say(
        shell,
        0,
        &[
            Object(layer),
            Object(surface),
            Object(0),
            Number(2),
            Text("panel"),
        ],
    );
    panel.wire.talk(&mut server);
    let number = server.state.next_id - 1;
    server.state.activate(Some(number));
    // A panel's popup has no parent among windows, and is given one after.
    let (_, menu, popup) = panel.menu(&mut server, 0);
    panel.wire.say(layer, 5, &[Object(menu)]);
    assert!(panel.wire.is_answered(&mut server));
    server.state.activate(Some(window));
    assert_eq!(typed_in(&server), Some(popup));
    // A press on a window ends it like any other.
    server.state.dismiss_popups(window);
    assert_eq!(typed_in(&server), Some(window));
    panel.wire.talk(&mut server);
    assert!(panel.was_ended(menu));
    // So does the lock, and behind it no other gets the keyboard.
    server.state.activate(Some(number));
    let (_, menu, _) = panel.menu(&mut server, 0);
    server.state.shut(true);
    assert_eq!(typed_in(&server), None);
    panel.wire.talk(&mut server);
    assert!(panel.was_ended(menu));
    let (_, menu, _) = panel.menu(&mut server, 0);
    assert_eq!(typed_in(&server), None);
    panel.wire.talk(&mut server);
    assert!(panel.was_ended(menu));
    server.state.shut(false);
    server.state.activate(Some(window));
    assert_eq!(typed_in(&server), Some(window));
}

impl Program {
    /// Gives `surface` a picture of `width × height`, black.
    fn draw(&mut self, surface: u32, width: i32, height: i32) {
        let bytes = width * height * 4;
        let memory = memory(bytes as u64);
        let shm = self.wire.bind("wl_shm");
        let (pool, buffer) = (self.wire.id(), self.wire.id());
        self.wire
            .say_with(shm, 0, &[Object(pool), Number(bytes)], &[memory.as_fd()]);
        self.wire.say(
            pool,
            0,
            &[
                Object(buffer),
                Number(0),
                Number(width),
                Number(height),
                Number(width * 4),
                Number(1),
            ],
        );
        self.wire
            .say(surface, 1, &[Object(buffer), Number(0), Number(0)]);
        self.wire.say(
            surface,
            2,
            &[Number(0), Number(0), Number(width), Number(height)],
        );
        self.wire.say(surface, 6, &[]);
    }

    /// A window that shows something: its surface and the server's number.
    fn shown_window(&mut self, server: &mut Server) -> (u32, u32) {
        let (surface, xdg, window) = self.window(server);
        self.wire.say(surface, 6, &[]);
        self.wire.talk(server);
        let configured = self
            .wire
            .heard
            .iter()
            .find(|heard| (heard.object, heard.opcode) == (xdg, 0));
        let serial = configured.unwrap().number(0);
        self.wire.say(xdg, 4, &[Object(serial)]);
        self.draw(surface, 100, 100);
        self.wire.talk(server);
        assert!(server.state.shown[&window].announced);
        (surface, window)
    }
}

/// The last number an event of `object` said.
fn last(wire: &Wire, object: u32, opcode: u16) -> Option<u32> {
    wire.heard
        .iter()
        .rfind(|heard| (heard.object, heard.opcode) == (object, opcode))
        .map(|heard| heard.number(0))
}

#[test]
fn a_running_program_hears_a_new_scale() {
    const PREFERRED_BUFFER_SCALE: u16 = 2;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let output = program.wire.bind("wl_output");
    let manager = program.wire.bind("wp_fractional_scale_manager_v1");
    let (surface, _) = program.shown_window(&mut server);
    let fraction = program.wire.id();
    program
        .wire
        .say(manager, 1, &[Object(fraction), Object(surface)]);
    program.wire.talk(&mut server);
    assert_eq!(last(&program.wire, fraction, 0), Some(120));
    server.state.set_output(800, 600, 1.5);
    program.wire.talk(&mut server);
    assert_eq!(last(&program.wire, fraction, 0), Some(180));
    assert_eq!(
        last(&program.wire, surface, PREFERRED_BUFFER_SCALE),
        Some(2)
    );
    // So does a part of the window that is made after.
    let subcompositor = program.wire.bind("wl_subcompositor");
    let (child, role) = (program.surface(), program.wire.id());
    let arguments = [Object(role), Object(child), Object(surface)];
    program.wire.say(subcompositor, 1, &arguments);
    program.wire.talk(&mut server);
    assert_eq!(last(&program.wire, child, 0), Some(output));
    assert_eq!(last(&program.wire, child, PREFERRED_BUFFER_SCALE), Some(2));
}

#[test]
fn the_clipboard_is_kept_while_who_filled_it_is_there() {
    let mut server = server();
    let mut front = Program::connect(&mut server);
    let (_, _, window) = front.window(&mut server);
    server.state.activate(Some(window));
    // Another program copies, one that has no window (`wl-copy`).
    let mut copier = Wire::connect(&mut server);
    copy(&mut copier);
    assert!(copier.is_answered(&mut server));
    assert_eq!(server.state.clipboard_types(), "text/plain");
    // The program that was in front then is closed, and another comes there.
    drop(front);
    let mut next = Program::connect(&mut server);
    let (_, _, window) = next.window(&mut server);
    server.state.activate(Some(window));
    next.wire.talk(&mut server);
    assert_eq!(server.state.clipboard_types(), "text/plain");
    drop(copier);
    next.wire.talk(&mut server);
    assert_eq!(server.state.clipboard_types(), "");
    // Nobody is in front after the last program is gone.
    copy(&mut next.wire);
    assert!(next.wire.is_answered(&mut server));
    assert_eq!(server.state.clipboard_types(), "text/plain");
    drop(next);
    for _ in 0..2 {
        server.dispatch().unwrap();
    }
    assert_eq!(server.state.clipboard_types(), "");
}

/// Copies text as `wl-copy` does.
fn copy(wire: &mut Wire) {
    let seat = wire.bind("wl_seat");
    let manager = wire.bind("zwlr_data_control_manager_v1");
    let (source, device) = (wire.id(), wire.id());
    wire.say(manager, 0, &[Object(source)]);
    wire.say(source, 0, &[Text("text/plain")]);
    wire.say(manager, 1, &[Object(device), Object(seat)]);
    wire.say(device, 0, &[Object(source)]);
}

#[test]
fn a_surface_that_is_not_shown_goes_on_at_a_displays_pace() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    // As the picture of a cursor that moves is drawn: a commit for each answer.
    let surface = program.surface();
    let mut frames = 0;
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(200) {
        let answer = program.wire.id();
        program.wire.say(surface, 3, &[Object(answer)]);
        program.wire.say(surface, 6, &[]);
        program.wire.talk(&mut server);
        while program.wire.count(answer, 0) == 0 {
            // The desktop sleeps until the server has something to do.
            let mut waits = libc::pollfd {
                fd: server.events.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            assert_eq!(unsafe { libc::poll(&raw mut waits, 1, 1000) }, 1);
            program.wire.talk(&mut server);
        }
        frames += 1;
    }
    assert!((1..=14).contains(&frames), "{frames} frames in 200 ms");
}

#[test]
fn caps_lock_pressed_unheard_is_on_in_the_next_key_that_is_heard() {
    const KEY: u16 = 3;
    const MODIFIERS: u16 = 4;
    const CAPS_LOCK: u32 = 58;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let keyboard = program.wire.id();
    program.wire.say(program.seat, 1, &[Object(keyboard)]);
    let (_, _, window) = program.window(&mut server);
    server.state.activate(Some(window));
    program.wire.talk(&mut server);
    program.wire.heard.clear();
    // As over the lock screen.
    type_key(&mut server, CAPS_LOCK, true, false);
    type_key(&mut server, CAPS_LOCK, false, false);
    program.wire.talk(&mut server);
    assert!(program.wire.heard.is_empty());
    type_key(&mut server, 30, true, true);
    type_key(&mut server, 30, false, true);
    program.wire.talk(&mut server);
    let heard: Vec<(u16, u32)> = program
        .wire
        .heard
        .iter()
        .filter(|heard| heard.object == keyboard)
        .map(|heard| {
            let locked = heard.opcode == MODIFIERS;
            (heard.opcode, if locked { heard.number(3) } else { 0 })
        })
        .collect();
    assert_eq!(heard, [(MODIFIERS, 2), (KEY, 0), (KEY, 0)]);
}

#[test]
fn another_layout_reaches_a_running_program() {
    const KEYMAP: u16 = 0;
    const KEY: u16 = 3;
    const MODIFIERS: u16 = 4;
    const REPEAT: u16 = 5;
    const CAPS_LOCK: u32 = 58;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    // One that repeats keys itself, and one that leaves it to the desktop.
    let [keyboard, left] = [9, 10].map(|version| {
        let seat = program.wire.bind_at("wl_seat", version);
        let keyboard = program.wire.id();
        program.wire.say(seat, 1, &[Object(keyboard)]);
        keyboard
    });
    let (_, _, window) = program.window(&mut server);
    server.state.activate(Some(window));
    type_key(&mut server, CAPS_LOCK, true, true);
    type_key(&mut server, CAPS_LOCK, false, true);
    program.wire.talk(&mut server);
    program.wire.heard.clear();
    let setup = Setup {
        layout: "us,de".into(),
        active: 1,
        delay: 250,
        rate: 40,
        ..Default::default()
    };
    server.state.set_keyboard(&setup).unwrap();
    type_key(&mut server, 30, true, true);
    program.wire.talk(&mut server);
    let heard = program.wire.heard.iter();
    let heard: Vec<_> = heard.filter(|heard| heard.object == keyboard).collect();
    let before_key = heard.iter().position(|heard| heard.opcode == KEY).unwrap();
    let last = |opcode| {
        let said = heard[..before_key]
            .iter()
            .rfind(|heard| heard.opcode == opcode);
        *said.unwrap()
    };
    assert_eq!(last(KEYMAP).number(0), 1);
    let pace = last(REPEAT);
    assert_eq!((pace.number(0), pace.number(1)), (40, 250));
    let mut told = program.wire.heard.iter();
    let told = told.rfind(|heard| (heard.object, heard.opcode) == (left, REPEAT));
    assert_eq!(told.unwrap().number(0), 0);
    // Caps Lock is on, and the second layout in use.
    let modifiers = last(MODIFIERS);
    assert_eq!((modifiers.number(3), modifiers.number(4)), (2, 1));
    assert_eq!(server.state.keyboard_layout(Some(0)), 0);
    assert_eq!(server.state.keyboard_layout(Some(2)), 0);
    let none = Setup {
        layout: "no-such".into(),
        ..Default::default()
    };
    assert!(server.state.set_keyboard(&none).is_err());
}

fn set_keymap(server: &mut Server, wire: &mut Wire, keyboard: u32) {
    let seat = server.state.keyboard.clone();
    let text = seat.with_xkb_state(&mut server.state, |context| {
        let xkb = context.xkb().lock().unwrap();
        unsafe { xkb.keymap() }.get_as_string(smithay::input::keyboard::xkb::KEYMAP_FORMAT_TEXT_V1)
    });
    let mut keymap = memory(0);
    keymap.write_all(text.as_bytes()).unwrap();
    keymap.write_all(&[0]).unwrap();
    let arguments = [Number(1), Number(text.len() as i32 + 1)];
    wire.say_with(keyboard, 0, &arguments, &[keymap.as_fd()]);
}

#[test]
fn a_menu_opens_in_answer_to_a_key_an_input_method_gave_back() {
    const KEY: u16 = 3;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let heard = program.wire.id();
    program.wire.say(program.seat, 1, &[Object(heard)]);
    let (_, xdg, window) = program.window(&mut server);
    server.state.activate(Some(window));
    let mut method = Program::connect(&mut server);
    let manager = method.wire.bind("zwp_virtual_keyboard_manager_v1");
    let keyboard = method.wire.id();
    let create = [Object(method.seat), Object(keyboard)];
    method.wire.say(manager, 0, &create);
    set_keymap(&mut server, &mut method.wire, keyboard);
    let mut opened_by = |server: &mut Server, key: i32| {
        method
            .wire
            .say(keyboard, 1, &[Number(0), Number(key), Number(1)]);
        assert!(method.wire.is_answered(server));
        program.wire.talk(server);
        let last = program.wire.heard.iter().rev();
        let serial = last
            .into_iter()
            .find(|event| event.object == heard && event.opcode == KEY)
            .map(|event| event.number(0))
            .unwrap();
        let (_, menu_xdg) = program.xdg_surface();
        let popup = program.popup(menu_xdg, xdg);
        let grab = [Object(program.seat), Number(serial as i32)];
        program.wire.say(popup, 1, &grab);
        program.wire.talk(server);
        !program.was_ended(popup)
    };
    // The user is holding one key, and never touched the other.
    type_key(&mut server, 106, true, true);
    assert!(opened_by(&mut server, 106));
    assert!(!opened_by(&mut server, 30));
}

/// An input method repeats a held key with a release and a press at the time of
/// the first press, and hands on the release at its own. SDL repeats a key for
/// as long as the release is after the press: all of the hold once more.
#[test]
fn a_key_given_back_has_the_time_it_goes_on() {
    const KEY: u16 = 3;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let heard = program.wire.id();
    program.wire.say(program.seat, 1, &[Object(heard)]);
    let (_, _, window) = program.window(&mut server);
    server.state.activate(Some(window));
    let mut method = Program::connect(&mut server);
    let manager = method.wire.bind("zwp_virtual_keyboard_manager_v1");
    let keyboard = method.wire.id();
    let create = [Object(method.seat), Object(keyboard)];
    method.wire.say(manager, 0, &create);
    set_keymap(&mut server, &mut method.wire, keyboard);
    let from = server.state.time();
    let held = 1_000_000;
    // Pressed, repeated twice, let go.
    let keys = [(held, 1), (held, 0), (held, 1), (held, 0), (held, 1)];
    for (time, state) in keys.into_iter().chain([(held + 900, 0)]) {
        let key = [Number(time), Number(30), Number(state)];
        method.wire.say(keyboard, 1, &key);
        assert!(method.wire.is_answered(&mut server));
    }
    program.wire.talk(&mut server);
    let events = program.wire.heard.iter();
    let times: Vec<u32> = events
        .filter(|event| event.object == heard && event.opcode == KEY)
        .map(|event| event.number(1))
        .collect();
    assert_eq!(times.len(), 6);
    assert!(times.is_sorted());
    assert!(times[0] >= from && times[5] <= server.state.time());
}

#[test]
fn a_keymap_smaller_than_it_is_said_to_be_is_left_out() {
    const PAGE: i32 = 4096;
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let manager = program.wire.bind("zwp_virtual_keyboard_manager_v1");
    let keyboard = program.wire.id();
    let create = [Object(program.seat), Object(keyboard)];
    program.wire.say(manager, 0, &create);
    let keymap = memory(PAGE as u64);
    // Past the file's end there is nothing to read, and none at all is one
    // byte less than nothing.
    for size in [4 * PAGE, 0] {
        let keymap = &[keymap.as_fd()];
        program
            .wire
            .say_with(keyboard, 0, &[Number(1), Number(size)], keymap);
    }
    let (pipe, _writer) = std::io::pipe().unwrap();
    program
        .wire
        .say_with(keyboard, 0, &[Number(1), Number(PAGE)], &[pipe.as_fd()]);
    assert!(program.wire.is_answered(&mut server));
    // A real one is taken: a key before it would end the client.
    set_keymap(&mut server, &mut program.wire, keyboard);
    program
        .wire
        .say(keyboard, 1, &[Number(0), Number(30), Number(1)]);
    assert!(program.wire.is_answered(&mut server));
}

#[test]
fn a_window_has_so_many_layers_in_one_another() {
    let mut server = server();
    let mut program = Program::connect(&mut server);
    let subcompositor = program.wire.bind("wl_subcompositor");
    let inside = |program: &mut Program, child: u32, parent: u32| {
        let role = program.wire.id();
        let arguments = [Object(role), Object(child), Object(parent)];
        program.wire.say(subcompositor, 1, &arguments);
    };
    // From the outside in, and two such halves put together.
    let chain = |program: &mut Program, length: usize| {
        let first = program.surface();
        let mut last = first;
        for _ in 1..length {
            let next = program.surface();
            inside(program, next, last);
            last = next;
        }
        (first, last)
    };
    let (_, end) = chain(&mut program, DEEPEST / 2);
    let (start, _) = chain(&mut program, DEEPEST / 2);
    let (other, _) = chain(&mut program, DEEPEST / 2 + 1);
    let role = program.wire.id();
    let whole = [Object(role), Object(start), Object(end)];
    program.wire.say(subcompositor, 1, &whole);
    assert!(program.wire.is_answered(&mut server));
    let role = program.wire.id();
    let too_deep = [Object(role), Object(other), Object(end)];
    program.wire.say(subcompositor, 1, &too_deep);
    assert!(!program.wire.is_answered(&mut server));
}

#[test]
fn a_clipboard_manager_with_a_window_may_go_with_the_clipboard() {
    let mut server = server();
    let mut manager = Program::connect(&mut server);
    let (_, _, window) = manager.window(&mut server);
    server.state.activate(Some(window));
    copy(&mut manager.wire);
    assert!(manager.wire.is_answered(&mut server));
    assert_eq!(server.state.clipboard_types(), "text/plain");
    // Its window goes first, and the keyboard with it, while what it hears
    // the clipboard by is still there to be told.
    drop(manager);
    for _ in 0..2 {
        server.dispatch().unwrap();
    }
    assert_eq!(server.state.clipboard_types(), "");
}
