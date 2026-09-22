#pragma once

#include <array>
#include <cstdint>
#include <memory>
#include <string>

namespace yore::native::phase2::helper {

class PatternPresentationBridge;

enum class PresentationOwnership {
  RetainedSharedMapping,
  CopiedBeforePrepared,
};

struct PatternOptions {
  std::string childEvidence;
  uint64_t deadlineMilliseconds = 8000;
  uint64_t childTerminalHoldMilliseconds = 0;
  std::shared_ptr<PatternPresentationBridge> presentation;
  PresentationOwnership presentationOwnership =
      PresentationOwnership::RetainedSharedMapping;
  std::string viewPngPath;
  bool injectResizePreparationFailure = false;
  bool injectInstallationFailure = false;
  bool occludedNoDraw = false;
};

struct PatternResult {
  std::string classification = "internal-error";
  std::string detail;
  std::string viewPngPath;
  int childPid = -1;
  int childStatus = -1;
  uint64_t verifiedFrames = 0;
  uint64_t checksumMismatches = 0;
  uint64_t frameReleases = 0;
  uint64_t surfaceOffers = 0;
  uint64_t surfaceRetirements = 0;
  uint64_t heartbeats = 0;
  uint64_t lastHeartbeat = 0;
  uint64_t peakMappedBytes = 0;
  uint64_t framesPresented = 0;
  uint64_t providerReleases = 0;
  uint64_t displayTicks = 0;
  uint64_t geometryChanges = 0;
  uint64_t preparationFailures = 0;
  uint64_t installationFailures = 0;
  uint64_t sharedReadCompletions = 0;
  uint64_t maximumPresentationNanoseconds = 0;
  uint64_t adapterOwnedBytes = 0;
  uint64_t peakAdapterOwnedBytes = 0;
  uint64_t adapterOwnedLimitBytes = 0;
  uint64_t bitmapWidth = 0;
  uint64_t bitmapHeight = 0;
  std::array<uint8_t, 4> topLeftRgba{};
  std::array<uint8_t, 4> bottomLeftRgba{};
  double initialScale = 0;
  double resizedScale = 0;
  double initialLogicalWidth = 0;
  double resizedLogicalWidth = 0;
  bool oldImageRetainedAfterResizeFailure = false;
  bool capturedView = false;
  bool imagesCleared = false;
  bool occludedNoDraw = false;
  uint64_t elapsedMilliseconds = 0;
  bool helloAck = false;
  bool shutdownRequested = false;
  bool shutdownAck = false;
  bool cleanEof = false;
  bool lockRequiredCopyExercised = false;
  bool stopEventInjected = false;
  bool stopRequested = false;
  std::string stopReason;
};

PatternResult RunPatternSupervisor(const PatternOptions &options,
                                   const std::string &bunPath,
                                   const std::string &scriptPath,
                                   const std::string &addonPath);
void PrintPatternResult(const PatternResult &result);

} // namespace yore::native::phase2::helper
