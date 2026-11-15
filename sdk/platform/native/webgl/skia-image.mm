#import "frames.h"
#include "../skia/abi.h"
#include "include/gpu/GpuTypes.h"
#include "include/gpu/ganesh/GrBackendSemaphore.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/SkImageGanesh.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSemaphore.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
using namespace yore::skia;

/** Borrow a worker surface's newest frame for this host's Skia context.
 * Returns 0 with no error when nothing new was published. The Skia queue waits
 * on the frame's shared event on the GPU; the frame (texture and event) lives
 * until Skia releases the borrowed texture, which is after its GPU reads. */
extern "C" __attribute__((visibility("default"))) uint32_t ys_worker_surface_import(
    uint32_t hostToken, uint32_t surfaceToken) {
  return mainBoundary<uint32_t>(0, [&]() -> uint32_t {
    auto host = get<Host>(hostToken);
    auto frame = yore::webgl::takeSurfaceFrame(surfaceToken);
    if (!frame) return 0;
    require(frame->texture.device.registryID == host->gpuDeviceId(),
            "Worker texture belongs to a different Metal device");
    // Ganesh's MakeWrapped takes the handle with __bridge_transfer, consuming
    // one reference: hand it a retained one (the Frame keeps its own).
    GrMTLHandle handle = (__bridge_retained GrMTLHandle)frame->event;
    auto semaphore = GrBackendSemaphores::MakeMtl(handle, frame->value);
    if (!host->gpu()->wait(1, &semaphore, /*deleteSemaphoresAfterWait=*/false)) {
      // Not waited: Skia did not take the reference.
      CFRelease(handle);
      throw std::runtime_error("Skia cannot wait on the worker frame");
    }
    GrMtlTextureInfo info;
    info.fTexture.retain((__bridge void *)frame->texture);
    auto backend = GrBackendTextures::MakeMtl(frame->texture.width, frame->texture.height,
                                             skgpu::Mipmapped::kNo, info);
    auto owner = new std::shared_ptr<yore::webgl::Frame>(frame);
    auto image = SkImages::BorrowTextureFrom(
        host->gpu(), backend, kBottomLeft_GrSurfaceOrigin, kRGBA_8888_SkColorType,
        frame->opaque ? kOpaque_SkAlphaType : kPremul_SkAlphaType, SkColorSpace::MakeSRGB(),
        [](void *value) { delete static_cast<std::shared_ptr<yore::webgl::Frame> *>(value); },
        owner);
    // Skia invokes the release callback even when the import fails.
    require(bool(image), "Skia cannot borrow the worker texture");
    auto result = std::make_shared<Image>();
    result->host = std::move(host);
    result->image = std::move(image);
    return put(result);
  });
}
