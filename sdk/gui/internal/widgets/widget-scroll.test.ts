import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";

test("onScroll bubbles while onOwnScroll observes only the widget's own scroll", () => {
  const outer = new Box().scrollY();
  const inner = new Box().scrollY();
  outer.child(inner);
  const seen: number[] = [];
  const own: number[] = [];
  outer.onScroll(({ top }) => seen.push(top));
  outer.onOwnScroll(({ top }) => own.push(top));
  const { environment, renderer } = recordingEnvironment();
  environment.mount(outer);
  renderer.emit({ type: "scroll", id: outer.id, left: 0, top: 25, width: 200, height: 600 });
  renderer.emit({ type: "scroll", id: inner.id, left: 0, top: 75, width: 100, height: 300 });
  expect(seen).toEqual([25, 75]);
  expect(own).toEqual([25]);
  environment.dispose();
});

test("a watched widget is hidden when it is taken out while it shows, not when it is moved", async () => {
  const list = new Box().scrollY();
  const other = new Box();
  const row = new Box();
  list.child(row).child(other);
  const seen: string[] = [];
  row.observeVisibility(
    list,
    0,
    () => seen.push("show"),
    () => seen.push("hide"),
  );
  const { environment, renderer } = recordingEnvironment();
  environment.mount(list);
  list.remove(row);
  await Promise.resolve();
  expect(seen).toEqual([]); // it never showed
  list.child(row);
  renderer.emit({ type: "visibility", id: row.id, visible: true });
  list.remove(row);
  other.child(row);
  await Promise.resolve();
  expect(seen).toEqual(["show"]);
  other.remove(row);
  await Promise.resolve();
  expect(seen).toEqual(["show", "hide"]);
  list.child(row);
  renderer.emit({ type: "visibility", id: row.id, visible: true });
  row.dispose();
  await Promise.resolve();
  expect(seen).toEqual(["show", "hide", "show"]);
  environment.dispose();
});
