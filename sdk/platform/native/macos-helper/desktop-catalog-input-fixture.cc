#include "desktop-catalog-input-fixture.h"

namespace yore::native::phase2::helper::acceptance {

namespace {

bool Fail(std::string *error, const char *detail) {
  if (error)
    *error = detail;
  return false;
}

} // namespace

std::optional<CatalogInputAction>
DesktopCatalogInputFixture::Peek(const CatalogInputFacts &facts) const {
  switch (state_) {
  case State::WaitInitialLive:
    // The acceptance adapter establishes explicitly synthetic focus as the
    // first event in stage 1. Requiring ambient WindowServer focus here would
    // make the unattended synthetic gate depend on launch activation policy.
    if (facts.initialGenerationPresented && facts.hostInputLive)
      return CatalogInputAction{CatalogInputActionKind::InjectStage,
                                CatalogInputStage::ClickThenFocusLoss};
    break;
  case State::WaitStage1PresentationAndRecovery:
    if (facts.hostInputLive && facts.hostFocused &&
        facts.firstClickCheckpointCaptured)
      return CatalogInputAction{
          CatalogInputActionKind::InjectStage,
          CatalogInputStage::RecoveredClickWheelAndHold};
    break;
  case State::WaitStage2Presentation:
    if (facts.recoveredClickCheckpointCaptured)
      return CatalogInputAction{CatalogInputActionKind::RequestResize,
                                CatalogInputStage::ClickThenFocusLoss};
    break;
  case State::WaitResizeObservation:
    if (facts.resizeGeometryObserved)
      return CatalogInputAction{
          CatalogInputActionKind::InjectStage,
          CatalogInputStage::ReleaseAfterGeometryLoss};
    break;
  case State::WaitReplacementRecovery:
    if (facts.replacementGenerationPresented && facts.hostInputLive &&
        facts.hostFocused)
      return CatalogInputAction{
          CatalogInputActionKind::InjectStage,
          CatalogInputStage::FreshClickAfterGeometryRecovery};
    break;
  case State::WaitStage4Presentation:
    if (facts.freshClickCheckpointCaptured)
      return CatalogInputAction{CatalogInputActionKind::Complete,
                                CatalogInputStage::ClickThenFocusLoss};
    break;
  case State::Stage1Queued:
  case State::Stage2Queued:
  case State::ResizeQueued:
  case State::Stage3Queued:
  case State::Stage4Queued:
  case State::Complete:
    break;
  }
  return std::nullopt;
}

bool DesktopCatalogInputFixture::Confirm(const CatalogInputAction &action,
                                         std::string *error) {
  if (action.kind == CatalogInputActionKind::InjectStage) {
    if (state_ == State::WaitInitialLive &&
        action.stage == CatalogInputStage::ClickThenFocusLoss) {
      state_ = State::Stage1Queued;
      return true;
    }
    if (state_ == State::WaitStage1PresentationAndRecovery &&
        action.stage == CatalogInputStage::RecoveredClickWheelAndHold) {
      state_ = State::Stage2Queued;
      return true;
    }
    if (state_ == State::WaitResizeObservation &&
        action.stage == CatalogInputStage::ReleaseAfterGeometryLoss) {
      state_ = State::Stage3Queued;
      return true;
    }
    if (state_ == State::WaitReplacementRecovery &&
        action.stage == CatalogInputStage::FreshClickAfterGeometryRecovery) {
      state_ = State::Stage4Queued;
      return true;
    }
    return Fail(error, "Catalog input stage confirmation is stale");
  }
  if (action.kind == CatalogInputActionKind::RequestResize) {
    if (state_ != State::WaitStage2Presentation)
      return Fail(error, "Catalog input resize confirmation is stale");
    state_ = State::ResizeQueued;
    // The ordinary resize coordinator now owns retry/settlement. This fixture
    // waits for its exact observed result and never guesses the geometry.
    state_ = State::WaitResizeObservation;
    return true;
  }
  if (action.kind == CatalogInputActionKind::Complete) {
    if (state_ != State::WaitStage4Presentation)
      return Fail(error, "Catalog input completion confirmation is stale");
    state_ = State::Complete;
    return true;
  }
  return Fail(error, "Unknown catalog input fixture action");
}

bool DesktopCatalogInputFixture::ObserveStageComplete(
    CatalogInputStage stage, uint64_t framesPresented, std::string *error) {
  if (state_ == State::Stage1Queued &&
      stage == CatalogInputStage::ClickThenFocusLoss) {
    completedStages_++;
    (void)framesPresented;
    state_ = State::WaitStage1PresentationAndRecovery;
    return true;
  }
  if (state_ == State::Stage2Queued &&
      stage == CatalogInputStage::RecoveredClickWheelAndHold) {
    completedStages_++;
    (void)framesPresented;
    state_ = State::WaitStage2Presentation;
    return true;
  }
  if (state_ == State::Stage3Queued &&
      stage == CatalogInputStage::ReleaseAfterGeometryLoss) {
    completedStages_++;
    state_ = State::WaitReplacementRecovery;
    return true;
  }
  if (state_ == State::Stage4Queued &&
      stage == CatalogInputStage::FreshClickAfterGeometryRecovery) {
    completedStages_++;
    (void)framesPresented;
    state_ = State::WaitStage4Presentation;
    return true;
  }
  return Fail(error, "Catalog input fixture stage completion is stale");
}

bool DesktopCatalogInputFixture::complete() const {
  return state_ == State::Complete;
}

uint64_t DesktopCatalogInputFixture::completedStages() const {
  return completedStages_;
}

} // namespace yore::native::phase2::helper::acceptance
