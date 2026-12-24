//! A chord let go before, while and after the keyboard changes hands: with no
//! input method, and with one that takes the keyboard anew for each text field,
//! as Fcitx does, at once or in its own time.

use super::*;

const ENTER: u16 = 1;
const LEAVE: u16 = 2;
const MODIFIERS: u16 = 4;
const CTRL: u32 = 29;
const SHIFT: u32 = 42;
const A: u32 = 30;
const Z: u32 = 44;
const P: u32 = 25;
const ESCAPE: u32 = 1;
/// Of a modifier event.
const CTRL_AND_SHIFT: u32 = 5;
/// How long the program takes to open its popup.
const OPENS: u32 = 40;

/// What Ctrl+Shift+P opens.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Opens {
    /// A list of the program's own, which turns the text field off: Yore's
    /// palette and menus. The window keeps the keyboard.
    Palette,
    /// A popup that holds the keyboard, as other toolkits' menus do.
    Menu,
    /// One with a text field.
    Search,
}

/// An editor: Ctrl+Shift+P opens something, and Escape closes it.
struct Editor {
    program: Program,
    keyboard: u32,
    field: u32,
    xdg: u32,
    window: u32,
    surface: u32,
    what: Opens,
    /// Its surface, and of a popup what is to be destroyed with it.
    open: Option<(u32, Option<[u32; 2]>)>,
    /// When it opens, in answer to which press.
    opens: Option<(u32, u32)>,
    /// As SDL has it: whether the text field is said to be one.
    enabled: bool,
    focus: Option<u32>,
    down: Vec<u32>,
    modifiers: u32,
    /// Letters: where, which, and with which modifiers.
    typed: Vec<(u32, u32, u32)>,
}

impl Editor {
    fn connect(server: &mut Server, what: Opens) -> Self {
        let mut program = Program::connect(server);
        let keyboard = program.wire.id();
        program.wire.say(program.seat, 1, &[Object(keyboard)]);
        let manager = program.wire.bind("zwp_text_input_manager_v3");
        let field = program.wire.id();
        let create = [Object(field), Object(program.seat)];
        program.wire.say(manager, 1, &create);
        let (surface, xdg, window) = program.window(server);
        Self {
            program,
            keyboard,
            field,
            xdg,
            window,
            surface,
            what,
            open: None,
            opens: None,
            enabled: false,
            focus: None,
            down: Vec::new(),
            modifiers: 0,
            typed: Vec::new(),
        }
    }

    fn say_field(&mut self) {
        let types = self.focus.is_some_and(|focus| match self.what {
            Opens::Palette => self.open.is_none(),
            Opens::Menu => focus == self.surface,
            Opens::Search => true,
        });
        if types != self.enabled {
            self.enabled = types;
            let on = if types { 1 } else { 2 };
            self.program.wire.say(self.field, on, &[]);
            self.program.wire.say(self.field, 7, &[]);
        }
    }

    fn live(&mut self, now: u32) {
        self.program.wire.listen();
        for heard in std::mem::take(&mut self.program.wire.heard) {
            if heard.object != self.keyboard {
                continue;
            }
            match heard.opcode {
                ENTER => {
                    self.focus = Some(heard.number(1));
                    let down = heard.number(2) as usize / 4;
                    self.down = (0..down).map(|at| heard.number(3 + at)).collect();
                    self.say_field();
                }
                LEAVE => {
                    self.focus = None;
                    self.down.clear();
                    self.say_field();
                }
                KEY => self.hear(heard.number(0), heard.number(2), heard.number(3), now),
                MODIFIERS => self.modifiers = heard.number(1),
                _ => {}
            }
        }
        if let Some((_, serial)) = self.opens.take_if(|(when, _)| *when <= now) {
            if self.what == Opens::Palette {
                self.open = Some((self.surface, None));
                self.say_field();
                return;
            }
            let (surface, xdg) = self.program.xdg_surface();
            let popup = self.program.popup(xdg, self.xdg);
            let grab = [Object(self.program.seat), Number(serial as i32)];
            self.program.wire.say(popup, 1, &grab);
            self.open = Some((surface, Some([popup, xdg])));
        }
    }

    fn close(&mut self) {
        let Some((surface, popup)) = self.open.take() else {
            return;
        };
        for object in popup.into_iter().flatten() {
            self.program.wire.say(object, 0, &[]);
        }
        if popup.is_some() {
            self.program.wire.say(surface, 0, &[]);
        }
        self.say_field();
    }

