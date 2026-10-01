#pragma once

#include "phase2-codec.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <optional>
#include <variant>

namespace yore::native::phase2 {

enum class StateError {
  None,
  UnknownGeneration,
  GenerationLimit,
  DuplicateGeneration,
  InvalidTransition,
  InvalidSlot,
  SlotBusy,
  DuplicateFrame,
  StaleFrame,
  QueueFull,
  RetireSequenceMismatch,
  ConsumersRemain,
  ReleasesRemain,
  NonmonotonicGeneration,
  GenerationExhausted,
  NonmonotonicRevision,
  RevisionMismatch,
};

const char *StateErrorName(StateError error);

/** Monotonic private wire-generation source. Zero is reserved and marks
 * exhaustion after UINT64_MAX has been issued; wraparound is never allowed. */
class MonotonicGenerationSource {
public:
  explicit MonotonicGenerationSource(uint64_t first = 1) : next_(first) {}
  std::optional<uint64_t> Take();
  bool exhausted() const { return next_ == 0; }

private:
  uint64_t next_ = 1;
};

/** Single-value coalescing mailbox for geometry revisions. This is the actual
 * supervisor policy primitive: newer observations replace older pending work,
 * while confirmation must name the exact latest revision. */
class LatestRevisionQueue {
public:
  StateError Observe(uint64_t revision);
  StateError Confirm(uint64_t revision);
  std::optional<uint64_t> pending() const { return pending_; }
  uint64_t highWater() const { return highWater_; }

private:
  uint64_t highWater_ = 0;
  std::optional<uint64_t> pending_;
};

struct CopyLease {
  uint64_t token = 0;
  uint64_t generation = 0;
  uint16_t slot = 0;
};

class BoundedCommitQueue {
public:
  explicit BoundedCommitQueue(size_t capacity) : capacity_(capacity) {}
  bool TryEnqueue(FrameCommit value);
  const FrameCommit *Front() const;
  bool ConfirmFrontEnqueued();
  size_t size() const { return values_.size(); }

private:
  size_t capacity_;
  std::deque<FrameCommit> values_;
};

struct SurfaceReleasedValue {
  uint64_t generation = 0;
};

using ProducerLifecycle = std::variant<RetireValue, SurfaceReleasedValue>;

class BoundedProducerLifecycleQueue {
public:
  explicit BoundedProducerLifecycleQueue(size_t capacity)
      : capacity_(capacity) {}
  bool TryEnqueue(ProducerLifecycle value);
  const ProducerLifecycle *Front() const;
  bool ConfirmFrontEnqueued();
  size_t size() const { return values_.size(); }

private:
  size_t capacity_;
  std::deque<ProducerLifecycle> values_;
};

/** Bun-side state for one mapped generation. Single-thread-owned; Publish is a
 * transaction with the bounded commit queue. A failed enqueue returns the
 * copied slot to Free and never creates an accepted commit. */
class ProducerGeneration {
public:
  explicit ProducerGeneration(uint64_t generation);

  std::optional<CopyLease> BeginCopy();
  StateError AbortCopy(const CopyLease &lease);
  StateError Publish(const CopyLease &lease, uint64_t frameSequence,
                     BoundedCommitQueue *queue, bool *accepted);
  StateError ReceiveRelease(const FrameRelease &release);
  StateError RequestRetire(RetireReason reason);
  StateError QueueRetireReady(const BoundedCommitQueue &commitQueue,
                              BoundedProducerLifecycleQueue *lifecycleQueue);
  StateError
  ConfirmLifecycleEnqueued(BoundedProducerLifecycleQueue *lifecycleQueue);
  StateError ReceiveSurfaceRetire(const RetireValue &value);
  StateError
  QueueSurfaceReleasedAfterUnmap(BoundedProducerLifecycleQueue *lifecycleQueue);

  uint64_t generation() const { return generation_; }
  size_t busySlots() const;
  bool acceptsCopies() const;
  bool released() const;

private:
  enum class SlotState { Free, Copying, AwaitingRelease };
  struct Slot {
    SlotState state = SlotState::Free;
    uint64_t lease = 0;
    uint64_t frameSequence = 0;
  };
  enum class RetireState {
    Active,
    Requested,
    ReadyQueued,
    ReadySent,
    Retired,
    ReleaseQueued,
    Released,
  };

