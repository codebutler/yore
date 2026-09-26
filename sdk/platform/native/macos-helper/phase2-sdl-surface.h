#pragma once

#include "phase2-presentation.h"

#include <SDL3/SDL.h>

#include <memory>
#include <string>

namespace yore::native::phase2::helper {

enum class StaleFrameFixturePhase {
  None,
  BeforeCopy,
  AfterCopy,
  BeforeInstall,
};

enum class DifferingGeometryFixture {
  None,
  BeforeInstallThenBeforeCopy,
};

struct PatternSdlSurfaceOptions {
  std::string title = "Yore SDL Shared Surface Probe";
  int initialLogicalWidth = 320;
  int initialLogicalHeight = 200;
  bool forceLockRequiredCopy = false;
  bool injectCloseWhilePreparePending = false;
  bool injectQuitWhileInstallPending = false;
  bool injectSurfaceQueryFailure = false;
  bool supersedeFirstResizeRequest = false;
  bool desktopCatalogInputFixture = false;
  StaleFrameFixturePhase staleFrameFixture = StaleFrameFixturePhase::None;
  DifferingGeometryFixture differingGeometryFixture =
      DifferingGeometryFixture::None;
};

/** Candidate SDL3 presentation adapter for the existing private helper seam.
 * Every method is main-thread-only. Shared mappings are copied into an
 * adapter-owned surface before FramePrepared is emitted. */
class PatternSdlSurface {
public:
  struct Impl;

  ~PatternSdlSurface();
  PatternSdlSurface(const PatternSdlSurface &) = delete;
  PatternSdlSurface &operator=(const PatternSdlSurface &) = delete;

  static std::unique_ptr<PatternSdlSurface>
  Create(std::shared_ptr<PatternPresentationBridge> bridge,
         PatternSdlSurfaceOptions options,
         std::string *error);
  void HandleEvent(const SDL_Event &event);
  void Iterate();
  void Teardown();
  uint64_t ownedBytes() const;
  uint64_t peakOwnedBytes() const;
  uint64_t ownedLimitBytes() const;
  uint64_t geometryConsistencyCorrections() const;
  bool exercisedLockRequiredCopy() const;
  bool injectedStopEvent() const;
  uint64_t differingGeometryFixtureChanges() const;

private:
  PatternSdlSurface();
  std::unique_ptr<Impl> impl_;
};

} // namespace yore::native::phase2::helper
