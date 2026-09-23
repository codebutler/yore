#include "phase2-state.h"

#include <algorithm>
#include <limits>
#include <new>
#include <utility>

namespace yore::native::phase2 {

const char *StateErrorName(StateError error) {
  switch (error) {
  case StateError::None:
    return "none";
  case StateError::UnknownGeneration:
    return "unknown-generation";
  case StateError::GenerationLimit:
    return "generation-limit";
  case StateError::DuplicateGeneration:
    return "duplicate-generation";
  case StateError::InvalidTransition:
    return "invalid-transition";
  case StateError::InvalidSlot:
    return "invalid-slot";
  case StateError::SlotBusy:
    return "slot-busy";
  case StateError::DuplicateFrame:
    return "duplicate-frame";
  case StateError::StaleFrame:
    return "stale-frame";
  case StateError::QueueFull:
    return "queue-full";
  case StateError::RetireSequenceMismatch:
    return "retire-sequence-mismatch";
  case StateError::ConsumersRemain:
    return "consumers-remain";
  case StateError::ReleasesRemain:
    return "releases-remain";
  case StateError::NonmonotonicGeneration:
    return "nonmonotonic-generation";
  case StateError::GenerationExhausted:
    return "generation-exhausted";
  case StateError::NonmonotonicRevision:
    return "nonmonotonic-revision";
  case StateError::RevisionMismatch:
    return "revision-mismatch";
  }
  return "unknown";
}

std::optional<uint64_t> MonotonicGenerationSource::Take() {
  if (next_ == 0)
    return std::nullopt;
  const uint64_t value = next_;
  next_ = value == std::numeric_limits<uint64_t>::max() ? 0 : value + 1;
  return value;
}

StateError LatestRevisionQueue::Observe(uint64_t revision) {
  if (revision == 0 || revision <= highWater_)
    return StateError::NonmonotonicRevision;
  highWater_ = revision;
  pending_ = revision;
  return StateError::None;
}

StateError LatestRevisionQueue::Confirm(uint64_t revision) {
  if (!pending_ || *pending_ != revision)
    return StateError::RevisionMismatch;
  pending_.reset();
  return StateError::None;
}

bool BoundedCommitQueue::TryEnqueue(FrameCommit value) {
  if (values_.size() >= capacity_)
    return false;
  try {
    values_.push_back(value);
  } catch (const std::bad_alloc &) {
    return false;
  }
  return true;
}

const FrameCommit *BoundedCommitQueue::Front() const {
  return values_.empty() ? nullptr : &values_.front();
}

bool BoundedCommitQueue::ConfirmFrontEnqueued() {
  if (values_.empty())
    return false;
  values_.pop_front();
  return true;
}

bool BoundedProducerLifecycleQueue::TryEnqueue(ProducerLifecycle value) {
  if (values_.size() >= capacity_)
    return false;
  try {
    values_.push_back(std::move(value));
  } catch (const std::bad_alloc &) {
    return false;
  }
  return true;
}

const ProducerLifecycle *BoundedProducerLifecycleQueue::Front() const {
  return values_.empty() ? nullptr : &values_.front();
}

bool BoundedProducerLifecycleQueue::ConfirmFrontEnqueued() {
  if (values_.empty())
    return false;
  values_.pop_front();
  return true;
}

ProducerGeneration::ProducerGeneration(uint64_t generation)
    : generation_(generation) {}

std::optional<CopyLease> ProducerGeneration::BeginCopy() {
  if (!acceptsCopies())
    return std::nullopt;
  for (size_t index = 0; index < slots_.size(); index++) {
    Slot &slot = slots_[index];
    if (slot.state != SlotState::Free)
      continue;
    slot.state = SlotState::Copying;
    slot.lease = nextLease_++;
    return CopyLease{slot.lease, generation_, static_cast<uint16_t>(index)};
  }
  return std::nullopt;
}

StateError ProducerGeneration::AbortCopy(const CopyLease &lease) {
  if (lease.generation != generation_)
    return StateError::UnknownGeneration;
  if (lease.slot >= slots_.size())
    return StateError::InvalidSlot;
  Slot &slot = slots_[lease.slot];
  if (slot.state != SlotState::Copying || slot.lease != lease.token)
    return StateError::InvalidTransition;
  slot = {};
  return StateError::None;
}

StateError ProducerGeneration::Publish(const CopyLease &lease,
                                       uint64_t frameSequence,
                                       BoundedCommitQueue *queue,
                                       bool *accepted) {
  if (accepted)
    *accepted = false;
  if (!queue || lease.generation != generation_)
    return StateError::UnknownGeneration;
  if (lease.slot >= slots_.size())
    return StateError::InvalidSlot;
  Slot &slot = slots_[lease.slot];
  if (slot.state != SlotState::Copying || slot.lease != lease.token ||
      frameSequence == 0 || frameSequence <= lastAcceptedFrameSequence_)
    return StateError::InvalidTransition;
  FrameCommit commit{generation_, frameSequence, lease.slot};
  if (!queue->TryEnqueue(commit)) {
    slot = {};
    return StateError::QueueFull;
  }
  slot.state = SlotState::AwaitingRelease;
  slot.frameSequence = frameSequence;
  lastAcceptedFrameSequence_ = frameSequence;
  if (accepted)
    *accepted = true;
  return StateError::None;
}

StateError ProducerGeneration::ReceiveRelease(const FrameRelease &release) {
  if (release.surfaceGeneration != generation_)
    return StateError::UnknownGeneration;
  if (release.slot >= slots_.size())
    return StateError::InvalidSlot;
  Slot &slot = slots_[release.slot];
  if (slot.state != SlotState::AwaitingRelease ||
      slot.frameSequence != release.frameSequence)
    return StateError::DuplicateFrame;
  slot = {};
  return StateError::None;
}

StateError ProducerGeneration::RequestRetire(RetireReason reason) {
  if (retireState_ != RetireState::Active)
    return StateError::InvalidTransition;
  retireState_ = RetireState::Requested;
  retireReason_ = reason;
  return StateError::None;
}

StateError ProducerGeneration::QueueRetireReady(
    const BoundedCommitQueue &commitQueue,
    BoundedProducerLifecycleQueue *lifecycleQueue) {
  if (!lifecycleQueue || retireState_ != RetireState::Requested)
    return StateError::InvalidTransition;
  if (commitQueue.size() != 0)
    return StateError::QueueFull;
  if (std::any_of(slots_.begin(), slots_.end(), [](const Slot &slot) {
        return slot.state == SlotState::Copying;
      }))
    return StateError::SlotBusy;
  if (!lifecycleQueue->TryEnqueue(
          RetireValue{generation_, lastAcceptedFrameSequence_, retireReason_}))
    return StateError::QueueFull;
  retireState_ = RetireState::ReadyQueued;
  return StateError::None;
}

StateError ProducerGeneration::ConfirmLifecycleEnqueued(
    BoundedProducerLifecycleQueue *lifecycleQueue) {
  if (!lifecycleQueue)
    return StateError::InvalidTransition;
  const ProducerLifecycle *front = lifecycleQueue->Front();
  if (!front)
    return StateError::InvalidTransition;
  if (retireState_ == RetireState::ReadyQueued) {
    const auto *ready = std::get_if<RetireValue>(front);
    if (!ready || ready->surfaceGeneration != generation_ ||
        ready->lastAcceptedFrameSequence != lastAcceptedFrameSequence_ ||
        ready->reason != retireReason_)
      return StateError::InvalidTransition;
    if (!lifecycleQueue->ConfirmFrontEnqueued())
      return StateError::InvalidTransition;
    retireState_ = RetireState::ReadySent;
    return StateError::None;
  }
  if (retireState_ == RetireState::ReleaseQueued) {
    const auto *released = std::get_if<SurfaceReleasedValue>(front);
    if (!released || released->generation != generation_)
      return StateError::InvalidTransition;
    if (!lifecycleQueue->ConfirmFrontEnqueued())
      return StateError::InvalidTransition;
    retireState_ = RetireState::Released;
    return StateError::None;
  }
  return StateError::InvalidTransition;
}

StateError ProducerGeneration::ReceiveSurfaceRetire(const RetireValue &value) {
  if (value.surfaceGeneration != generation_)
    return StateError::UnknownGeneration;
  if (retireState_ != RetireState::ReadySent || value.reason != retireReason_)
    return StateError::InvalidTransition;
  if (value.lastAcceptedFrameSequence != lastAcceptedFrameSequence_)
    return StateError::RetireSequenceMismatch;
  if (busySlots() != 0)
    return StateError::ReleasesRemain;
  retireState_ = RetireState::Retired;
  return StateError::None;
}

StateError ProducerGeneration::QueueSurfaceReleasedAfterUnmap(
    BoundedProducerLifecycleQueue *lifecycleQueue) {
  if (!lifecycleQueue)
    return StateError::InvalidTransition;
  if (retireState_ != RetireState::Retired)
    return StateError::InvalidTransition;
  if (!lifecycleQueue->TryEnqueue(SurfaceReleasedValue{generation_}))
    return StateError::QueueFull;
  retireState_ = RetireState::ReleaseQueued;
  return StateError::None;
}

size_t ProducerGeneration::busySlots() const {
  return std::count_if(slots_.begin(), slots_.end(), [](const Slot &slot) {
    return slot.state != SlotState::Free;
  });
}

bool ProducerGeneration::acceptsCopies() const {
  return retireState_ == RetireState::Active;
}

bool ProducerGeneration::released() const {
  return retireState_ == RetireState::Released;
}

HelperSurfaceState::Generation *HelperSurfaceState::Find(uint64_t generation) {
  auto found = generations_.find(generation);
  return found == generations_.end() ? nullptr : &found->second;
}

const HelperSurfaceState::Generation *
HelperSurfaceState::Find(uint64_t generation) const {
  auto found = generations_.find(generation);
  return found == generations_.end() ? nullptr : &found->second;
}

HelperSurfaceState::FrameRecord *
HelperSurfaceState::FindFrame(Generation *generation,
                              const FrameCommit &commit) {
  if (!generation || commit.slot >= generation->frames.size())
    return nullptr;
  std::optional<FrameRecord> &found = generation->frames[commit.slot];
  if (!found || found->commit.frameSequence != commit.frameSequence)
    return nullptr;
  return &*found;
}

StateError HelperSurfaceState::Offer(uint64_t generation) {
  if (generation == 0)
    return StateError::InvalidTransition;
  if (generations_.contains(generation))
    return StateError::DuplicateGeneration;
  if (generation <= highestGeneration_)
    return StateError::NonmonotonicGeneration;
  if (generations_.size() >= 2)
    return StateError::GenerationLimit;
  try {
    generations_.emplace(generation, Generation{});
  } catch (const std::bad_alloc &) {
    return StateError::QueueFull;
  }
  highestGeneration_ = generation;
  return StateError::None;
}

StateError HelperSurfaceState::AcceptOffer(uint64_t generation) {
  Generation *value = Find(generation);
  if (!value)
    return StateError::UnknownGeneration;
  if (value->state == GenerationState::RetireRequestQueued ||
      value->state == GenerationState::RetireRequested)
    return StateError::StaleFrame;
  if (value->state != GenerationState::Offered)
    return StateError::InvalidTransition;
  value->state = GenerationState::Pending;
  return StateError::None;
}

StateError HelperSurfaceState::RejectOffer(uint64_t generation) {
  auto found = generations_.find(generation);
  if (found == generations_.end())
    return StateError::UnknownGeneration;
  if (found->second.state != GenerationState::Offered)
    return StateError::InvalidTransition;
  generations_.erase(found);
  return StateError::None;
}

StateError HelperSurfaceState::ReceiveCommit(const FrameCommit &commit) {
  if (commit.slot >= kSlotCount || commit.frameSequence == 0)
    return StateError::InvalidSlot;
  Generation *generation = Find(commit.surfaceGeneration);
  if (!generation)
    return StateError::UnknownGeneration;
  if (generation->state == GenerationState::Offered ||
      generation->state == GenerationState::RetireReady ||
      generation->state == GenerationState::RetireQueued ||
      generation->state == GenerationState::RetireSent)
    return StateError::StaleFrame;
  if ((generation->state == GenerationState::RetireRequestQueued ||
       generation->state == GenerationState::RetireRequested) &&
      outbound_.size() >= outboundCapacity_)
    return StateError::QueueFull;
  std::optional<FrameRecord> &slot = generation->frames[commit.slot];
  if (slot)
    return slot->commit.frameSequence == commit.frameSequence
               ? StateError::DuplicateFrame
               : StateError::SlotBusy;
  if (commit.frameSequence <= generation->highestAcceptedSequence)
    return StateError::StaleFrame;
  uint64_t previousHighest = generation->highestAcceptedSequence;
  generation->highestAcceptedSequence = commit.frameSequence;
  slot = FrameRecord{commit, FrameState::Ready, 0, false};
  generation->acceptedCount++;
  if (generation->state == GenerationState::RetireRequestQueued ||
      generation->state == GenerationState::RetireRequested) {
    StateError release =
        QueueRelease(generation, &*slot, ReleaseDisposition::Stale);
    if (release != StateError::None) {
      slot.reset();
      generation->acceptedCount--;
      generation->highestAcceptedSequence = previousHighest;
    }
    return release;
  }
  return StateError::None;
}

StateError HelperSurfaceState::RetainConsumer(const FrameCommit &commit) {
  Generation *generation = Find(commit.surfaceGeneration);
  FrameRecord *frame = FindFrame(generation, commit);
  if (!generation || !frame || generation->consumerTeardownConfirmed ||
      (generation->state != GenerationState::Pending &&
       generation->state != GenerationState::Current) ||
      frame->releaseQueued || frame->state == FrameState::ReleasePending)
    return StateError::InvalidTransition;
  frame->consumers++;
  return StateError::None;
}

StateError HelperSurfaceState::InstallCurrent(const FrameCommit &commit) {
  Generation *generation = Find(commit.surfaceGeneration);
  FrameRecord *frame = FindFrame(generation, commit);
  if (!generation || !frame || generation->consumerTeardownConfirmed ||
      (generation->state != GenerationState::Pending &&
       generation->state != GenerationState::Current) ||
      frame->releaseQueued || frame->state == FrameState::ReleasePending)
    return StateError::InvalidTransition;
  if (frame->consumers == 0)
    return StateError::ConsumersRemain;
  StateError result = StateError::None;
  bool replacing =
      current_ && (current_->surfaceGeneration != commit.surfaceGeneration ||
                   current_->frameSequence != commit.frameSequence ||
                   current_->slot != commit.slot);
  if (replacing) {
    Generation *oldGeneration = Find(current_->surfaceGeneration);
    FrameRecord *oldFrame = FindFrame(oldGeneration, *current_);
    if (!oldGeneration || !oldFrame || oldFrame->releaseQueued)
      return StateError::InvalidTransition;
    oldFrame->state = FrameState::Retained;
    if (oldFrame->consumers == 0) {
      StateError release =
          QueueRelease(oldGeneration, oldFrame, ReleaseDisposition::Displayed);
      if (release == StateError::QueueFull) {
        oldFrame->state = FrameState::ReleasePending;
        oldFrame->pendingDisposition = ReleaseDisposition::Displayed;
        result = release;
      } else if (release != StateError::None) {
        return release;
      }
    }
  }
  frame->state = FrameState::Current;
  current_ = commit;
  if (generation->state == GenerationState::Pending)
    generation->state = GenerationState::Current;
  return result;
}

StateError HelperSurfaceState::DropConsumer(const FrameCommit &commit) {
  Generation *generation = Find(commit.surfaceGeneration);
  FrameRecord *frame = FindFrame(generation, commit);
  if (!generation || !frame || frame->consumers == 0)
    return StateError::InvalidTransition;
  frame->consumers--;
  if (frame->consumers != 0 ||
      (current_ && current_->surfaceGeneration == commit.surfaceGeneration &&
       current_->frameSequence == commit.frameSequence &&
       current_->slot == commit.slot))
    return StateError::None;
  StateError release =
      QueueRelease(generation, frame, ReleaseDisposition::Displayed);
  if (release == StateError::QueueFull) {
    frame->state = FrameState::ReleasePending;
    frame->pendingDisposition = ReleaseDisposition::Displayed;
  }
  return release;
}

StateError HelperSurfaceState::SupersedeReady(const FrameCommit &commit) {
  Generation *generation = Find(commit.surfaceGeneration);
  FrameRecord *frame = FindFrame(generation, commit);
  if (!generation || !frame || frame->state != FrameState::Ready ||
      frame->consumers != 0)
    return StateError::InvalidTransition;
  StateError release =
      QueueRelease(generation, frame, ReleaseDisposition::Superseded);
  if (release == StateError::QueueFull) {
    frame->state = FrameState::ReleasePending;
    frame->pendingDisposition = ReleaseDisposition::Superseded;
  }
  return release;
}

StateError HelperSurfaceState::QueuePendingReleases(uint64_t generationValue) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  for (std::optional<FrameRecord> &slot : generation->frames) {
    if (!slot || slot->state != FrameState::ReleasePending)
      continue;
    if (slot->consumers != 0 ||
        (current_ && current_->surfaceGeneration == generationValue &&
         current_->frameSequence == slot->commit.frameSequence &&
         current_->slot == slot->commit.slot))
      return StateError::InvalidTransition;
    StateError release =
        QueueRelease(generation, &*slot, slot->pendingDisposition);
    if (release != StateError::None)
      return release;
  }
  return StateError::None;
}

