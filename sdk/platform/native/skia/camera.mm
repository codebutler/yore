// The native desktop's camera (#1803), for the host camera service
// (sdk/platform/camera.ts): SDL3's camera for frames, each converted to
// straight RGBA and handed out as a copy, and Apple Vision's person
// segmentation for the mask, run on a serial background queue so the
// desktop's thread never waits for it. Nothing native crosses: frames and
// masks are bytes.
#include "abi.h"
#include <SDL3/SDL.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <Vision/Vision.h>
#include <atomic>
#include <cstring>
#include <mutex>

using namespace yore::skia;

namespace {
int cameraUsers = 0;
/** The answer to this process's one access request: -1 none yet, 0 no, 1 yes.
 *  "No" while the authorization is still undetermined means macOS would not
 *  ask at all (the app that started the desktop may not use the camera). */
std::atomic<int> accessAnswer{-1};

/** The newest mask, shared with the segmentation queue. */
struct MaskState {
  std::mutex lock;
  std::vector<uint8_t> rgba;
  int width = 0, height = 0;
  std::atomic<bool> busy{false};
  std::atomic<bool> on{false};
};

struct Camera : Object {
  SDL_Camera *camera = nullptr;
  std::shared_ptr<MaskState> mask = std::make_shared<MaskState>();
  dispatch_queue_t queue = nil;
  ~Camera() override {
    mask->on = false;
    if (camera)
      SDL_CloseCamera(camera);
    if (--cameraUsers == 0)
      SDL_QuitSubSystem(SDL_INIT_CAMERA);
  }
};

/** Vision's person mask for one RGBA frame, stored as RGBA with the
 *  person's confidence in alpha. Runs on the camera's queue. */
void segment(std::shared_ptr<MaskState> mask, const std::vector<uint8_t> &rgba, int w,
             int h) {
  @autoreleasepool {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGDataProviderRef provider =
        CGDataProviderCreateWithData(nullptr, rgba.data(), rgba.size(), nullptr);
    CGImageRef image = CGImageCreate(w, h, 8, 32, size_t(w) * 4, space,
                                     CGBitmapInfo(kCGBitmapByteOrderDefault) |
                                         CGBitmapInfo(kCGImageAlphaLast),
                                     provider, nullptr, false, kCGRenderingIntentDefault);
    CGDataProviderRelease(provider);
    CGColorSpaceRelease(space);
    if (!image)
      return;
    VNGeneratePersonSegmentationRequest *request =
        [[VNGeneratePersonSegmentationRequest alloc] init];
    request.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelBalanced;
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8;
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image
                                                                            options:@{}];
    NSError *failure = nil;
    if ([handler performRequests:@[ request ] error:&failure] && mask->on) {
      VNPixelBufferObservation *observation = request.results.firstObject;
      CVPixelBufferRef buffer = observation.pixelBuffer;
      if (buffer && CVPixelBufferLockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly) ==
                        kCVReturnSuccess) {
        const int mw = int(CVPixelBufferGetWidth(buffer));
        const int mh = int(CVPixelBufferGetHeight(buffer));
        const size_t stride = CVPixelBufferGetBytesPerRow(buffer);
        const auto *base = static_cast<const uint8_t *>(CVPixelBufferGetBaseAddress(buffer));
        std::vector<uint8_t> out(size_t(mw) * mh * 4, 255);
        for (int y = 0; y < mh; ++y)
          for (int x = 0; x < mw; ++x)
            out[(size_t(y) * mw + x) * 4 + 3] = base[size_t(y) * stride + x];
        CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
        std::lock_guard<std::mutex> hold(mask->lock);
        mask->rgba = std::move(out);
        mask->width = mw;
        mask->height = mh;
      }
    }
    CGImageRelease(image);
  }
}

uint32_t bytesOf(const uint8_t *data, size_t size) {
  auto result = std::make_shared<Bytes>();
  result->data = SkData::MakeWithCopy(data, size);
  require(bool(result->data), "camera copy failed");
  return put(result);
}
} // namespace

