#pragma once

#include <cstdint>
#include <optional>
#include <string>

namespace yore::native::phase2::helper::acceptance {

enum class CatalogInputStage : uint64_t {
  ClickThenFocusLoss = 1,
  RecoveredClickWheelAndHold = 2,
  ReleaseAfterGeometryLoss = 3,
  FreshClickAfterGeometryRecovery = 4,
};

enum class CatalogInputActionKind {
  InjectStage,
  RequestResize,
  Complete,
};

struct CatalogInputAction {
  CatalogInputActionKind kind = CatalogInputActionKind::InjectStage;
  CatalogInputStage stage = CatalogInputStage::ClickThenFocusLoss;
  bool operator==(const CatalogInputAction &) const = default;
};

struct CatalogInputFacts {
  bool initialGenerationPresented = false;
  bool replacementGenerationPresented = false;
  bool hostInputLive = false;
  bool hostFocused = false;
  bool resizeGeometryObserved = false;
  bool firstClickCheckpointCaptured = false;
  bool recoveredClickCheckpointCaptured = false;
  bool freshClickCheckpointCaptured = false;
};

/** Private acceptance-only sequencer. It owns no protocol state: it observes
 * admitted supervisor facts and transactionally requests finite SDL fixture
 * stages. Failed bridge admission leaves the same action available to retry. */
class DesktopCatalogInputFixture {
public:
  std::optional<CatalogInputAction> Peek(const CatalogInputFacts &facts) const;
  bool Confirm(const CatalogInputAction &action, std::string *error);
  bool ObserveStageComplete(CatalogInputStage stage, uint64_t framesPresented,
                            std::string *error);
  bool complete() const;
  uint64_t completedStages() const;

private:
  enum class State {
    WaitInitialLive,
    Stage1Queued,
    WaitStage1PresentationAndRecovery,
    Stage2Queued,
    WaitStage2Presentation,
    ResizeQueued,
    WaitResizeObservation,
    Stage3Queued,
    WaitReplacementRecovery,
    Stage4Queued,
    WaitStage4Presentation,
    Complete,
  };

  State state_ = State::WaitInitialLive;
  uint64_t completedStages_ = 0;
};

} // namespace yore::native::phase2::helper::acceptance
