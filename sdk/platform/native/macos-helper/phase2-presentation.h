#pragma once

#include "native-input-integration.h"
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

struct SurfaceIdentity {
  uint64_t generation = 0;
  uint64_t geometryRevision = 0;
  bool operator==(const SurfaceIdentity &) const = default;
};

enum class FrameDiscardPhase {
  BeforeCopy,
  AfterCopy,
  Prepared,
  BeforeInstall,
};

enum class MainCommandKind {
  PrepareFrame,
  InstallPrepared,
  DiscardPrepared,
  ResizeWindow,
  CaptureView,
  CaptureCheckpoint,
  SetOccluded,
  ClearImages,
};

struct MainCommand {
  MainCommandKind kind = MainCommandKind::ClearImages;
  uint64_t token = 0;
  FrameCommit commit;
  SurfaceIdentity identity;
  std::shared_ptr<PatternPool> pool;
  double width = 0;
  double height = 0;
  std::string path;
  bool injectPreparationFailure = false;
  bool injectInstallationFailure = false;
  bool consumerReleaseRequiredOnDiscard = false;
};

/** Main-thread capture guard. The SDL owner calls this immediately before
 * copying its window surface; queued helper state cannot substitute for the
 * actually installed frame and currently published geometry. */
inline bool MatchesExactCheckpointCapture(
    const SurfaceIdentity *installedIdentity,
    const FrameCommit *installedCommit,
    uint64_t currentGeometryRevision,
    const MainCommand &command) {
  return command.kind == MainCommandKind::CaptureCheckpoint &&
         installedIdentity && installedCommit &&
         *installedIdentity == command.identity &&
         installedCommit->surfaceGeneration ==
             command.commit.surfaceGeneration &&
         installedCommit->frameSequence == command.commit.frameSequence &&
         currentGeometryRevision == command.identity.geometryRevision;
}

enum class SurfaceEventKind {
  Geometry,
  ResizeCommandAccepted,
  ResizeGeometryObserved,
  FramePrepared,
  FrameDiscarded,
  FramePreparationFailed,
  FrameInstalled,
  FrameInstallationFailed,
  ConsumerReleased,
  ViewCaptured,
  CheckpointCaptured,
  InputFixtureInjected,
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
  SurfaceIdentity identity;
  SurfaceGeometry geometry;
  FrameDiscardPhase discardPhase = FrameDiscardPhase::BeforeCopy;
  uint64_t displayTicks = 0;
  uint64_t resizeObservationPolls = 0;
  uint32_t resizeStableObservations = 0;
  bool resizeRequestSuperseded = false;
  uint64_t presentationNanoseconds = 0;
  uint32_t bitmapWidth = 0;
  uint32_t bitmapHeight = 0;
  uint32_t ignoredEmulatedMouseEvents = 0;
  uint32_t ignoredBackgroundActivations = 0;
  uint32_t legitimateButtonEvents = 0;
  std::array<uint8_t, 4> topLeftRgba{};
  std::array<uint8_t, 4> bottomLeftRgba{};
  bool multiButtonHeld = false;
  bool firstUpPreservedRemainingButton = false;
  bool finalUpReachedReleaseBoundary = false;
  bool fixtureCaptureConfirmed = false;
  bool fixtureCaptureRefused = false;
  bool fixtureFinalButtonsReleased = false;
  bool fixtureFinalCaptureReleased = false;
  bool previousImageRetained = false;
  bool sharedReadComplete = false;
  bool consumerReleaseRequired = false;
  bool ownedCopyDiscarded = false;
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
  bool QueueInput(input::integration::RawValue value);
  bool TakeInput(input::integration::RawValue *value);
  bool inputOverflowed() const;
  /** Native-only fixture request. Token zero retains the original mechanics
   * fixture; positive tokens identify a finite private acceptance stage. */
  bool RequestInputFixture(uint64_t token = 0);
  bool TakeInputFixtureRequest(uint64_t *token);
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
  input::integration::NativeInputIngress input_;
  bool stopping_ = false;
  bool overflowed_ = false;
  bool inputFixtureRequested_ = false;
  uint64_t inputFixtureToken_ = 0;
  PresentationStopReason stopReason_ = PresentationStopReason::None;
};

} // namespace yore::native::phase2::helper