  uint64_t generation_;
  uint64_t nextLease_ = 1;
  uint64_t lastAcceptedFrameSequence_ = 0;
  RetireReason retireReason_ = RetireReason::Replaced;
  RetireState retireState_ = RetireState::Active;
  std::array<Slot, kSlotCount> slots_;
};

using HelperOutbound =
    std::variant<FrameRelease, RetireRequestValue, RetireValue>;

/** Helper-side ownership for at most two mapped generations. Consumer counts
 * represent actual retained CGImage/provider references. Replacing a current
 * frame or returning from drawRect does not release storage; the AppKit owner
 * must explicitly drop those references. DropConsumer and InstallCurrent can
 * return QueueFull after committing the actual reference/current transition;
 * callers then retry only QueuePendingReleases, never the physical drop. */
class HelperSurfaceState {
public:
  explicit HelperSurfaceState(size_t outboundCapacity = 16)
      : outboundCapacity_(outboundCapacity) {}

  StateError Offer(uint64_t generation);
  StateError AcceptOffer(uint64_t generation);
  /** Reject an offered generation before acceptance. The monotonic generation
   * high-water remains advanced, but no mapping or frame state survives. */
  StateError RejectOffer(uint64_t generation);
  StateError ReceiveCommit(const FrameCommit &commit);
  StateError RetainConsumer(const FrameCommit &commit);
  StateError InstallCurrent(const FrameCommit &commit);
  StateError DropConsumer(const FrameCommit &commit);
  StateError SupersedeReady(const FrameCommit &commit);
  StateError QueuePendingReleases(uint64_t generation);
  /** Stop treating a frame as current and reject new consumers while retaining
   * the exact outstanding provider counts. Each actual provider release must
   * still arrive through DropConsumer before its slot can be released. */
  StateError BeginConsumerTeardown(uint64_t generation);
  /** Call only after AppKit main has destroyed every view/image/provider
   * reference for this generation and provider callbacks are known complete.
   * This forced confirmation is not valid merely because the view was cleared. */
  StateError ConfirmConsumersDroppedForTeardown(uint64_t generation);
  StateError RequestRetire(uint64_t generation, RetireReason reason);
  StateError ReceiveRetireReady(const RetireValue &value);
  StateError QueueSurfaceRetire(uint64_t generation);
  StateError ReceiveSurfaceReleased(uint64_t generation);

  const HelperOutbound *NextOutbound() const;
  StateError ConfirmOutboundEnqueued();
  size_t mappedGenerations() const { return generations_.size(); }
  size_t outboundSize() const { return outbound_.size(); }
  size_t acceptedFrames(uint64_t generation) const;
  size_t releasedFrames(uint64_t generation) const;

private:
  enum class GenerationState {
    Offered,
    Pending,
    Current,
    RetireRequestQueued,
    RetireRequested,
    RetireReady,
    RetireQueued,
    RetireSent,
  };
  enum class FrameState {
    Ready,
    Current,
    Retained,
    ReleasePending,
    ReleaseQueued
  };
  struct FrameRecord {
    FrameCommit commit;
    FrameState state = FrameState::Ready;
    size_t consumers = 0;
    bool releaseQueued = false;
    ReleaseDisposition pendingDisposition = ReleaseDisposition::Stale;
  };
  struct Generation {
    GenerationState state = GenerationState::Offered;
    RetireReason retireReason = RetireReason::Replaced;
    uint64_t highestAcceptedSequence = 0;
    uint64_t retireLastSequence = 0;
    std::array<std::optional<FrameRecord>, kSlotCount> frames;
    size_t acceptedCount = 0;
    size_t releasedCount = 0;
    bool consumerTeardownConfirmed = false;
  };

  StateError QueueRelease(Generation *generation, FrameRecord *frame,
                          ReleaseDisposition disposition);
  Generation *Find(uint64_t generation);
  const Generation *Find(uint64_t generation) const;
  FrameRecord *FindFrame(Generation *generation, const FrameCommit &commit);

  size_t outboundCapacity_;
  uint64_t highestGeneration_ = 0;
  std::map<uint64_t, Generation> generations_;
  std::deque<HelperOutbound> outbound_;
  std::optional<FrameCommit> current_;
};

} // namespace yore::native::phase2