    fn hear(&mut self, serial: u32, key: u32, state: u32, now: u32) {
        if state == 0 {
            assert!(self.down.contains(&key), "{key} is let go and was not down");
            self.down.retain(|down| *down != key);
            return;
        }
        assert!(!self.down.contains(&key), "{key} is pressed twice");
        self.down.push(key);
        if key == P && self.modifiers == CTRL_AND_SHIFT {
            self.opens = Some((now + OPENS, serial));
        } else if key == ESCAPE {
            self.close();
        } else if ![CTRL, SHIFT].contains(&key) {
            let on = self.focus.unwrap();
            self.typed.push((on, key, self.modifiers));
        }
    }
}

/// Fcitx: it has the keyboard while a text field is active, and hears nothing
/// of what was sent to it after it was told that none is.
struct Fcitx {
    program: Program,
    keyboards: u32,
    method: u32,
    grab: Option<u32>,
    keyboard: Option<u32>,
    /// What the events since the last `done` say.
    active: Option<bool>,
    /// It looks at what it was sent every so many milliseconds.
    pace: u32,
}

impl Fcitx {
    fn connect(server: &mut Server, pace: u32) -> Self {
        let mut program = Program::connect(server);
        let manager = program.wire.bind("zwp_input_method_manager_v2");
        let keyboards = program.wire.bind("zwp_virtual_keyboard_manager_v1");
        let method = program.wire.id();
        let create = [Object(program.seat), Object(method)];
        program.wire.say(manager, 0, &create);
        assert!(program.wire.is_answered(server));
        Self {
            program,
            keyboards,
            method,
            grab: None,
            keyboard: None,
            active: None,
            pace,
        }
    }

    fn let_go(&mut self) {
        if let Some(grab) = self.grab.take() {
            self.program.wire.say(grab, 0, &[]);
        }
        if let Some(keyboard) = self.keyboard.take() {
            self.program.wire.say(keyboard, 3, &[]);
        }
    }

    fn live(&mut self, server: &mut Server) {
        self.program.wire.listen();
        for heard in std::mem::take(&mut self.program.wire.heard) {
            if heard.object == self.method {
                match heard.opcode {
                    0 => self.active = Some(true),
                    1 => {
                        self.let_go();
                        self.active = Some(false);
                    }
                    5 if self.active.take() == Some(true) => {
                        self.let_go();
                        let wire = &mut self.program.wire;
                        let (keyboard, grab) = (wire.id(), wire.id());
                        let create = [Object(self.program.seat), Object(keyboard)];
                        wire.say(self.keyboards, 0, &create);
                        wire.say(self.method, 5, &[Object(grab)]);
                        (self.keyboard, self.grab) = (Some(keyboard), Some(grab));
                    }
                    _ => {}
                }
                continue;
            }
            let (Some(keyboard), Some(grab)) = (self.keyboard, self.grab) else {
                continue;
            };
            if heard.object != grab {
                continue;
            }
            let wire = &mut self.program.wire;
            let number = |index| Number(heard.number(index) as i32);
            match heard.opcode {
                0 => set_keymap(server, wire, keyboard),
                1 => wire.say(keyboard, 1, &[Number(0), number(2), number(3)]),
                2 => {
                    let modifiers = [number(1), number(2), number(3), number(4)];
                    wire.say(keyboard, 2, &modifiers);
                }
                _ => {}
            }
        }
    }
}

impl Desk {
    /// Ctrl+Shift+P, let go `long` after it went down.
    fn palette(&mut self, long: u32) {
        self.hold(CTRL, 500, 40 + long);
        self.hold(SHIFT, 515, 20 + long);
        self.hold(P, 540, long);
    }

    fn edit(&mut self, end: u32, editors: &mut [&mut Editor], mut method: Option<&mut Fcitx>) {
        while self.now < end {
            self.devices();
            if self.now.is_multiple_of(TURN) {
                self.turn();
                self.server.flush();
            }
            if let Some(method) = &mut method
                && self.now.is_multiple_of(method.pace)
            {
                method.live(&mut self.server);
            }
            for editor in &mut *editors {
                editor.live(self.now);
            }
            self.now += 1;
        }
    }
}

