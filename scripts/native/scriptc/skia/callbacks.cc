#include "../../../../sdk/platform/native/skia/abi.h"

extern "C" int ysc_frame_clear(uint32_t host) noexcept {
  return ys_host_accessibility_frames_context(host, nullptr, nullptr);
}
extern "C" int ysc_geometry_clear(uint32_t host) noexcept {
  return ys_host_text_geometry_context(host, nullptr, nullptr);
}
// These bindings only unpin the scriptc registration. The object owner has
// already replaced/cleared the native slot or closed its window. A release
// must not clear the slot: it may now contain the replacement closure.
extern "C" void ysc_frame_release(YoreAccessibleFrameContext, void *) noexcept {}
extern "C" void ysc_geometry_release(YoreTextGeometryContext, void *) noexcept {}
extern "C" void ysc_write_float4(double *output, double a, double b, double c, double d) noexcept {
  output[0] = a;
  output[1] = b;
  output[2] = c;
  output[3] = d;
}
