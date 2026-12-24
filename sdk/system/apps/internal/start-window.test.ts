import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { forgetStart, startFrom, startWindow } from "./start-window.ts";

function held() {
  let done!: () => void;
  const until = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { until, done };
}

test("the window a start came from is known while it starts, and only then", async () => {
  const folder = new Window({ frame: { name: "folder" } });
  const script = held();
  const start = startFrom(folder, "tidy", () => script.until);
  expect(startWindow("tidy")).toBe(folder);
  expect(startWindow("other")).toBeNull();
  script.done();
  await start;
  expect(startWindow("tidy")).toBeNull();
});

test("a script quit while its code still runs leaves no window for the next start", async () => {
  const folder = new Window({ frame: { name: "folder" } });
  const [first, second] = [held(), held()];
  const before = startFrom(folder, "tidy", () => first.until);
  forgetStart("tidy");
  // From the Start menu, which has no window.
  expect(startWindow("tidy")).toBeNull();
  // From the same folder again: the first start's end is not the second's.
  const again = startFrom(folder, "tidy", () => second.until);
  first.done();
  await before;
  expect(startWindow("tidy")).toBe(folder);
  second.done();
  await again;
  expect(startWindow("tidy")).toBeNull();
});
