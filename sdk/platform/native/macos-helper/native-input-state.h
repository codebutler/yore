#pragma once

#include "native-input-codec.h"

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <optional>

namespace yore::native::input {

enum class StateError {
  None,
  InvalidValue,
  InvalidTransition,
  StaleSession,
  StaleEpoch,
  StaleSequence,
  StaleGeometry,
  QueueFull,
  Suppressed,
  PressedStateChanged,
  SequenceExhausted,
  EpochExhausted,
  Terminal,
};

const char *StateErrorName(StateError error);

struct CoordinatorLimits {
  size_t maximumEntries = kMaximumInputBatchEntries;
  size_t maximumBytes = kMaximumInputBatchBytes;
  uint64_t initialEpoch = 1;
  uint64_t initialSequence = 1;
};

/** Helper-side, single-thread-owned input mechanics. It never contains SDL
 * objects or semantic window policy. The one reserved queue entry guarantees
 * a loss marker after ordinary admission fails. */
class HostInputCoordinator {
public:
  explicit HostInputCoordinator(uint64_t session,
                                CoordinatorLimits limits = {});

  StateError ObserveGeometry(GeometryIdentity observed,
                             uint64_t timestampNanoseconds);
  StateError ObservePointer(PointerValue value, uint64_t timestampNanoseconds);
  StateError ObserveWheel(WheelValue value, uint64_t timestampNanoseconds);
  StateError ObserveKey(KeyValue value, uint64_t timestampNanoseconds);
  StateError ObserveFocus(bool focused, uint64_t timestampNanoseconds);
  StateError ObserveCapture(uint64_t pointerId, CaptureState state,
                            uint64_t timestampNanoseconds);
  StateError ForceLoss(LossReason reason, uint64_t timestampNanoseconds);
  StateError ReceiveCommand(const CoordinatorCommand &command,
                            uint64_t timestampNanoseconds);

  StateError PeekBatch(InputBatch *batch, size_t maximumEntries,
                       size_t maximumBytes);
  StateError ConfirmBatchSent(size_t count);

  /** `live` means the epoch/geometry handshake is synchronized. It does not
   * imply focus: an unfocused live coordinator suppresses activating input. */
  bool live() const { return live_; }
  bool recovering() const { return recovering_; }
  bool terminal() const { return terminal_; }
  uint64_t epoch() const { return epoch_; }
  size_t queuedEntries() const { return queueCount_; }
  size_t inFlightEntries() const { return inFlightCount_; }
  const std::optional<GeometryIdentity> &activeGeometry() const {
    return activeGeometry_;
  }
private:
  struct Queue {
    std::array<InputEvent, kMaximumInputBatchEntries> values;
    size_t read = 0;
    size_t count = 0;
  };

  bool ValidLimits() const;
  InputEvent *QueueAt(size_t index);
  const InputEvent *QueueAt(size_t index) const;
  InputEvent *QueueBack();
  bool CanQueue(bool control) const;
  bool Push(const InputEvent &event, bool control);
  bool Pop(InputEvent *event);
  StateError AllocateSequence(uint64_t *sequence);
  StateError BeginLoss(LossReason reason, uint64_t timestampNanoseconds);
  StateError QueueOrdinary(InputEvent event);
  StateError Pump(uint64_t timestampNanoseconds);
  void MarkPhysicalStateChanged();
  bool AllPhysicalInputsReleased() const;
  bool TryCoalescePointer(const PointerValue &value,
                          uint64_t timestampNanoseconds);
  bool TryCoalesceWheel(const WheelValue &value, uint64_t timestampNanoseconds);

  uint64_t session_;
  CoordinatorLimits limits_;
  Queue queue_;
  size_t queueCount_ = 0;
  size_t inFlightCount_ = 0;
  uint64_t epoch_;
  uint64_t nextSequence_;
  uint64_t nextResyncToken_ = 1;
  uint64_t physicalRevision_ = 0;
  uint64_t queuedObservedRevision_ = 0;
  uint64_t latestSnapshotToken_ = 0;
  uint64_t latestSnapshotPhysicalRevision_ = 0;
  uint64_t latestSnapshotSentToken_ = 0;
  uint64_t pendingResyncCompleteToken_ = 0;
  bool focused_ = false;
  bool recovering_ = true;
  bool lossEpochActive_ = false;
  bool live_ = false;
  bool terminal_ = false;
  uint32_t pointerButtons_ = 0;
  std::bitset<kMaximumNativeScancode + 1> pressedKeys_;
  std::optional<GeometryIdentity> latestObserved_;
  std::optional<GeometryIdentity> lastObservedSent_;
  std::optional<GeometryIdentity> pendingActivation_;
  std::optional<GeometryIdentity> activeGeometry_;
};

/** Bun-side protocol acceptance only. Callers may create activation and resync
 * acknowledgements only after publishing target/metrics/subscribers or after
 * applying cancellation respectively. SurfaceAccept is intentionally absent. */
class BunInputCoordinator {
public:
  explicit BunInputCoordinator(uint64_t session, uint64_t initialEpoch = 1);

  StateError AcceptBatch(const InputBatch &batch);
  StateError AcknowledgeGeometryPublished(uint64_t expectedRevision,
                                          uint64_t surfaceGeneration,
                                          CoordinatorCommand *command);
  StateError AcknowledgeResyncApplied(uint64_t expectedToken,
                                      CoordinatorCommand *command);
  /** Confirms that the exact command returned above was accepted by the
   * bounded outbound transport. Until confirmation, the same command is
   * returned for retry without advancing protocol state. */
  StateError ConfirmCommandQueued(const CoordinatorCommand &command);
  bool TakePointerCancellation(uint64_t *pointerId);

  /** `live` means the epoch/geometry handshake is synchronized. It does not
   * imply focus: unfocused activating input is a terminal peer violation. */
  bool live() const { return live_; }
  bool recovering() const { return recovering_; }
  bool terminal() const { return terminal_; }
  bool globalCancellationPending() const { return globalCancellationPending_; }
  size_t pendingPointerCancellations() const {
    return pointerCancellationCount_;
  }
  void ConfirmGlobalCancellationApplied() {
    globalCancellationPending_ = false;
  }
  uint64_t epoch() const { return epoch_; }
  uint64_t lastSequence() const { return lastSequence_; }
  uint64_t latestSnapshotToken() const { return latestSnapshotToken_; }
  const std::optional<GeometryIdentity> &activeGeometry() const {
    return activeGeometry_;
  }
  const std::optional<GeometryIdentity> &latestObservedGeometry() const {
    return latestObserved_;
  }

private:
  StateError AcceptEvent(const InputEvent &event);
  StateError Fail(StateError error);

  uint64_t session_;
  uint64_t epoch_;
  uint64_t lastSequence_ = 0;
  uint64_t latestSnapshotToken_ = 0;
  uint64_t acknowledgedSnapshotToken_ = 0;
  uint64_t activationCommandRevision_ = 0;
  bool focused_ = false;
  bool recovering_ = true;
  bool live_ = false;
  bool terminal_ = false;
  bool globalCancellationPending_ = false;
  std::optional<GeometryIdentity> latestObserved_;
  std::optional<GeometryIdentity> activeGeometry_;
  std::optional<CoordinatorCommand> pendingCommand_;
  std::array<uint64_t, kMaximumInputBatchEntries> pointerCancellations_{};
  size_t pointerCancellationRead_ = 0;
  size_t pointerCancellationCount_ = 0;
};

} // namespace yore::native::input