/// Whatever opens, with no input method, a quick one and a slow one, and each
/// time to let go of the chord: `check` has the editor once all is over.
fn at_any_time(hands: impl Fn(&mut Desk, u32), check: impl Fn(&Editor, &str)) {
    for what in [Opens::Palette, Opens::Menu, Opens::Search] {
        for pace in [None, Some(1), Some(90)] {
            for long in (10..200).step_by(3) {
                let mut desk = Desk::new();
                let mut method = pace.map(|pace| Fcitx::connect(&mut desk.server, pace));
                let mut editor = Editor::connect(&mut desk.server, what);
                desk.server.state.activate(Some(editor.window));
                hands(&mut desk, long);
                desk.edit(2500, &mut [&mut editor], method.as_mut());
                let case = format!("{what:?}, method {pace:?}, {long} ms");
                check(&editor, &case);
                assert!(editor.down.is_empty(), "{case}: {:?}", editor.down);
            }
        }
    }
}

#[test]
fn a_letter_has_no_modifier_of_the_chord_that_opened_what_it_is_typed_in() {
    at_any_time(
        |desk, long| {
            desk.palette(long);
            desk.hold(Z, 1500, 60);
        },
        |editor, case| {
            let (open, _) = editor.open.expect(case);
            assert_eq!(editor.focus, Some(open), "{case}");
            assert_eq!(editor.typed, [(open, Z, 0)], "{case}");
        },
    );
}

#[test]
fn a_letter_typed_while_the_keyboard_changes_hands_is_typed_once() {
    at_any_time(
        |desk, long| {
            desk.palette(long);
            desk.hold(A, 560 + long, 40);
        },
        |editor, case| {
            let typed: Vec<_> = editor
                .typed
                .iter()
                .map(|typed| (typed.1, typed.2))
                .collect();
            assert_eq!(typed, [(A, 0)], "{case}");
        },
    );
}

#[test]
fn a_modifier_let_go_as_the_keyboard_comes_back_is_not_held() {
    at_any_time(
        |desk, long| {
            desk.palette(30);
            desk.hold(CTRL, 1000, 30 + long);
            desk.hold(ESCAPE, 1020, 30);
            desk.hold(Z, 1700, 60);
        },
        |editor, case| {
            assert!(editor.open.is_none(), "{case}");
            assert_eq!(editor.focus, Some(editor.surface), "{case}");
            assert_eq!(editor.typed, [(editor.surface, Z, 0)], "{case}");
        },
    );
}

#[test]
fn a_modifier_let_go_as_an_input_method_ends_is_not_held() {
    for another in [false, true] {
        for long in (10..150).step_by(3) {
            let mut desk = Desk::new();
            let mut method = Fcitx::connect(&mut desk.server, 40);
            let mut editor = Editor::connect(&mut desk.server, Opens::Palette);
            desk.server.state.activate(Some(editor.window));
            desk.hold(CTRL, 500, long);
            desk.hold(Z, 1500, 60);
            desk.edit(570, &mut [&mut editor], Some(&mut method));
            drop(method);
            let mut next = another.then(|| Fcitx::connect(&mut desk.server, 40));
            desk.edit(2500, &mut [&mut editor], next.as_mut());
            assert_eq!(
                editor.typed,
                [(editor.surface, Z, 0)],
                "{another}, {long} ms"
            );
            assert!(
                editor.down.is_empty(),
                "{another}, {long} ms: {:?}",
                editor.down
            );
        }
    }
}

#[test]
fn a_modifier_let_go_as_its_window_closes_is_not_held_in_the_next() {
    for long in (10..200).step_by(3) {
        let mut desk = Desk::new();
        let mut method = Fcitx::connect(&mut desk.server, 40);
        let mut first = Editor::connect(&mut desk.server, Opens::Palette);
        let mut second = Editor::connect(&mut desk.server, Opens::Palette);
        desk.server.state.activate(Some(first.window));
        desk.hold(CTRL, 500, long);
        desk.hold(Z, 1500, 60);
        desk.edit(570, &mut [&mut first, &mut second], Some(&mut method));
        drop(first);
        desk.edit(600, &mut [&mut second], Some(&mut method));
        desk.server.state.activate(Some(second.window));
        desk.edit(2500, &mut [&mut second], Some(&mut method));
        assert_eq!(second.typed, [(second.surface, Z, 0)], "{long} ms");
        assert!(second.down.is_empty(), "{long} ms: {:?}", second.down);
    }
}

#[test]
fn a_letter_typed_twice_while_the_keyboard_changes_hands_is_let_go_in_between() {
    at_any_time(
        |desk, long| {
            desk.palette(long);
            desk.hold(A, 560 + long, 25);
            desk.hold(A, 600 + long, 60);
        },
        |editor, case| {
            let typed: Vec<_> = editor
                .typed
                .iter()
                .map(|typed| (typed.1, typed.2))
                .collect();
            assert_eq!(typed, [(A, 0), (A, 0)], "{case}");
        },
    );
}

