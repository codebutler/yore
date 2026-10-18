# Cam on native Skia (#1803)

The native desktop binds a Skia pixel encoder for Cam's SNAP action. It copies
straight RGBA into a raster image and encodes PNG or JPEG through the native
Skia library; the browser keeps its OffscreenCanvas worker. Both hosts save a
JPEG through Cam's unchanged Painter picture and VFS path.

The deterministic native journey runs without camera permission:

```sh
YORE_SKIA_FFI_LIBRARY=/path/to/libyore-skia.dylib YORE_SKIA_GPU_TESTS=1 \
  bun test scripts/native/cam-fake-gpu.test.ts
```

It opens the real Cam window on Skia, waits for visibly painted live frames,
switches filters, enables NO BG and observes person-mask reads, presses SNAP,
then reads and decodes the saved 640×480 JPEG. It also checks that closing Cam
releases the capture. In the browser, Cam's fake-device preview and SNAP still
save a JPEG through the OffscreenCanvas worker.

**Physical camera acceptance is still open.** The native probe is
`scripts/native/camera-probe.ts`. On the agent host, macOS TCC attributes even a
Terminal.app-launched probe to `sh.paseo.desktop`; that app lacks
`com.apple.security.device.camera`, so TCC refuses without a prompt. A real
camera frame, person mask, indicator/permission flow and close need a run from
an independently launched entitled app before #1803 can close.
