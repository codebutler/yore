// Manual check of a borderless native window's hit test: a 20-point drag band
// along the top (drag the window by it) and an 18-point resize corner at the
// bottom right. Reports each move and resize; Ctrl-C or close quits.
//
//   YORE_SKIA_FFI_LIBRARY=<libyore-skia.dylib> bun scripts/native/probe-borderless-window.ts
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { required } from "../../sdk/std/testing/required.ts";

const owner = createNativeSkia(
  required(process.env.YORE_SKIA_FFI_LIBRARY, "set YORE_SKIA_FFI_LIBRARY"),
);
const app = owner.createApp();
const window = app.createWindow({ width: 360, height: 240, borderless: true, resizable: true });
window.setTitle("Borderless probe");
const band = 20,
  corner = 18;
let drawn = "";
for (;;) {
  const status = window.poll();
  const { width, height } = status.geometry.geometry;
  window.setHitRegions([
    { x: 0, y: 0, width, height: band, kind: "drag" },
    { x: width - corner, y: height - corner, width: corner, height: corner, kind: "bottom-right" },
  ]);
  const events = app.events();
  if (events.some((event) => event.values[0] === 1)) break;
  for (const event of events) {
    const kind = event.values[0];
    if (kind === 28) console.log("moved", event.values[2], event.values[3]);
    else if (kind === 12) console.log("resized", window.screenRect());
  }
  const key = String(status.revision);
  if (key !== drawn) {
    const frame = window.acquireFrame(status.geometry);
    const canvas = frame.surface.getCanvas();
    const scale = status.geometry.geometry.scale;
    canvas.clear(owner.kit.Color(235, 235, 235));
    const paint = new owner.kit.Paint();
    paint.setColor(owner.kit.Color(60, 90, 160));
    canvas.drawRect(owner.kit.XYWHRect(0, 0, width * scale, band * scale), paint);
    paint.setColor(owner.kit.Color(160, 60, 60));
    canvas.drawRect(
      owner.kit.XYWHRect(
        (width - corner) * scale,
        (height - corner) * scale,
        corner * scale,
        corner * scale,
      ),
      paint,
    );
    paint.delete();
    frame.present();
    frame.release();
    drawn = key;
  }
  await Bun.sleep(16);
}
app.dispose();
owner.dispose();
