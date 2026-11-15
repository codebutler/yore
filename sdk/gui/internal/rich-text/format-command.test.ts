import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { RichEditingController } from "./controller.ts";

test("retained formatting vocabulary uses ordered shared input and confirmed worker state", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("<p>abc</p>");
    await controller.apply({
      session: controller.session,
      baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 3 } },
    });
    const bold = controller.format("bold");
    const heading = controller.format("formatBlock", "<h2>");
    const centered = controller.format("justifyCenter");
    expect((await bold).fontFormat.bold).toBe(true);
    expect((await heading).paragraphFormat.tag).toBe("H2");
    const result = await centered;
    expect(result.paragraphFormat.alignment).toBe("center");
    expect(result.current.html).toBe('<h2 style="text-align:center"><b>abc</b></h2>');
    expect(result.undo).toHaveLength(3);
    expect((await controller.format("undo")).paragraphFormat.alignment).toBe("left");
    expect((await controller.format("redo")).current.html).toBe(result.current.html);
  } finally {
    await controller.dispose();
  }
});

test("invalid and host-dependent format requests cannot mutate the document", async () => {
  const controller = new RichEditingController(
    () => false,
    () => fixturePromise(() => () => {}),
  );
  try {
    const initial = await controller.open("abc");
    for (const [command, value] of [
      ["formatBlock", "<p onclick=x>"],
      ["fontSize", "2.5"],
      ["fontName", ""],
      ["foreColor", "red"],
      ["copy", undefined],
      ["cut", undefined],
    ] as const) {
      expect(
        await controller.format(command, value).catch((error: unknown) => error),
      ).toBeInstanceOf(Error);
      expect(controller.presented).toBe(initial);
    }
    expect(
      String(await controller.format("bold", undefined, true).catch((error: unknown) => error)),
    ).toContain("read only");
    expect(controller.presented).toBe(initial);
    await controller.dispose();
    expect(String(await controller.format("bold").catch((error: unknown) => error))).toContain(
      "disposed",
    );
  } finally {
    await controller.dispose();
  }
});