StateError
HelperSurfaceState::BeginConsumerTeardown(uint64_t generationValue) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  if (current_ && current_->surfaceGeneration == generationValue)
    current_.reset();
  generation->consumerTeardownConfirmed = true;
  StateError result = StateError::None;
  for (std::optional<FrameRecord> &slot : generation->frames) {
    if (!slot || slot->consumers != 0 || slot->releaseQueued)
      continue;
    ReleaseDisposition disposition = slot->state == FrameState::Ready
                                         ? ReleaseDisposition::Superseded
                                         : slot->pendingDisposition;
    if (slot->state != FrameState::Ready &&
        slot->state != FrameState::ReleasePending)
      disposition = ReleaseDisposition::Displayed;
    StateError error = QueueRelease(generation, &*slot, disposition);
    if (error == StateError::QueueFull) {
      slot->state = FrameState::ReleasePending;
      slot->pendingDisposition = disposition;
      result = error;
    } else if (error != StateError::None) {
      return error;
    }
  }
  return result;
}

StateError HelperSurfaceState::ConfirmConsumersDroppedForTeardown(
    uint64_t generationValue) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  if (current_ && current_->surfaceGeneration == generationValue)
    current_.reset();
  generation->consumerTeardownConfirmed = true;
  StateError result = StateError::None;
  for (std::optional<FrameRecord> &slot : generation->frames) {
    if (!slot)
      continue;
    slot->consumers = 0;
    if (!slot->releaseQueued) {
      ReleaseDisposition disposition = slot->state == FrameState::Ready
                                           ? ReleaseDisposition::Superseded
                                           : slot->pendingDisposition;
      if (slot->state != FrameState::Ready &&
          slot->state != FrameState::ReleasePending)
        disposition = ReleaseDisposition::Displayed;
      StateError error = QueueRelease(generation, &*slot, disposition);
      if (error == StateError::QueueFull) {
        slot->state = FrameState::ReleasePending;
        slot->pendingDisposition = disposition;
        result = error;
      } else if (error != StateError::None) {
        return error;
      }
    }
  }
  return result;
}

