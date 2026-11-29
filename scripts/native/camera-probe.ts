// The native camera, end to end, outside the desktop (#1803): open it, wait
// for macOS's permission answer, read frames and an Apple Vision person mask.
//
//   YORE_SKIA_FFI_LIBRARY=<.../libyore-skia.dylib> bun scripts/native/camera-probe.ts [out-dir]
//
// Run it from Terminal.app: macOS asks for the camera on behalf of the app
// that started the process, and an app without the camera entitlement (a
// hardened-runtime editor or agent host) is never asked — the probe then
// fails with NotAllowedError at once, and tccd's log says why
// (`/usr/bin/log show --last 5m --predicate 'process == "tccd"'`).
import { createNativeCameraHost } from "../../sdk/platform/native/camera.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (!library) throw new Error("Set YORE_SKIA_FFI_LIBRARY to the built libyore-skia.dylib");
const out = process.argv[2];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A short deadline makes unattended TCC attribution probes terminate; the
// desktop keeps the ordinary two-minute window for a human to answer.
const probeTimeout = process.env.YORE_CAMERA_PERMISSION_TIMEOUT_MS;
const host = createNativeCameraHost(
  library,
  probeTimeout ? { permissionTimeoutMs: Number(probeTimeout) } : {},
);
console.log("opening the camera (macOS may ask for permission now)…");
const started = performance.now();
const seconds = () => ((performance.now() - started) / 1000).toFixed(0);
const ticker = setInterval(() => {
  console.log(`  waiting for the permission answer (${seconds()} s)`);
}, 5000);
const capture = await host.open({ idealWidth: 320, idealHeight: 240 }).finally(() => {
  clearInterval(ticker);
});
console.log(`approved after ${seconds()} s`);

let frame = null;
for (let i = 0; i < 100 && !frame; i++) {
  frame = await capture.frame();
  if (!frame) await sleep(30);
}
if (!frame) throw new Error("no frame arrived within 3 s");
console.log("frame", { width: frame.width, height: frame.height, bytes: frame.data.length });

if (capture.segmentation) {
  capture.segmentation.start();
  let mask = null;
  for (let i = 0; i < 200 && !mask; i++) {
    await capture.frame();
    mask = await capture.segmentation.mask();
    if (!mask) await sleep(30);
  }
  const person = mask ? mask.data.filter((alpha, i) => i % 4 === 3 && alpha > 128).length : 0;
  console.log("mask", mask && { width: mask.width, height: mask.height, personPixels: person });
}
if (out) {
  await Bun.write(
    `${out}/camera-frame-${String(frame.width)}x${String(frame.height)}.rgba`,
    frame.data,
  );
  console.log(`wrote ${out}/camera-frame-${String(frame.width)}x${String(frame.height)}.rgba`);
}
capture.close();
console.log("closed");
