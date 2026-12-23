//! A program places its windows, and hears where they are.

use super::wire::Say::{Number, Object};
use super::*;

const COMMIT: u16 = 6;
const POSITION: u16 = 1;
const ITEM_ENTERED: u16 = 4;

#[test]
fn a_window_is_where_its_program_and_then_the_user_put_it() {
    let mut server = server();
    server.state.set_zone((800, 570));
    let mut program = Program::connect(&mut server);
    let manager = program.wire.bind("xx_zone_manager_v1");
    let zone = program.wire.id();
    program.wire.say(manager, 2, &[Object(zone), Object(0)]);
    program.wire.talk(&mut server);
    let size = program
        .wire
        .heard
        .iter()
        .find(|heard| (heard.object, heard.opcode) == (zone, 0))
        .unwrap();
    assert_eq!((size.number(0), size.number(1)), (800, 570));

    let (surface, xdg) = program.xdg_surface();
    let toplevel = program.wire.id();
    program.wire.say(xdg, 1, &[Object(toplevel)]);
    let item = program.wire.id();
    program
        .wire
        .say(manager, 1, &[Object(item), Object(toplevel)]);
    program.wire.say(zone, 1, &[Object(item)]);
    program.wire.say(item, 1, &[Number(40), Number(-3)]);
    program.wire.talk(&mut server);
    // Nothing of it counts before the window's commit.
    assert_eq!(program.wire.count(item, POSITION), 0);
    program.wire.say(surface, COMMIT, &[]);
    program.wire.talk(&mut server);
    assert_eq!(program.wire.count(zone, ITEM_ENTERED), 1);

    let id = server.state.next_id - 1;
    server.state.zoned(id, (100, 20));
    program.wire.talk(&mut server);
    let places: Vec<_> = program
        .wire
        .heard
        .iter()
        .filter(|heard| (heard.object, heard.opcode) == (item, POSITION))
        .map(|heard| (heard.number(0) as i32, heard.number(1) as i32))
        .collect();
    assert_eq!(places, [(40, -3), (100, 20)]);
    assert!(program.wire.refused().is_none());
}
