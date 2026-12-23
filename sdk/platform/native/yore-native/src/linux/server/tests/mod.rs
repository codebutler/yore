//! What no client may do to the desktop, and what a client's menu may not do
//! to the user: each said by a client over the wire (`wire.rs`).

mod wire;

use std::fs::File;
use std::os::fd::{AsFd, FromRawFd};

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
    wire.say_with(shm, 0, &[Object(pool), Number(4096)], Some(memory.as_fd()));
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
    // The rest of it reached the input method.
    assert_eq!(
        (method.count(instance, 0), method.count(instance, 2)),
        (1, 1)
    );
}
