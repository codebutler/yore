import { expect, test } from "bun:test";
import type {
  DBusCall,
  DBusConnection,
  DBusMatch,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { emit } from "../../../sdk/system/bus.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../../sdk/system/windows/internal/index.ts";
import { followPopupRoom } from "./popup-room.ts";

const settled = () => new Promise((done) => setTimeout(done, 0));

test("the room is asked for with the first window, and again when it changes", async () => {
  let height = 872;
  let asked = 0;
  let changed = () => {};
  const bus = {
    call({ member }: DBusCall) {
      expect(member).toBe("PopupRoom");
      asked++;
      return Promise.resolve([1440, height]);
    },
    subscribe({ member }: DBusMatch, listener: () => void) {
      expect(member).toBe("RoomChanged");
      changed = listener;
      return () => {
        changed = () => {};
      };
    },
  } as unknown as DBusConnection;
  const told: number[] = [];
  const stop = followPopupRoom(
    () => Promise.resolve(bus),
    (room) => told.push(room.height),
  );
  await settled();
  expect(asked).toBe(0);
  emit(TOPIC_WINDOWS_CHANGED);
  emit(TOPIC_WINDOWS_CHANGED);
  await settled();
  expect(told).toEqual([872]);
  height = 840;
  changed();
  await settled();
  expect(told).toEqual([872, 840]);
  stop();
  changed();
  await settled();
  expect(asked).toBe(2);
});

test("on another desktop nothing is told", async () => {
  const bus = {
    call: () => Promise.reject(new Error("no such name")),
    subscribe: () => () => {},
  } as unknown as DBusConnection;
  const told: unknown[] = [];
  const stop = followPopupRoom(
    () => Promise.resolve(bus),
    (room) => told.push(room),
  );
  emit(TOPIC_WINDOWS_CHANGED);
  await settled();
  stop();
  expect(told).toEqual([]);
});
