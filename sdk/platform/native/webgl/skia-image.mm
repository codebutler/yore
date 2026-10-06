#import "frames.h"
#include "../skia/abi.h"
#include "include/gpu/ganesh/SkImageGanesh.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
using namespace yore::skia;
extern "C" __attribute__((visibility("default")))
uint32_t ys_worker_frame_import(uint32_t hostToken, uint32_t frameToken) {
  return boundary<uint32_t>(0, [&] {
    auto host = get<Host>(hostToken);
    auto frame = yore::webgl::takeFrame(frameToken);
    require(frame->texture.device.registryID == host->gpuDeviceId(),
            "Worker texture belongs to a different Metal device");
    GrMtlTextureInfo info;
    info.fTexture.retain((__bridge void *)frame->texture);
    auto backend = GrBackendTextures::MakeMtl(frame->texture.width,
        frame->texture.height, skgpu::Mipmapped::kNo, info);
    auto owner = new std::shared_ptr<yore::webgl::Frame>(frame);
    auto image = SkImages::BorrowTextureFrom(host->gpu(), backend,
        kBottomLeft_GrSurfaceOrigin, kRGBA_8888_SkColorType, kOpaque_SkAlphaType,
        SkColorSpace::MakeSRGB(), [](void *value) {
          delete static_cast<std::shared_ptr<yore::webgl::Frame> *>(value);
        }, owner);
    // Skia invokes the release callback even when the import fails.
    require(bool(image), "Skia cannot borrow the worker texture");
    auto result = std::make_shared<Image>();
    result->host = std::move(host); result->image = std::move(image);
    return put(result);
  });
}
