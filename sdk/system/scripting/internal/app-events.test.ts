import { expect, test } from "bun:test";
import { emit, on, property } from "../../bus.ts";
import { shareEvents, type SharedEvent } from "./app-events.ts";

test("what scripts tell each other goes out once, and what comes in goes no further", () => {
  const out: SharedEvent[] = [];
  const heard: unknown[] = [];
  const shared = shareEvents("demo", (event) => void out.push(event));
  const offs = [
    on("script.hi", (payload) => void heard.push(payload)),
    // One told of an event may tell of another at once.
    on("script.hi", () => {
      emit("script.answer", 1);
    }),
  ];
  try {
    emit("script.hi", { n: 1 });
    // The desktop's own topics, and each process's files, are not for others.
    emit("yore.window.closed", {});
    emit("vfs.itemAdded", { path: "/a" });
    const topics = () => out.splice(0).map(({ topic }) => topic);
    expect(topics().sort()).toEqual(["script.answer", "script.hi"]);
    shared.deliver({ topic: "script.hi", payload: { n: 2 }, property: false });
    expect(topics()).toEqual(["script.answer"]);
    shared.deliver({ topic: "yore.window.closed", payload: {}, property: false });
    expect(heard).toEqual([{ n: 1 }, { n: 2 }]);
  } finally {
    for (const off of offs) off();
    shared.stop();
  }
});

test("another app's property is read here as it was told", () => {
  const shared = shareEvents("demo", () => {});
  const route = property("yore.elsewhere.route", null);
  shared.deliver({ topic: "yore.elsewhere.route", payload: [1], property: true });
  expect(route.get()).toEqual([1]);
  shared.stop();
});