StateError HelperSurfaceState::RequestRetire(uint64_t generationValue,
                                             RetireReason reason) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  if (generation->state != GenerationState::Offered &&
      generation->state != GenerationState::Pending &&
      generation->state != GenerationState::Current)
    return StateError::InvalidTransition;
  if (outbound_.size() >= outboundCapacity_)
    return StateError::QueueFull;
  try {
    outbound_.push_back(RetireRequestValue{generationValue, reason});
  } catch (const std::bad_alloc &) {
    return StateError::QueueFull;
  }
  generation->state = GenerationState::RetireRequestQueued;
  generation->retireReason = reason;
  return StateError::None;
}

StateError HelperSurfaceState::ReceiveRetireReady(const RetireValue &value) {
  Generation *generation = Find(value.surfaceGeneration);
  if (!generation)
    return StateError::UnknownGeneration;
  if (generation->state != GenerationState::RetireRequested ||
      value.reason != generation->retireReason)
    return StateError::InvalidTransition;
  if (value.lastAcceptedFrameSequence != generation->highestAcceptedSequence)
    return StateError::RetireSequenceMismatch;
  generation->retireLastSequence = value.lastAcceptedFrameSequence;
  generation->state = GenerationState::RetireReady;
  return StateError::None;
}

StateError HelperSurfaceState::QueueSurfaceRetire(uint64_t generationValue) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  if (generation->state != GenerationState::RetireReady)
    return StateError::InvalidTransition;
  for (const std::optional<FrameRecord> &slot : generation->frames) {
    if (!slot)
      continue;
    if (slot->consumers != 0)
      return StateError::ConsumersRemain;
    if (!slot->releaseQueued)
      return StateError::ReleasesRemain;
  }
  if (generation->releasedCount != generation->acceptedCount)
    return StateError::ReleasesRemain;
  if (outbound_.size() >= outboundCapacity_)
    return StateError::QueueFull;
  try {
    outbound_.push_back(RetireValue{generationValue,
                                    generation->retireLastSequence,
                                    generation->retireReason});
  } catch (const std::bad_alloc &) {
    return StateError::QueueFull;
  }
  generation->state = GenerationState::RetireQueued;
  return StateError::None;
}

