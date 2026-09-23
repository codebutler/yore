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

/** Finite probe controls layered over the generic BGRA surface session. The
 * production caller supplies its own values; the deterministic pattern
 * wrapper is only one adapter and is not selected by an application name. */
struct BgraSessionFixture {
  bool verifyDeterministicPattern = false;
  uint64_t framesPerGeneration = 0;
  bool resizeAfterFirstGeneration = false;
  uint32_t resizedLogicalWidth = 0;
  uint32_t resizedLogicalHeight = 0;
  bool captureAfterSecondGeneration = false;
  bool shutdownAfterCapture = false;
  uint64_t liveIdleObservationMilliseconds = 0;
  bool invalidateAfterLiveIdle = false;
};

struct BgraSurfaceSessionOptions {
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
  BgraSessionFixture fixture;
};

struct BgraSurfaceSessionResult {
  std::string classification = "internal-error";
  std::string detail;
  std::string viewPngPath;
  int childPid = -1;
  int childStatus = -1;
  uint64_t verifiedFrames = 0;
  uint64_t checksumMismatches = 0;
  uint64_t frameReleases = 0;
  uint64_t surfaceOffers = 0;
  uint64_t surfaceRejections = 0;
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
  uint64_t liveIdleWindowMilliseconds = 0;
  uint64_t liveIdleCommitGrowth = 0;
  uint64_t liveIdlePresentationGrowth = 0;
  uint64_t fixtureInvalidationsSent = 0;
  uint64_t postIdlePresentations = 0;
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
  bool oldImageRetainedAfterOfferRejection = false;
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

BgraSurfaceSessionResult
RunBgraSurfaceSession(const BgraSurfaceSessionOptions &options,
                      const std::string &bunPath,
                      const std::string &scriptPath,
                      const std::string &addonPath);

} // namespace yore::native::phase2::helper
