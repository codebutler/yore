import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { PrintHost } from "./print-host.ts";
import { Image } from "./image.ts";
import { Canvas } from "./canvas.ts";
import { recordingEnvironment } from "../../test-environment.ts";

test("PrintHost is an invisible, inert 0×0 box", () => {
  const host = new PrintHost();
  expect(widgetKernel(host).state.layout).toMatchObject({
    position: "absolute",
    width: { value: 0, unit: "px" },
    height: { value: 0, unit: "px" },
    overflowX: "hidden",
    overflowY: "hidden",
  });
  expect(widgetKernel(host).state.semantics.inert).toBe(true);
});

test("printContent mounts the content under the host and prints the CONTENT", () => {
  const renderer = new RecordingRenderer();
  const root = new Box();
  const host = new PrintHost();
  root.child(host);
  widgetKernel(root).mount(renderer, "app");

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
  widgetKernel(host).mount(renderer, "app");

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
  expect(widgetKernel(page).state.layout.pageBreakBefore).toBe(true);
  expect(widgetKernel(page.pageBreakBefore(false)).state.layout.pageBreakBefore).toBe(false);
});

test("content with pictures prints once each has loaded or failed (renderers decode after mount)", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const loaded = new Image("data:image/png;base64,AA==");
  const broken = new Image("data:image/png;base64,AB==");
  const lazy = new Image("data:image/png;base64,AC==").lazy();
  const page = new Box().children([loaded, broken, lazy, new Image()]);
  host.printContent(page);
  const prints = () => renderer.commands.filter((command) => command.type === "print");
  expect(prints()).toEqual([]);
  renderer.emit({ type: "image-load", id: loaded.id });
  await Promise.resolve();
  expect(prints()).toEqual([]);
  renderer.emit({ type: "image-error", id: broken.id });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(prints()).toEqual([{ type: "print", id: page.id, options: {} }]);
});

test("a picture that never settles holds the print only so long", async () => {
  const { environment, renderer, scheduler } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const page = new Box().child(new Image("data:image/png;base64,AA=="));
  host.printContent(page);
  scheduler.advance(5000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(renderer.commands.filter((command) => command.type === "print")).toHaveLength(1);
});

test("a print replaced before its pictures settle is never printed", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const image = new Image("data:image/png;base64,AA==");
  host.printContent(new Box().child(image));
  const second = new Box();
  host.printContent(second);
  renderer.emit({ type: "image-load", id: image.id });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(renderer.commands.filter((command) => command.type === "print")).toEqual([
    { type: "print", id: second.id, options: {} },
  ]);
});

/** A canvas whose picture lands `ms` after it is asked for (a painter worker). */
class SlowCanvas extends Canvas {
  constructor(readonly ms: number) {
    super();
  }
  override whenPainted(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.ms));
  }
}

test("print waits for a canvas's first frame", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const page = new Box().child(new SlowCanvas(100));
  host.printContent(page);
  const prints = () => renderer.commands.filter((command) => command.type === "print");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(prints()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(prints()).toEqual([{ type: "print", id: page.id, options: {} }]);
});

test("a canvas that never paints prints after a turn", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const page = new Box().child(new Canvas());
  host.printContent(page);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(renderer.commands.filter((command) => command.type === "print")).toHaveLength(1);
});

test("printed content paints light, whatever the desktop's mode", () => {
  const { environment } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  const page = new Box();
  host.printContent(page);
  expect(page.state.paint.colorScheme).toBe("light");
});

test("the content is released once the print has ended, not before", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  let end = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  renderer.commandResults.push({ type: "print-task", value: ended });
  const page = new Box();
  host.printContent(page);
  await Promise.resolve();
  // Still printing (or held by yore.print.hold until yorePrint.release()).
  expect(page.lifecycle).toBe("mounted");
  end();
  await ended;
  await Promise.resolve();
  expect(page.lifecycle).toBe("disposed");
  expect(page.parent).toBeNull();
});

test("a renderer that cannot say when a print ends keeps the content until the next print", async () => {
  const { environment, renderer } = recordingEnvironment();
  const host = new PrintHost();
  environment.mount(host);
  renderer.commandResults.push({ type: "none" });
  const page = new Box();
  host.printContent(page);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(page.lifecycle).toBe("mounted");
  host.printContent(new Box());
  expect(page.lifecycle).toBe("disposed");
});