StateError
HelperSurfaceState::ReceiveSurfaceReleased(uint64_t generationValue) {
  Generation *generation = Find(generationValue);
  if (!generation)
    return StateError::UnknownGeneration;
  if (generation->state != GenerationState::RetireSent)
    return StateError::InvalidTransition;
  if (current_ && current_->surfaceGeneration == generationValue)
    return StateError::ConsumersRemain;
  generations_.erase(generationValue);
  return StateError::None;
}

StateError HelperSurfaceState::QueueRelease(Generation *generation,
                                            FrameRecord *frame,
                                            ReleaseDisposition disposition) {
  if (!generation || !frame || frame->releaseQueued)
    return StateError::DuplicateFrame;
  if (frame->consumers != 0)
    return StateError::ConsumersRemain;
  if (outbound_.size() >= outboundCapacity_)
    return StateError::QueueFull;
  try {
    outbound_.push_back(FrameRelease{frame->commit.surfaceGeneration,
                                     frame->commit.frameSequence,
                                     frame->commit.slot, disposition});
  } catch (const std::bad_alloc &) {
    return StateError::QueueFull;
  }
  frame->releaseQueued = true;
  frame->state = FrameState::ReleaseQueued;
  generation->releasedCount++;
  return StateError::None;
}

const HelperOutbound *HelperSurfaceState::NextOutbound() const {
  return outbound_.empty() ? nullptr : &outbound_.front();
}

