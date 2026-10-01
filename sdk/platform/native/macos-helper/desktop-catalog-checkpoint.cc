#include "desktop-catalog-checkpoint.h"

#include "transport-core.h"

#include <algorithm>

namespace yore::native::phase2::helper::acceptance {

namespace wire = yore::native::transport;

namespace {

CatalogFixtureSemanticState
RequiredState(CatalogFixtureCheckpointStage stage) {
  switch (stage) {
  case CatalogFixtureCheckpointStage::FirstClick:
    return CatalogFixtureSemanticState::FirstSevenSecondZero;
  case CatalogFixtureCheckpointStage::RecoveredClick:
    return CatalogFixtureSemanticState::FirstSevenSecondEight;
  case CatalogFixtureCheckpointStage::FreshClickAfterRecovery:
    return CatalogFixtureSemanticState::FirstSevenSecondEightyNine;
  }
  return static_cast<CatalogFixtureSemanticState>(0);
}

bool ValidGeometry(CatalogFixtureGeometryIdentity identity) {
  return identity.generation != 0 && identity.revision != 0;
}

bool ValidFrame(CatalogFixtureFrameIdentity identity) {
  return ValidGeometry({identity.generation, identity.revision}) &&
         identity.sequence != 0;
}

CatalogFixtureGeometryIdentity
GeometryOf(const CatalogFixtureFrameIdentity &identity) {
  return {identity.generation, identity.revision};
}

} // namespace

const char *CatalogFixtureCheckpointErrorName(
    CatalogFixtureCheckpointError error) {
  switch (error) {
  case CatalogFixtureCheckpointError::None:
    return "none";
  case CatalogFixtureCheckpointError::ModeDisabled:
    return "mode-disabled";
  case CatalogFixtureCheckpointError::WrongSize:
    return "wrong-size";
  case CatalogFixtureCheckpointError::InvalidValue:
    return "invalid-value";
  case CatalogFixtureCheckpointError::InvalidPair:
    return "invalid-pair";
  case CatalogFixtureCheckpointError::InvalidTransition:
    return "invalid-transition";
  case CatalogFixtureCheckpointError::Conflict:
    return "conflict";
  case CatalogFixtureCheckpointError::Capacity:
    return "capacity";
  case CatalogFixtureCheckpointError::Stale:
    return "stale";
  }
  return "unknown";
}

CatalogFixtureCheckpointError ValidateCatalogFixtureCheckpoint(
    const CatalogFixtureCheckpoint &value) {
  if (!ValidFrame(value.frame))
    return CatalogFixtureCheckpointError::InvalidValue;
  const CatalogFixtureSemanticState required = RequiredState(value.stage);
  if (static_cast<uint32_t>(required) == 0)
    return CatalogFixtureCheckpointError::InvalidValue;
  if (value.semanticState != required)
    return CatalogFixtureCheckpointError::InvalidPair;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError EncodeCatalogFixtureCheckpoint(
    const CatalogFixtureCheckpoint &value,
    std::array<uint8_t, kCatalogFixtureCheckpointBytes> *output) {
  if (!output)
    return CatalogFixtureCheckpointError::InvalidValue;
  const CatalogFixtureCheckpointError valid =
      ValidateCatalogFixtureCheckpoint(value);
  if (valid != CatalogFixtureCheckpointError::None)
    return valid;
  output->fill(0);
  wire::StoreU32(*output, 0, static_cast<uint32_t>(value.stage));
  wire::StoreU32(*output, 4, static_cast<uint32_t>(value.semanticState));
  wire::StoreU64(*output, 8, value.frame.generation);
  wire::StoreU64(*output, 16, value.frame.revision);
  wire::StoreU64(*output, 24, value.frame.sequence);
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError DecodeCatalogFixtureCheckpoint(
    std::span<const uint8_t> input, bool catalogFixtureMode,
    CatalogFixtureCheckpoint *output) {
  if (!catalogFixtureMode)
    return CatalogFixtureCheckpointError::ModeDisabled;
  if (input.size() != kCatalogFixtureCheckpointBytes)
    return CatalogFixtureCheckpointError::WrongSize;
  if (!output)
    return CatalogFixtureCheckpointError::InvalidValue;
  CatalogFixtureCheckpoint decoded;
  decoded.stage =
      static_cast<CatalogFixtureCheckpointStage>(wire::LoadU32(input, 0));
  decoded.semanticState =
      static_cast<CatalogFixtureSemanticState>(wire::LoadU32(input, 4));
  decoded.frame.generation = wire::LoadU64(input, 8);
  decoded.frame.revision = wire::LoadU64(input, 16);
  decoded.frame.sequence = wire::LoadU64(input, 24);
  const CatalogFixtureCheckpointError valid =
      ValidateCatalogFixtureCheckpoint(decoded);
  if (valid != CatalogFixtureCheckpointError::None)
    return valid;
  *output = decoded;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointOutbox::BindTarget(
    CatalogFixtureGeometryIdentity identity) {
  if (!ValidGeometry(identity))
    return CatalogFixtureCheckpointError::InvalidValue;
  if (target_ == identity)
    return CatalogFixtureCheckpointError::None;
  if (identity.generation <= highestGeneration_ ||
      identity.revision <= highestRevision_)
    return CatalogFixtureCheckpointError::Stale;
  if (pending_) {
    pending_.reset();
    staleInvalidations_++;
  }
  confirmed_.reset();
  target_ = identity;
  highestGeneration_ = identity.generation;
  highestRevision_ = identity.revision;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointOutbox::Offer(CatalogFixtureCheckpoint value) {
  const CatalogFixtureCheckpointError valid =
      ValidateCatalogFixtureCheckpoint(value);
  if (valid != CatalogFixtureCheckpointError::None)
    return valid;
  if (!target_)
    return CatalogFixtureCheckpointError::InvalidTransition;
  if (GeometryOf(value.frame) != *target_)
    return CatalogFixtureCheckpointError::Stale;
  if (confirmed_) {
    if (confirmed_->stage == value.stage)
      return *confirmed_ == value ? CatalogFixtureCheckpointError::None
                                  : CatalogFixtureCheckpointError::Conflict;
    if (static_cast<uint32_t>(value.stage) <=
        static_cast<uint32_t>(confirmed_->stage))
      return CatalogFixtureCheckpointError::Conflict;
    confirmed_.reset();
  }
  if (pending_)
    return *pending_ == value ? CatalogFixtureCheckpointError::None
                              : CatalogFixtureCheckpointError::Conflict;
  pending_ = value;
  return CatalogFixtureCheckpointError::None;
}

const CatalogFixtureCheckpoint *CatalogFixtureCheckpointOutbox::Peek() const {
  return pending_ ? &*pending_ : nullptr;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointOutbox::ConfirmEnqueued(
    const CatalogFixtureCheckpoint &value) {
  if (!pending_ || *pending_ != value)
    return CatalogFixtureCheckpointError::InvalidTransition;
  confirmed_ = *pending_;
  pending_.reset();
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointOutbox::RetireTarget(
    CatalogFixtureGeometryIdentity identity) {
  if (!target_ || *target_ != identity)
    return CatalogFixtureCheckpointError::Stale;
  if (pending_) {
    pending_.reset();
    staleInvalidations_++;
  }
  confirmed_.reset();
  target_.reset();
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointBarrier::CatalogFixtureCheckpointBarrier(
    CatalogFixtureCheckpointStage stage,
    CatalogFixtureGeometryIdentity target)
    : stage_(stage), target_(target) {
  if (static_cast<uint32_t>(RequiredState(stage_)) == 0 ||
      !ValidGeometry(target_))
    stale_ = true;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ObserveStageCompletion(
    CatalogFixtureCheckpointStage stage) {
  if (stale_)
    return CatalogFixtureCheckpointError::Stale;
  if (stage != stage_)
    return CatalogFixtureCheckpointError::InvalidTransition;
  stageCompleted_ = true;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ObserveCheckpoint(
    const CatalogFixtureCheckpoint &checkpoint) {
  if (stale_)
    return CatalogFixtureCheckpointError::Stale;
  const CatalogFixtureCheckpointError valid =
      ValidateCatalogFixtureCheckpoint(checkpoint);
  if (valid != CatalogFixtureCheckpointError::None)
    return valid;
  if (checkpoint.stage != stage_)
    return CatalogFixtureCheckpointError::InvalidTransition;
  if (GeometryOf(checkpoint.frame) != target_)
    return CatalogFixtureCheckpointError::Stale;
  if (checkpoint_)
    return *checkpoint_ == checkpoint ? CatalogFixtureCheckpointError::None
                                      : CatalogFixtureCheckpointError::Conflict;
  checkpoint_ = checkpoint;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ObserveCommitAccepted(
    CatalogFixtureFrameIdentity identity) {
  if (stale_)
    return CatalogFixtureCheckpointError::Stale;
  if (!ValidFrame(identity))
    return CatalogFixtureCheckpointError::InvalidValue;
  if (HasAccepted(identity))
    return CatalogFixtureCheckpointError::None;
  if (acceptedCount_ == accepted_.size())
    return CatalogFixtureCheckpointError::Capacity;
  accepted_[acceptedCount_++] = identity;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ObserveInstalled(
    CatalogFixtureFrameIdentity identity) {
  if (stale_)
    return CatalogFixtureCheckpointError::Stale;
  if (!ValidFrame(identity))
    return CatalogFixtureCheckpointError::InvalidValue;
  if (HasInstalled(identity))
    return CatalogFixtureCheckpointError::None;
  if (installedCount_ == installed_.size())
    return CatalogFixtureCheckpointError::Capacity;
  installed_[installedCount_++] = identity;
  currentInstalled_ = identity;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::SupersedeTarget(
    CatalogFixtureGeometryIdentity identity) {
  if (stale_)
    return CatalogFixtureCheckpointError::Stale;
  if (!ValidGeometry(identity))
    return CatalogFixtureCheckpointError::InvalidValue;
  if (identity == target_)
    return CatalogFixtureCheckpointError::None;
  if (identity.generation <= target_.generation ||
      identity.revision <= target_.revision)
    return CatalogFixtureCheckpointError::Stale;
  target_ = identity;
  checkpoint_.reset();
  acceptedCount_ = 0;
  installedCount_ = 0;
  currentInstalled_.reset();
  queuedCapture_.reset();
  completedCapture_.reset();
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::RetireTarget(
    CatalogFixtureGeometryIdentity identity) {
  if (identity != target_)
    return CatalogFixtureCheckpointError::Stale;
  checkpoint_.reset();
  acceptedCount_ = 0;
  installedCount_ = 0;
  currentInstalled_.reset();
  queuedCapture_.reset();
  completedCapture_.reset();
  stale_ = true;
  return CatalogFixtureCheckpointError::None;
}

bool CatalogFixtureCheckpointBarrier::ready() const {
  return !stale_ && stageCompleted_ && checkpoint_ &&
         HasAccepted(checkpoint_->frame) && HasInstalled(checkpoint_->frame);
}

std::optional<CatalogFixtureFrameIdentity>
CatalogFixtureCheckpointBarrier::matchedIdentity() const {
  if (!ready())
    return std::nullopt;
  return checkpoint_->frame;
}

std::optional<CatalogFixtureFrameIdentity>
CatalogFixtureCheckpointBarrier::PeekCapture() const {
  if (!ready() || queuedCapture_ || completedCapture_ ||
      currentInstalled_ != checkpoint_->frame)
    return std::nullopt;
  return checkpoint_->frame;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ConfirmCaptureQueued(
    CatalogFixtureFrameIdentity identity) {
  const std::optional<CatalogFixtureFrameIdentity> pending = PeekCapture();
  if (!pending || *pending != identity)
    return CatalogFixtureCheckpointError::InvalidTransition;
  queuedCapture_ = identity;
  return CatalogFixtureCheckpointError::None;
}

CatalogFixtureCheckpointError
CatalogFixtureCheckpointBarrier::ConfirmCaptureResult(
    CatalogFixtureFrameIdentity identity, bool exactPixelsCaptured) {
  if (!queuedCapture_ || *queuedCapture_ != identity)
    return CatalogFixtureCheckpointError::InvalidTransition;
  queuedCapture_.reset();
  if (currentInstalled_ != identity)
    return CatalogFixtureCheckpointError::Stale;
  if (!exactPixelsCaptured)
    return CatalogFixtureCheckpointError::InvalidTransition;
  completedCapture_ = identity;
  return CatalogFixtureCheckpointError::None;
}

bool CatalogFixtureCheckpointBarrier::HasInstalled(
    CatalogFixtureFrameIdentity identity) const {
  return std::find(installed_.begin(), installed_.begin() + installedCount_,
                   identity) != installed_.begin() + installedCount_;
}

bool CatalogFixtureCheckpointBarrier::HasAccepted(
    CatalogFixtureFrameIdentity identity) const {
  return std::find(accepted_.begin(), accepted_.begin() + acceptedCount_,
                   identity) != accepted_.begin() + acceptedCount_;
}

} // namespace yore::native::phase2::helper::acceptance
