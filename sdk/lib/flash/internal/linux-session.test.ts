import { expect, test } from "bun:test";
import { hearName, sayName } from "./linux-session.ts";

test("a name goes before what it names, however it is spelled", () => {
  const said = Uint8Array.of(...sayName("localhost/jeu été.swf/score"), 0, 0xbf);
  const { name, rest } = hearName(said);
  expect(name).toBe("localhost/jeu été.swf/score");
  expect([...rest]).toEqual([0, 0xbf]);
});