StateError HelperSurfaceState::ConfirmOutboundEnqueued() {
  if (outbound_.empty())
    return StateError::InvalidTransition;
  const HelperOutbound &value = outbound_.front();
  if (const auto *release = std::get_if<FrameRelease>(&value)) {
    Generation *generation = Find(release->surfaceGeneration);
    if (!generation || release->slot >= generation->frames.size())
      return StateError::InvalidTransition;
    std::optional<FrameRecord> &frame = generation->frames[release->slot];
    if (!frame || frame->commit.frameSequence != release->frameSequence ||
        !frame->releaseQueued)
      return StateError::InvalidTransition;
    frame.reset();
  } else if (const auto *request = std::get_if<RetireRequestValue>(&value)) {
    Generation *generation = Find(request->surfaceGeneration);
    if (!generation ||
        generation->state != GenerationState::RetireRequestQueued)
      return StateError::InvalidTransition;
    generation->state = GenerationState::RetireRequested;
  } else if (const auto *retire = std::get_if<RetireValue>(&value)) {
    Generation *generation = Find(retire->surfaceGeneration);
    if (!generation || generation->state != GenerationState::RetireQueued)
      return StateError::InvalidTransition;
    generation->state = GenerationState::RetireSent;
  }
  outbound_.pop_front();
  return StateError::None;
}

size_t HelperSurfaceState::acceptedFrames(uint64_t generation) const {
  const Generation *value = Find(generation);
  return value ? value->acceptedCount : 0;
}

size_t HelperSurfaceState::releasedFrames(uint64_t generation) const {
  const Generation *value = Find(generation);
  return value ? value->releasedCount : 0;
}

} // namespace yore::native::phase2
