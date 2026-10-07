#pragma once
#import <Metal/Metal.h>
#include <cstdint>
#include <memory>
namespace yore::webgl {
/** One finished drawing-buffer picture. The texture is written by ANGLE's
 * command queue; `event` reaches `value` once that work has executed, so a
 * consumer on another queue waits on the GPU, never the CPU. */
struct Frame {
  id<MTLTexture> texture;
  id<MTLSharedEvent> event;
  uint64_t value;
  bool opaque;
  Frame(id<MTLTexture> texture, id<MTLSharedEvent> event, uint64_t value, bool opaque);
  ~Frame();
};
/** The surface's latest published frame, or null when nothing new arrived
 * since the last take. Throws for an unknown or closed surface. */
std::shared_ptr<Frame> takeSurfaceFrame(uint32_t surface);
}  // namespace yore::webgl
