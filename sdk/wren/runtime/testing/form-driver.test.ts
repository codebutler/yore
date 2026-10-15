// sdk/wren/runtime/testing/form-driver.test.ts — over two shipped samples:
// Tic-Tac-Toe (a form of Text cells; with no YoreLink session it plays both
// sides locally) and Reversi (a Canvas board; the computer answers through
// Timers.after(350)).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../project-model.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { createFormDriver, frameData } from "./form-driver.ts";
import { createRasterizer } from "../../../platform/drawing/raster.ts";

const raster = createRasterizer();

const sample = (file: string) =>
  parseProject(
    readFileSync(new URL(`../../../../apps/wrench/samples/${file}`, import.meta.url), "utf8"),
  );

describe("FormDriver", () => {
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
    await expect(form.click("nope")).rejects.toThrow('Match has no control "nope"');
    host.type("cell8", "visible", false);
    await expect(form.click("cell8")).rejects.toThrow("cell8 is hidden");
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
    const [black, white] = String(host.get("scoreText", "text")).match(/\d+/g)!.map(Number);
    expect(black! + white!).toBe(6);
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
    await expect(frame.pixel(frame.width, 0)).rejects.toThrow(
      `pixel(${frame.width}, 0) is outside the ${frame.width}×${frame.height} frame`,
    );
    await expect(form.paint("scoreText")).rejects.toThrow("scoreText is not a Canvas");
    await expect(form.paint("nope")).rejects.toThrow('Reversi has no control "nope"');
    await other.dispose();
    await host.dispose();
  }, 20000);

  test("pixel is bounded by the pixels a fractional frame is drawn into", async () => {
    // 10.6 × 4.4 is drawn into 11 × 4 pixels.
    const frame = frameData({ commands: [], width: 10.6, height: 4.4 }, raster);
    expect(await frame.pixel(10, 3)).toHaveLength(4);
    await expect(frame.pixel(11, 0)).rejects.toThrow("pixel(11, 0) is outside the 11×4 frame");
    await expect(frame.pixel(0, 4)).rejects.toThrow("pixel(0, 4) is outside the 11×4 frame");
    await expect(frame.pixel(-1, 0)).rejects.toThrow("is outside the 11×4 frame");
  });
});
