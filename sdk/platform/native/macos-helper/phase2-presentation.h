#pragma once

#include "phase2-codec.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>

namespace yore::native::phase2 {
class PatternPool;
}

namespace yore::native::phase2::helper {

struct SurfaceGeometry {
  uint64_t revision = 0;
  double logicalWidth = 0;
  double logicalHeight = 0;
  double scale = 0;
  uint32_t pixelWidth = 0;
  uint32_t pixelHeight = 0;
};

enum class MainCommandKind {
  PrepareFrame,
  InstallPrepared,
  DiscardPrepared,
  ResizeWindow,
  CaptureView,
  SetOccluded,
  ClearImages,
};

struct MainCommand {
  MainCommandKind kind = MainCommandKind::ClearImages;
  uint64_t token = 0;
  FrameCommit commit;
  std::shared_ptr<PatternPool> pool;
  double width = 0;
  double height = 0;
  std::string path;
  bool injectPreparationFailure = false;
  bool injectInstallationFailure = false;
};

enum class SurfaceEventKind {
  Geometry,
  FramePrepared,
  FramePreparationFailed,
  FrameInstalled,
  FrameInstallationFailed,
  ConsumerReleased,
  ViewCaptured,
  ImagesCleared,
  Fatal,
};

enum class PresentationStopReason {
  None,
  WindowClose,
  Quit,
  AppQuit,
};

struct SurfaceEvent {
  SurfaceEventKind kind = SurfaceEventKind::Fatal;
  uint64_t token = 0;
  FrameCommit commit;
  SurfaceGeometry geometry;
  uint64_t displayTicks = 0;
  uint64_t presentationNanoseconds = 0;
  uint32_t bitmapWidth = 0;
  uint32_t bitmapHeight = 0;
  std::array<uint8_t, 4> topLeftRgba{};
  std::array<uint8_t, 4> bottomLeftRgba{};
  bool previousImageRetained = false;
  bool sharedReadComplete = false;
  std::string detail;
};

/** Fixed-capacity native-only cross-thread seam. The supervisor owns protocol
 * and surface state; the selected private window adapter owns presentation. */
class PatternPresentationBridge {
public:
  static constexpr size_t kCapacity = 64;

  bool QueueMain(MainCommand value);
  bool TakeMain(MainCommand *value);
  bool PeekMainKind(MainCommandKind *kind) const;
  bool QueueSupervisor(SurfaceEvent value);
  bool TakeSupervisor(SurfaceEvent *value);
  void RequestStop(PresentationStopReason reason);
  bool StopRequested(PresentationStopReason *reason) const;
  void MarkStopping();
  bool stopping() const;
  bool overflowed() const;

private:
  template <typename Value> struct Ring {
    std::array<Value, kCapacity> values;
    size_t read = 0;
    size_t write = 0;
    size_t count = 0;
  };

  mutable std::mutex mutex_;
  Ring<MainCommand> main_;
  Ring<SurfaceEvent> supervisor_;
  bool stopping_ = false;
  bool overflowed_ = false;
  PresentationStopReason stopReason_ = PresentationStopReason::None;
};

} // namespace yore::native::phase2::helper