/// An input method that has the keyboard once and for all. It takes every
/// letter typed while a text field is on, and says nothing of that.
fn keeper(server: &mut Server) -> Program {
    let mut program = Program::connect(server);
    let manager = program.wire.bind("zwp_input_method_manager_v2");
    let (method, grab) = (program.wire.id(), program.wire.id());
    let create = [Object(program.seat), Object(method)];
    program.wire.say(manager, 0, &create);
    program.wire.say(method, 5, &[Object(grab)]);
    assert!(program.wire.is_answered(server));
    program
}

#[test]
fn a_letter_an_input_method_took_is_not_typed_again() {
    for the_window_goes in [false, true] {
        let mut desk = Desk::new();
        let method = keeper(&mut desk.server);
        let mut editor = Editor::connect(&mut desk.server, Opens::Palette);
        desk.server.state.activate(Some(editor.window));
        desk.edit(480, &mut [&mut editor], None);
        // Its text field is turned off, and on again.
        editor.open = Some((editor.surface, None));
        editor.say_field();
        desk.hold(A, 500, 40);
        desk.edit(600, &mut [&mut editor], None);
        editor.open = None;
        editor.say_field();
        desk.hold(Z, 700, 40);
        desk.edit(800, &mut [&mut editor], None);
        assert!(editor.typed.is_empty());
        if the_window_goes {
            desk.server.state.activate(None);
        } else {
            drop(method);
        }
        desk.edit(1000, &mut [&mut editor], None);
        // The first came while no field was on: that one nobody read.
        let typed = [(editor.surface, A, 0)];
        assert_eq!(editor.typed, typed, "{the_window_goes}");
    }
}

#[test]
fn a_letter_typed_in_a_field_that_is_on_for_a_moment_is_typed() {
    let mut desk = Desk::new();
    // It looks after all that: the field is off, on, and off again.
    let mut method = Fcitx::connect(&mut desk.server, 300);
    let mut editor = Editor::connect(&mut desk.server, Opens::Palette);
    desk.server.state.activate(Some(editor.window));
    desk.hold(A, 505, 30);
    desk.edit(480, &mut [&mut editor], Some(&mut method));
    for (open, until) in [(true, 500), (false, 550), (true, 1000)] {
        editor.open = open.then_some((editor.surface, None));
        editor.say_field();
        desk.edit(until, &mut [&mut editor], Some(&mut method));
    }
    assert_eq!(editor.typed, [(editor.surface, A, 0)]);
    assert!(editor.down.is_empty());
}

#[test]
fn a_modifier_a_program_holds_stays_held_as_an_input_method_ends() {
    const HOLDS_SHIFT: i32 = 1;
    let mut desk = Desk::new();
    let method = keeper(&mut desk.server);
    let mut editor = Editor::connect(&mut desk.server, Opens::Palette);
    desk.server.state.activate(Some(editor.window));
    desk.edit(100, &mut [&mut editor], None);

    let mut typist = Program::connect(&mut desk.server);
    let manager = typist.wire.bind("zwp_virtual_keyboard_manager_v1");
    let keyboard = typist.wire.id();
    let create = [Object(typist.seat), Object(keyboard)];
    typist.wire.say(manager, 0, &create);
    set_keymap(&mut desk.server, &mut typist.wire, keyboard);
    let types = |typist: &mut Program, server: &mut Server, key: u32, state: i32| {
        let key = [Number(0), Number(key as i32), Number(state)];
        typist.wire.say(keyboard, 1, &key);
        let held = [state * HOLDS_SHIFT, 0, 0, 0].map(Number);
        typist.wire.say(keyboard, 2, &held);
        assert!(typist.wire.is_answered(server));
    };
    // No keyboard has the second of these.
    types(&mut typist, &mut desk.server, SHIFT, 1);
    types(&mut typist, &mut desk.server, 768, 1);
    desk.edit(200, &mut [&mut editor], None);
    assert_eq!((editor.down.clone(), editor.modifiers), (vec![SHIFT], 1));

    drop(method);
    desk.edit(300, &mut [&mut editor], None);
    assert_eq!((editor.down.clone(), editor.modifiers), (vec![SHIFT], 1));

    types(&mut typist, &mut desk.server, SHIFT, 0);
    desk.edit(400, &mut [&mut editor], None);
    assert_eq!((editor.down.clone(), editor.modifiers), (vec![], 0));
}
