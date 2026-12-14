import { required as requireFixture } from "../../../std/testing/required.ts";
// sdk/wren/runtime/testing/form-driver.test.ts — over two shipped samples:
// Tic-Tac-Toe (a form of Text cells; with no YoreLink session it plays both
// sides locally) and Reversi (a Canvas board; the computer answers through
// Timers.after(350)).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { addControl, setCode } from "../form-model.ts";
import { addForm, blankProject, parseProject, replaceForm } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { createFormDriver, frameData } from "./form-driver.ts";
import { createRasterizer } from "../../../platform/drawing/raster.ts";

const raster = createRasterizer();

// A Canvas whose mouse handlers write each sample's button and held buttons
// into a Text.
function pointerLog() {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Canvas", {
    rect: { x: 10, y: 10, width: 100, height: 80 },
    id: "c_cv",
    name: "pad",
  }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 10, y: 100, width: 200, height: 20 },
    id: "c_log",
    name: "log",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { log.text = "" }
  note(what, e) { log.text = log.text + "%(what) %(e.button) %(e.buttons); " }
  pad_MouseDown(e) { note("down", e) }
  pad_MouseMove(e) { note("move", e) }
  pad_MouseUp(e) { note("up", e) }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

const sample = (file: string) =>
  parseProject(
    readFileSync(new URL(`../../../../apps/wrench/samples/${file}`, import.meta.url), "utf8"),
  );

// Window1's button shows Window2 as a dialog and writes its answer into a Text;
// Window2 answers its Input's text from its OK button.
function askProject() {
  let p = addForm(blankProject(), "f_2").project;
  let one = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10 },
    id: "c_ask",
    name: "ask",
  }).doc;
  one = addControl(one, "Text", {
    rect: { x: 10, y: 50, width: 200, height: 20 },
    id: "c_answer",
    name: "answer",
  }).doc;
  one = setCode(
    one,
    `import "gui/toolkit" for Window
class Window1 is Window {
  ask_Click() { answer.text = "%(Windows.Window2.showDialog())" }
}
`,
  );
  p = replaceForm(p, "f_1", one);
  let two = addControl(p.forms[1].doc, "Input", {
    rect: { x: 10, y: 10 },
    id: "c_name",
    name: "nameInput",
  }).doc;
  two = addControl(two, "Button", { rect: { x: 10, y: 50 }, id: "c_ok", name: "okButton" }).doc;
  two = setCode(
    two,
    `import "gui/toolkit" for Window
class Window2 is Window {
  okButton_Click() { close(nameInput.value) }
}
`,
  );
  return wireByName(replaceForm(p, "f_2", two));
}

