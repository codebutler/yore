import { staticSymbols as s } from "./symbols.ts";
import { frameCallback, geometryCallback, clearFrameCallback } from "./callbacks.ts";
declare function probeTreeFrame(window: number, output: Uint8Array): number;
declare function probeTextFrame(
  window: number,
  start: bigint,
  length: bigint,
  output: Uint8Array,
): number;
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message + ": " + s.ys_error());
}
function status(value: number): void {
  check(value >= 0, "native call failed");
}
function run(): void {
  check(s.ys_version() === 1, "ABI version");
  const surface = s.ys_surface_raster(64, 48);
  check(surface !== 0, "surface");
  const canvas = s.ys_surface_canvas(surface);
  status(s.ys_canvas_clear(canvas, 1, 0, 0, 1));
  const paint = s.ys_paint_create();
  status(s.ys_paint_color(paint, 0, 1, 0, 1));
  const storage = new Float32Array([999, 8, 8, 24, 24, 999]);
  const rect = storage.subarray(1, 5);
  status(s.ys_canvas_rect(canvas, rect, rect, paint));
  const pixels = new Uint8Array(64 * 48 * 4);
  status(s.ys_canvas_read(canvas, 0, 0, 64, 48, pixels, pixels, 3));
  check(pixels[0] === 255 && pixels[1] === 0, "red background");
  check(
    pixels[(10 * 64 + 10) * 4] === 0 && pixels[(10 * 64 + 10) * 4 + 1] === 255,
    "green offset-view rectangle",
  );
  const rgba = new Uint8Array(4);
  check(s.ys_color_named("red", rgba, rgba) === 1 && rgba[0] === 255, "string span wrapper");
  const path = s.ys_path_svg("M0 0 L10 10");
  check(path !== 0, "SVG string wrapper");
  status(s.ys_release(path));
  status(s.ys_release(paint));
  status(s.ys_release(canvas));
  status(s.ys_release(surface));
  console.log("static Skia pixels, offset spans and strings: pass");

  const encoder = new TextEncoder();
  const hostA = s.ys_host_create(160, 100, 0, 0);
  check(hostA !== 0, "native window");
  const infoA = new Float64Array(4);
  const titleA = new Uint8Array(64);
  status(s.ys_host_window_info(hostA, infoA, infoA, titleA, titleA));
  const idA = infoA[0];
  if (idA === undefined) throw new Error("Native window info has no id");
  const out = new Float64Array(4),
    outBytes = new Uint8Array(out.buffer);
  const tree = encoder.encode(
    '[{"root":1,"nodes":[{"id":2,"role":"button","name":"Probe","children":[]}]}]',
  );
  status(s.ys_host_accessibility_tree(hostA, tree, tree));
  let aCalls = 0,
    bCalls = 0;
  const a = frameCallback((root, widget, write) => {
    aCalls++;
    if (root !== 1 || widget !== 2) return 0;
    write(1, 2, 31, 41);
    return 1;
  });
  const b = frameCallback((root, widget, write) => {
    bCalls++;
    if (root !== 1 || widget !== 2) return 0;
    write(3, 4, 32, 42);
    return 1;
  });
  status(a.register(hostA));
  check(probeTreeFrame(idA, outBytes) === 1 && out[2] === 31, "first frame context");
  status(b.register(hostA));
  a.close();
  a.close();
  const oldCalls = aCalls;
  check(
    probeTreeFrame(idA, outBytes) === 1 && out[2] === 32 && bCalls > 0,
    "replacement survives releasing old registration",
  );
  check(aCalls === oldCalls, "old frame closure retired");
  status(clearFrameCallback(hostA));
  b.close();
  console.log("retained frame callback replacement and retirement: pass");

  const snapshot = encoder.encode(
    JSON.stringify({
      lines: [[0, 5]],
      selections: [[0, 1]],
      multiline: false,
      token: 7,
      revision: 1,
      label: "Probe",
      text: "hello",
      anchor: 0,
      focus: 1,
      left: 0,
      top: 0,
      width: 100,
      height: 20,
      readOnly: false,
      protected: false,
      composing: false,
    }),
  );
  const empty = new Uint8Array();
  status(s.ys_host_accessibility_tree(hostA, empty, empty));
  status(s.ys_host_text_accessibility(hostA, snapshot, snapshot));
  const ga = geometryCallback((kind, token, revision, _start, _end, write) => {
    if (kind !== 0 || token !== 7 || revision !== 1) return 0;
    write(1, 2, 51, 11);
    return 1;
  });
  const gb = geometryCallback((kind, token, revision, _start, _end, write) => {
    if (kind !== 0 || token !== 7 || revision !== 1) return 0;
    write(3, 4, 52, 12);
    return 1;
  });
  status(ga.register(hostA));
  check(probeTextFrame(idA, 0n, 1n, outBytes) === 1 && out[2] === 51, "first text context");
  status(gb.register(hostA));
  ga.close();
  check(
    probeTextFrame(idA, 0n, 1n, outBytes) === 1 && out[2] === 52,
    "replacement text context survives old release",
  );
  status(s.ys_host_close(hostA));
  gb.close();
  const refused = frameCallback(() => 0);
  check(refused.register(0) < 0, "invalid host refuses callback");
  refused.close();
  check(s.ys_live() === 0, "all native handles released");
  console.log("retained text callback replacement and closed-host cleanup: pass");
}
try {
  run();
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
