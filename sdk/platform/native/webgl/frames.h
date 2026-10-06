#pragma once
#import <Metal/Metal.h>
#include <memory>
#include <cstdint>
namespace yore::webgl {
struct Frame {
  id<MTLTexture> texture;
  explicit Frame(id<MTLTexture> value);
  ~Frame();
};
std::shared_ptr<Frame> takeFrame(uint32_t token);
}