describe("FormDriver", () => {
  test("dialog steps run in order while the next dialog waits; then a dialog with none closes", async () => {
    const host = await startProgramHost(askProject(), { fakes: createFakes() });
    const form = createFormDriver(host, "Window1", raster);
    form.dialogStep("Window2", { kind: "type", name: "nameInput", text: "Ada" });
    form.dialogStep("Window2", { kind: "click", name: "okButton" });
    await form.click("ask");
    expect(host.get("answer", "text")).toBe("Ada");
    // The steps were used up: the next dialog has none, and closes with no answer.
    await form.click("ask");
    expect(host.get("answer", "text")).toBe("null");
    expect(host.vm.errors()).toEqual([]);
    await host.dispose();
  });

  test("clicks play a game; lookup() is the live widget; missing and hidden controls refuse", async () => {
    const host = await startProgramHost(sample("tic-tac-toe.wrench"), { fakes: createFakes() });
    const form = createFormDriver(host, "Match", raster);
    expect(host.get("status", "text")).toBe("X to play");
    for (const cell of ["cell0", "cell3", "cell1", "cell4", "cell2"]) await form.click(cell);
    expect(host.get("status", "text")).toBe("X wins");
    expect(form.lookup("cell0").kind).toBe("text");
    expect(form.lookup("cell0").getText()).toBe("X");
    expect(form.lookup("cell0")).toBe(form.lookup("cell0"));
    // One form, one driver: however it is reached.
    expect(createFormDriver(host, "Match", raster)).toBe(form);
    expect(await form.open("Match")).toBe(form);
    expect(form.isShown()).toBe(true);
    expect(() => form.lookup("nope")).toThrow('Match has no control "nope"');
    {
      expect(form.click("nope")).rejects.toThrow('Match has no control "nope"');
      await Promise.resolve();
    }
    host.type("cell8", "visible", false);
    {
      expect(form.click("cell8")).rejects.toThrow("cell8 is hidden");
      await Promise.resolve();
    }
    await host.dispose();
  });

  test("pointer reaches a Canvas; advance runs the program's timers on the fake clock", async () => {
    const host = await startProgramHost(sample("reversi.wrench"), { fakes: createFakes() });
    const form = createFormDriver(host, "Reversi", raster);
    expect(host.get("scoreText", "text")).toBe("Black 2    White 2");
    // Square (row 2, col 3): Black's opening move, flipping the white disc
    // at (3, 3). The handler divides by `board.width.min(board.height) / 8`
    // (40.5 in the headless layout, as samples.test.ts's Reversi test uses;
    // 40 at the placed 320px) — (140, 100) is that square either way.
    await form.pointer("board", "down", 140, 100);
    expect(host.get("scoreText", "text")).toBe("Black 4    White 1");
    expect(host.get("statusText", "text")).toBe("White thinking...");
    await form.advance(349);
    expect(host.get("statusText", "text")).toBe("White thinking...");
    await form.advance(1);
    expect(host.get("statusText", "text")).toBe("Black to move");
    const [black, white] = requireFixture(
      String(host.get("scoreText", "text")).match(/\d+/g),
      'form-driver.test.ts:87: expected String(host.get("scoreText", "text")).match(/\\d+/g)',
    ).map(Number);
    expect(
      requireFixture(black, "expected black count") + requireFixture(white, "expected white count"),
    ).toBe(6);
    await host.dispose();
  });
  test("pointer presses the button it is given; a move reports the buttons held", async () => {
    const host = await startProgramHost(pointerLog(), { fakes: createFakes() });
    const form = createFormDriver(host, "Window1", raster);
    const log = () => String(host.get("log", "text"));
    await form.pointer("pad", "down", 5, 5, "right");
    await form.pointer("pad", "move", 9, 9);
    await form.pointer("pad", "up", 9, 9, "right");
    await form.pointer("pad", "move", 12, 12);
    expect(log()).toBe("down right [right]; move null [right]; up right []; move null []; ");
    host.type("log", "text", "");
    await form.pointer("pad", "down", 5, 5);
    await form.pointer("pad", "down", 5, 5, "middle");
    await form.pointer("pad", "move", 6, 6);
    await form.pointer("pad", "up", 6, 6, "left");
    await form.pointer("pad", "up", 6, 6, "middle");
    expect(log()).toBe(
      "down left [left]; down middle [left, middle]; move null [left, middle]; " +
        "up left [middle]; up middle []; ",
    );
    // An up that names no button releases everything held, reporting the
    // last button pressed.
    host.type("log", "text", "");
    await form.pointer("pad", "down", 5, 5, "right");
    await form.pointer("pad", "up", 5, 5);
    await form.pointer("pad", "move", 7, 7);
    await form.pointer("pad", "down", 5, 5);
    await form.pointer("pad", "down", 5, 5, "middle");
    await form.pointer("pad", "up", 5, 5);
    expect(log()).toBe(
      "down right [right]; up right []; move null []; " +
        "down left [left]; down middle [left, middle]; up middle []; ",
    );
    await host.dispose();
  });

  test("paint answers a Canvas's frame; its pixels are drawn once; outside and non-canvas refuse", async () => {
    const host = await startProgramHost(sample("reversi.wrench"), { fakes: createFakes() });
    const form = createFormDriver(host, "Reversi", raster);
    const frame = await form.paint("board");
    expect(frame.commands.length).toBeGreaterThan(0);
    expect(frame.width).toBeGreaterThan(0);
    let drawn = 0;
    const counting = {
      ...raster,
      rasterize: (...args: Parameters<typeof raster.rasterize>) => {
        drawn++;
        return raster.rasterize(...args);
      },
    };
    const other = await startProgramHost(sample("reversi.wrench"), { fakes: createFakes() });
    const counted = await createFormDriver(other, "Reversi", counting).paint("board");
    expect(await counted.pixel(0, 0)).toHaveLength(4);
    await counted.pixel(1, 1);
    expect(drawn).toBe(1);
    {
      expect(frame.pixel(frame.width, 0)).rejects.toThrow(
        `pixel(${String(frame.width)}, 0) is outside the ${String(frame.width)}×${String(frame.height)} frame`,
      );
      await Promise.resolve();
    }
    {
      expect(form.paint("scoreText")).rejects.toThrow("scoreText is not a Canvas");
      await Promise.resolve();
    }
    {
      expect(form.paint("nope")).rejects.toThrow('Reversi has no control "nope"');
      await Promise.resolve();
    }
    await other.dispose();
    await host.dispose();
  }, 20000);

  test("pixel is bounded by the pixels a fractional frame is drawn into", async () => {
    // 10.6 × 4.4 is drawn into 11 × 4 pixels.
    const frame = frameData({ commands: [], width: 10.6, height: 4.4 }, raster);
    expect(await frame.pixel(10, 3)).toHaveLength(4);
    {
      expect(frame.pixel(11, 0)).rejects.toThrow("pixel(11, 0) is outside the 11×4 frame");
      await Promise.resolve();
    }
    {
      expect(frame.pixel(0, 4)).rejects.toThrow("pixel(0, 4) is outside the 11×4 frame");
      await Promise.resolve();
    }
    {
      expect(frame.pixel(-1, 0)).rejects.toThrow("is outside the 11×4 frame");
      await Promise.resolve();
    }
  });
});
