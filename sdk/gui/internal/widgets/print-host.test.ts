import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { PrintHost } from "./print-host.ts";

test("PrintHost is an invisible, inert 0×0 box", () => {
  const host = new PrintHost();
  expect(host.state.layout).toMatchObject({
    position: "absolute",
    width: { value: 0, unit: "px" },
    height: { value: 0, unit: "px" },
    overflowX: "hidden",
    overflowY: "hidden",
  });
  expect(host.state.semantics.inert).toBe(true);
});

test("printContent mounts the content under the host and prints the CONTENT", () => {
  const renderer = new RecordingRenderer();
  const root = new Box();
  const host = new PrintHost();
  root.child(host);
  root.mount(renderer, "app");

  const page = new Box();
  host.printContent(page, { title: "Listing", orientation: "landscape", margin: "narrow" });

  expect(page.parent).toBe(host);
  expect(renderer.commands).toEqual([
    {
      type: "print",
      id: page.id,
      options: { title: "Listing", orientation: "landscape", margin: "narrow" },
    },
  ]);
});

test("the next print replaces and disposes the last content; clearContent drops it", () => {
  const renderer = new RecordingRenderer();
  const host = new PrintHost();
  host.mount(renderer, "app");

  const first = new Box();
  host.printContent(first);
  const second = new Box();
  host.printContent(second);
  expect(first.lifecycle).toBe("disposed");
  expect(host.childNodes).toEqual([second]);

  host.clearContent();
  expect(second.lifecycle).toBe("disposed");
  expect(host.childNodes).toEqual([]);
});

test("pageBreakBefore is a layout fragmentation hint, and can be turned off", () => {
  const page = new Box().pageBreakBefore();
  expect(page.state.layout.pageBreakBefore).toBe(true);
  expect(page.pageBreakBefore(false).state.layout.pageBreakBefore).toBe(false);
});
