import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";

test("onScroll observes only the widget's own scroll", () => {
  const outer = new Box().scrollY();
  const inner = new Box().scrollY();
  outer.child(inner);
  const seen: number[] = [];
  outer.onScroll(({ top }) => seen.push(top));
  const { environment, renderer } = recordingEnvironment();
  environment.mount(outer);
  renderer.emit({ type: "scroll", id: outer.id, left: 0, top: 25, width: 200, height: 600 });
  renderer.emit({ type: "scroll", id: inner.id, left: 0, top: 75, width: 100, height: 300 });
  expect(seen).toEqual([25]);
  environment.dispose();
});