YORE_EXPORT uint32_t ys_camera_open(int idealWidth, int idealHeight) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    // SDL only reads the authorization; ask the user outright, once, so the
    // system's dialog shows whatever process opened the camera.
    if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo] ==
        AVAuthorizationStatusNotDetermined)
      [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo
                               completionHandler:^(BOOL granted) {
                                 accessAnswer = granted ? 1 : 0;
                               }];
    require(SDL_InitSubSystem(SDL_INIT_CAMERA), SDL_GetError());
    auto camera = std::make_shared<Camera>();
    ++cameraUsers; // balanced by ~Camera, even if opening fails below
    int count = 0;
    std::unique_ptr<SDL_CameraID, decltype(&SDL_free)> ids(SDL_GetCameras(&count), SDL_free);
    require(ids && count > 0, "NotFoundError: this computer has no camera");
    const SDL_CameraID id = ids.get()[0];
    // The supported size nearest the ideal one.
    SDL_CameraSpec chosen{};
    bool have = false;
    int formats = 0;
    std::unique_ptr<SDL_CameraSpec *, decltype(&SDL_free)> specs(
        SDL_GetCameraSupportedFormats(id, &formats), SDL_free);
    const double ideal = double(idealWidth) * idealHeight;
    for (int i = 0; specs && i < formats; ++i) {
      const SDL_CameraSpec *spec = specs.get()[i];
      if (!have || std::abs(double(spec->width) * spec->height - ideal) <
                       std::abs(double(chosen.width) * chosen.height - ideal)) {
        chosen = *spec;
        have = true;
      }
    }
    camera->camera = SDL_OpenCamera(id, have ? &chosen : nullptr);
    require(camera->camera, SDL_GetError());
    camera->queue = dispatch_queue_create("computer.yore.camera.segmentation",
                                          DISPATCH_QUEUE_SERIAL);
    return put(camera);
  });
}

// 1: approved, 0: waiting for the user, -1: denied, -3: macOS will not ask.
// Read from the system,
// which knows the user's answer before SDL's capture thread looks again.
YORE_EXPORT int ys_camera_state(uint32_t h) noexcept {
  return mainBoundary<int>(-2, [&] {
    get<Camera>(h);
    switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo]) {
    case AVAuthorizationStatusAuthorized:
      return 1;
    case AVAuthorizationStatusNotDetermined:
      // Still undetermined after the request was answered: macOS will not
      // ask (TCC's log names the reason, e.g. a missing camera entitlement
      // on the responsible app). That is a refusal, not a wait.
      return accessAnswer == 0 ? -3 : 0;
    default:
      return -1;
    }
  });
}

// The newest frame as RGBA bytes (info: width, height), or 0 when none has
// come since the last call.
YORE_EXPORT uint32_t ys_camera_frame(uint32_t h, double *info, size_t bytes) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    require(info && bytes >= 2 * sizeof(double), "invalid camera frame record");
    auto camera = get<Camera>(h);
    Uint64 timestamp = 0;
    SDL_Surface *frame = SDL_AcquireCameraFrame(camera->camera, &timestamp);
    if (!frame)
      return uint32_t(0);
    SDL_Surface *rgba = SDL_ConvertSurface(frame, SDL_PIXELFORMAT_RGBA32);
    SDL_ReleaseCameraFrame(camera->camera, frame);
    require(rgba, SDL_GetError());
    const int w = rgba->w, ht = rgba->h;
    std::vector<uint8_t> pixels(size_t(w) * ht * 4);
    for (int y = 0; y < ht; ++y)
      std::memcpy(pixels.data() + size_t(y) * w * 4,
                  static_cast<const uint8_t *>(rgba->pixels) + size_t(y) * rgba->pitch,
                  size_t(w) * 4);
    SDL_DestroySurface(rgba);
    info[0] = w;
    info[1] = ht;
    const uint32_t result = bytesOf(pixels.data(), pixels.size());
    auto mask = camera->mask;
    if (mask->on && !mask->busy.exchange(true)) {
      std::vector<uint8_t> copy = pixels;
      dispatch_async(camera->queue, ^{
        segment(mask, copy, w, ht);
        mask->busy = false;
      });
    }
    return result;
  });
}

YORE_EXPORT int ys_camera_segment(uint32_t h, int on) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto mask = get<Camera>(h)->mask;
    mask->on = on != 0;
    if (!on) {
      std::lock_guard<std::mutex> hold(mask->lock);
      mask->rgba.clear();
      mask->width = mask->height = 0;
    }
    return 1;
  });
}

// The newest mask as RGBA bytes (info: width, height), or 0 before the first.
YORE_EXPORT uint32_t ys_camera_mask(uint32_t h, double *info, size_t bytes) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    require(info && bytes >= 2 * sizeof(double), "invalid camera mask record");
    auto mask = get<Camera>(h)->mask;
    std::lock_guard<std::mutex> hold(mask->lock);
    if (mask->rgba.empty())
      return uint32_t(0);
    info[0] = mask->width;
    info[1] = mask->height;
    return bytesOf(mask->rgba.data(), mask->rgba.size());
  });
}
