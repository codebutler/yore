import { expect, test } from "bun:test";
import {
  markPrivateRoom,
  publishedRoomListForTests,
  setRoomList,
  resetPresenceForTests,
} from "./roster.ts";

test("chat bridge publication omits private rooms", () => {
  resetPresenceForTests();
  markPrivateRoom("cal-private", true);
  setRoomList(["public", "cal-private"]); // refreshHostRoomList's input
  expect(publishedRoomListForTests()).toEqual(["public"]);
  resetPresenceForTests();
});

test("Doom publication keeps its sentinel but omits private rooms", () => {
  resetPresenceForTests();
  markPrivateRoom("cal-private", true);
  setRoomList(["public", "cal-private", "🎮 DOOM (match)"]); // syncBuzzRoom's input
  expect(publishedRoomListForTests()).toEqual(["public", "🎮 DOOM (match)"]);
  resetPresenceForTests();
});

test("registering a private room scrubs an already published name", () => {
  resetPresenceForTests();
  setRoomList(["public", "cal-private"]);
  markPrivateRoom("cal-private", true);
  expect(publishedRoomListForTests()).toEqual(["public"]);
  resetPresenceForTests();
});
