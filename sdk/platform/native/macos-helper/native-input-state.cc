#include "native-input-state.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <limits>

namespace yore::native::input {

namespace {

bool SameObservedGeometry(const GeometryIdentity &left,
                          const GeometryIdentity &right) {
  GeometryIdentity normalizedLeft = left;
  GeometryIdentity normalizedRight = right;
  normalizedLeft.surfaceGeneration = 0;
  normalizedRight.surfaceGeneration = 0;
  return SameGeometry(normalizedLeft, normalizedRight);
}

bool SamePointerCoalescingIdentity(const InputEvent &event,
                                   const PointerValue &value) {
  return event.kind == EventKind::Pointer &&
         event.pointer.phase == PointerPhase::Move &&
         value.phase == PointerPhase::Move &&
         event.pointer.pointerId == value.pointerId &&
         event.pointer.pointerType == value.pointerType &&
         event.pointer.buttons == value.buttons &&
         event.pointer.modifiers == value.modifiers &&
         event.pointer.primary == value.primary &&
         event.pointer.capture == CaptureState::Unchanged &&
         value.capture == CaptureState::Unchanged;
}

bool SameWheelCoalescingIdentity(const InputEvent &event,
                                 const WheelValue &value) {
  return event.kind == EventKind::Wheel && event.wheel.unit == value.unit &&
         event.wheel.modifiers == value.modifiers &&
         event.wheel.pinch == value.pinch;
}

bool SameCommand(const CoordinatorCommand &left,
                 const CoordinatorCommand &right) {
  return left.kind == right.kind && left.session == right.session &&
         left.epoch == right.epoch && left.resyncToken == right.resyncToken &&
         SameGeometry(left.geometry, right.geometry);
}

GeometryIdentity ValidationGeometry() { return {1, 1, 1, 1, 1, 1, 1}; }

} // namespace

const char *StateErrorName(StateError error) {
  switch (error) {
  case StateError::None:
    return "none";
  case StateError::InvalidValue:
    return "invalid-value";
  case StateError::InvalidTransition:
    return "invalid-transition";
  case StateError::StaleSession:
    return "stale-session";
  case StateError::StaleEpoch:
    return "stale-epoch";
  case StateError::StaleSequence:
    return "stale-sequence";
  case StateError::StaleGeometry:
    return "stale-geometry";
  case StateError::QueueFull:
    return "queue-full";
  case StateError::Suppressed:
    return "suppressed";
  case StateError::PressedStateChanged:
    return "pressed-state-changed";
  case StateError::SequenceExhausted:
    return "sequence-exhausted";
  case StateError::EpochExhausted:
    return "epoch-exhausted";
  case StateError::Terminal:
    return "terminal";
  }
  return "unknown";
}

HostInputCoordinator::HostInputCoordinator(uint64_t session,
                                           CoordinatorLimits limits)
    : session_(session), limits_(limits), epoch_(limits.initialEpoch),
      nextSequence_(limits.initialSequence) {
  if (!ValidLimits())
    terminal_ = true;
}

bool HostInputCoordinator::ValidLimits() const {
  return session_ != 0 && limits_.maximumEntries >= 2 &&
         limits_.maximumEntries <= kMaximumInputBatchEntries &&
         limits_.maximumBytes >=
             kInputBatchHeaderBytes + 2 * kInputRecordBytes &&
         limits_.maximumBytes <= kMaximumInputBatchBytes && epoch_ != 0 &&
         nextSequence_ != 0;
}

InputEvent *HostInputCoordinator::QueueAt(size_t index) {
  if (index >= queue_.count)
    return nullptr;
  return &queue_.values[(queue_.read + index) % queue_.values.size()];
}

const InputEvent *HostInputCoordinator::QueueAt(size_t index) const {
  if (index >= queue_.count)
    return nullptr;
  return &queue_.values[(queue_.read + index) % queue_.values.size()];
}

InputEvent *HostInputCoordinator::QueueBack() {
  return queue_.count == 0 ? nullptr : QueueAt(queue_.count - 1);
}

bool HostInputCoordinator::CanQueue(bool control) const {
  const size_t entryLimit =
      control ? limits_.maximumEntries : limits_.maximumEntries - 1;
  const size_t byteLimit =
      control ? limits_.maximumBytes : limits_.maximumBytes - kInputRecordBytes;
  const size_t afterBytes =
      kInputBatchHeaderBytes + (queue_.count + 1) * kInputRecordBytes;
  return queue_.count < entryLimit && afterBytes <= byteLimit;
}

bool HostInputCoordinator::Push(const InputEvent &event, bool control) {
  if (!CanQueue(control))
    return false;
  const size_t index = (queue_.read + queue_.count) % queue_.values.size();
  queue_.values[index] = event;
  queue_.count++;
  queueCount_ = queue_.count;
  return true;
}

bool HostInputCoordinator::Pop(InputEvent *event) {
  if (!event || queue_.count == 0)
    return false;
  *event = queue_.values[queue_.read];
  queue_.read = (queue_.read + 1) % queue_.values.size();
  queue_.count--;
  queueCount_ = queue_.count;
  return true;
}

StateError HostInputCoordinator::AllocateSequence(uint64_t *sequence) {
  if (terminal_)
    return StateError::Terminal;
  if (!sequence || nextSequence_ == std::numeric_limits<uint64_t>::max()) {
    terminal_ = true;
    return StateError::SequenceExhausted;
  }
  *sequence = nextSequence_++;
  return StateError::None;
}

void HostInputCoordinator::MarkPhysicalStateChanged() {
  if (physicalRevision_ == std::numeric_limits<uint64_t>::max()) {
    terminal_ = true;
    return;
  }
  physicalRevision_++;
  if (pendingResyncCompleteToken_ != 0)
    pendingResyncCompleteToken_ = 0;
}

bool HostInputCoordinator::AllPhysicalInputsReleased() const {
  return pointerButtons_ == 0 && pressedKeys_.none();
}

StateError HostInputCoordinator::BeginLoss(LossReason reason,
                                           uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  if (lossEpochActive_)
    return StateError::None;
  if (epoch_ == std::numeric_limits<uint64_t>::max()) {
    terminal_ = true;
    return StateError::EpochExhausted;
  }
  const uint64_t previousEpoch = epoch_++;
  nextSequence_ = 1;
  recovering_ = true;
  lossEpochActive_ = true;
  live_ = false;
  latestSnapshotToken_ = 0;
  latestSnapshotSentToken_ = 0;
  pendingResyncCompleteToken_ = 0;
  uint64_t sequence = 0;
  StateError allocated = AllocateSequence(&sequence);
  if (allocated != StateError::None)
    return allocated;
  InputEvent event;
  event.kind = EventKind::InputLoss;
  event.epoch = epoch_;
  event.firstSequence = event.lastSequence = sequence;
  event.timestampNanoseconds = timestampNanoseconds;
  event.loss = {reason, previousEpoch};
  if (ValidateInputEvent(event) != CodecError::None) {
    terminal_ = true;
    return StateError::InvalidValue;
  }
  if (!Push(event, true)) {
    terminal_ = true;
    return StateError::QueueFull;
  }
  return StateError::None;
}

StateError HostInputCoordinator::QueueOrdinary(InputEvent event) {
  event.epoch = epoch_;
  event.firstSequence = event.lastSequence = 1;
  if (ValidateInputEvent(event) != CodecError::None)
    return StateError::InvalidValue;
  if (!CanQueue(false))
    return StateError::QueueFull;
  uint64_t sequence = 0;
  StateError allocated = AllocateSequence(&sequence);
  if (allocated != StateError::None)
    return allocated;
  event.epoch = epoch_;
  event.firstSequence = event.lastSequence = sequence;
  if (!Push(event, false))
    return StateError::QueueFull;
  return StateError::None;
}

bool HostInputCoordinator::TryCoalescePointer(const PointerValue &value,
                                              uint64_t timestampNanoseconds) {
  InputEvent *tail = QueueBack();
  if (!tail || queue_.count <= inFlightCount_ || tail->epoch != epoch_ ||
      !activeGeometry_ || !SameGeometry(tail->geometry, *activeGeometry_) ||
      !SamePointerCoalescingIdentity(*tail, value))
    return false;
  const double deltaX = tail->pointer.deltaX + value.deltaX;
  const double deltaY = tail->pointer.deltaY + value.deltaY;
  if (!std::isfinite(deltaX) || !std::isfinite(deltaY) ||
      std::abs(deltaX) > 16.0 * 1024 * 1024 ||
      std::abs(deltaY) > 16.0 * 1024 * 1024 ||
      tail->pointer.sampleCount == std::numeric_limits<uint32_t>::max())
    return false;
  uint64_t sequence = 0;
  if (AllocateSequence(&sequence) != StateError::None)
    return false;
  tail->lastSequence = sequence;
  tail->timestampNanoseconds = timestampNanoseconds;
  tail->pointer.x = value.x;
  tail->pointer.y = value.y;
  tail->pointer.deltaX = deltaX;
  tail->pointer.deltaY = deltaY;
  tail->pointer.pressure = value.pressure;
  tail->pointer.sampleCount++;
  return true;
}

bool HostInputCoordinator::TryCoalesceWheel(const WheelValue &value,
                                            uint64_t timestampNanoseconds) {
  InputEvent *tail = QueueBack();
  if (!tail || queue_.count <= inFlightCount_ || tail->epoch != epoch_ ||
      !activeGeometry_ || !SameGeometry(tail->geometry, *activeGeometry_) ||
      !SameWheelCoalescingIdentity(*tail, value))
    return false;
  const double deltaX = tail->wheel.deltaX + value.deltaX;
  const double deltaY = tail->wheel.deltaY + value.deltaY;
  if (!std::isfinite(deltaX) || !std::isfinite(deltaY) ||
      std::abs(deltaX) > 16.0 * 1024 * 1024 ||
      std::abs(deltaY) > 16.0 * 1024 * 1024 ||
      tail->wheel.sampleCount == std::numeric_limits<uint32_t>::max())
    return false;
  uint64_t sequence = 0;
  if (AllocateSequence(&sequence) != StateError::None)
    return false;
  tail->lastSequence = sequence;
  tail->timestampNanoseconds = timestampNanoseconds;
  tail->wheel.x = value.x;
  tail->wheel.y = value.y;
  tail->wheel.deltaX = deltaX;
  tail->wheel.deltaY = deltaY;
  tail->wheel.sampleCount++;
  return true;
}

StateError HostInputCoordinator::Pump(uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  if (latestObserved_ && queuedObservedRevision_ != latestObserved_->revision &&
      (!lastObservedSent_ ||
       lastObservedSent_->revision != latestObserved_->revision)) {
    InputEvent event;
    event.kind = EventKind::GeometryObserved;
    event.timestampNanoseconds = timestampNanoseconds;
    event.geometry = *latestObserved_;
    StateError queued = QueueOrdinary(event);
    if (queued == StateError::None)
      queuedObservedRevision_ = latestObserved_->revision;
    else if (queued != StateError::QueueFull)
      return queued;
  }
  if (pendingActivation_) {
    InputEvent event;
    event.kind = EventKind::GeometryActivated;
    event.timestampNanoseconds = timestampNanoseconds;
    event.geometry = *pendingActivation_;
    StateError queued = QueueOrdinary(event);
    if (queued == StateError::None) {
      activeGeometry_ = pendingActivation_;
      pendingActivation_.reset();
    } else if (queued != StateError::QueueFull) {
      return queued;
    }
  }
  if (recovering_ && activeGeometry_ && latestObserved_ &&
      SameObservedGeometry(*activeGeometry_, *latestObserved_) &&
      !pendingActivation_ && AllPhysicalInputsReleased() &&
      (latestSnapshotToken_ == 0 ||
       latestSnapshotPhysicalRevision_ != physicalRevision_)) {
    if (nextResyncToken_ == std::numeric_limits<uint64_t>::max()) {
      terminal_ = true;
      return StateError::SequenceExhausted;
    }
    InputEvent event;
    event.kind = EventKind::ResyncSnapshot;
    event.timestampNanoseconds = timestampNanoseconds;
    event.geometry = *activeGeometry_;
    event.resync = {nextResyncToken_, focused_, true, 0,
                    PressedStatePolicy::AllReleased};
    StateError queued = QueueOrdinary(event);
    if (queued == StateError::None) {
      latestSnapshotToken_ = nextResyncToken_++;
      latestSnapshotPhysicalRevision_ = physicalRevision_;
    } else if (queued != StateError::QueueFull) {
      return queued;
    }
  }
  if (pendingResyncCompleteToken_ != 0) {
    if (!AllPhysicalInputsReleased() ||
        latestSnapshotPhysicalRevision_ != physicalRevision_) {
      pendingResyncCompleteToken_ = 0;
      return StateError::PressedStateChanged;
    }
    InputEvent event;
    event.kind = EventKind::ResyncComplete;
    event.timestampNanoseconds = timestampNanoseconds;
    event.geometry = *activeGeometry_;
    event.resync.token = pendingResyncCompleteToken_;
    StateError queued = QueueOrdinary(event);
    if (queued == StateError::None) {
      pendingResyncCompleteToken_ = 0;
      recovering_ = false;
      lossEpochActive_ = false;
      live_ = true;
    } else if (queued != StateError::QueueFull) {
      return queued;
    }
  }
  return StateError::None;
}

StateError
HostInputCoordinator::ObserveGeometry(GeometryIdentity observed,
                                      uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  if (ValidateGeometry(observed, false) != CodecError::None)
    return StateError::InvalidValue;
  if (latestObserved_ && observed.revision <= latestObserved_->revision)
    return StateError::StaleGeometry;
  latestObserved_ = observed;
  if (pendingActivation_ && pendingActivation_->revision != observed.revision)
    pendingActivation_.reset();
  latestSnapshotToken_ = 0;
  latestSnapshotSentToken_ = 0;
  pendingResyncCompleteToken_ = 0;
  if (live_) {
    StateError loss =
        BeginLoss(LossReason::GeometryChanged, timestampNanoseconds);
    if (loss != StateError::None)
      return loss;
  }
  return Pump(timestampNanoseconds);
}

StateError HostInputCoordinator::ObservePointer(PointerValue value,
                                                uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  value.sampleCount = 1;
  InputEvent validation;
  validation.kind = EventKind::Pointer;
  validation.epoch = 1;
  validation.firstSequence = validation.lastSequence = 1;
  validation.geometry = ValidationGeometry();
  validation.pointer = value;
  if (ValidateInputEvent(validation) != CodecError::None)
    return StateError::InvalidValue;
  if (!focused_)
    return StateError::Suppressed;
  if (pointerButtons_ != value.buttons) {
    pointerButtons_ = value.buttons;
    MarkPhysicalStateChanged();
  }
  if (!live_ || !activeGeometry_) {
    StateError pumped = Pump(timestampNanoseconds);
    return pumped == StateError::None ? StateError::Suppressed : pumped;
  }
  InputEvent probe;
  probe.kind = EventKind::Pointer;
  probe.epoch = epoch_;
  probe.firstSequence = probe.lastSequence = 1;
  probe.timestampNanoseconds = timestampNanoseconds;
  probe.geometry = *activeGeometry_;
  probe.pointer = value;
  if (ValidateInputEvent(probe) != CodecError::None)
    return StateError::InvalidValue;
  if (value.phase == PointerPhase::Move &&
      TryCoalescePointer(value, timestampNanoseconds))
    return terminal_ ? StateError::SequenceExhausted : StateError::None;
  probe.firstSequence = probe.lastSequence = 0;
  StateError queued = QueueOrdinary(probe);
  if (queued != StateError::QueueFull)
    return queued;
  StateError loss = BeginLoss(LossReason::QueueOverflow, timestampNanoseconds);
  return loss == StateError::None ? StateError::QueueFull : loss;
}

StateError HostInputCoordinator::ObserveWheel(WheelValue value,
                                              uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  value.sampleCount = 1;
  InputEvent validation;
  validation.kind = EventKind::Wheel;
  validation.epoch = 1;
  validation.firstSequence = validation.lastSequence = 1;
  validation.geometry = ValidationGeometry();
  validation.wheel = value;
  if (ValidateInputEvent(validation) != CodecError::None)
    return StateError::InvalidValue;
  if (!focused_ || !live_ || !activeGeometry_)
    return StateError::Suppressed;
  InputEvent probe;
  probe.kind = EventKind::Wheel;
  probe.epoch = epoch_;
  probe.firstSequence = probe.lastSequence = 1;
  probe.timestampNanoseconds = timestampNanoseconds;
  probe.geometry = *activeGeometry_;
  probe.wheel = value;
  if (ValidateInputEvent(probe) != CodecError::None)
    return StateError::InvalidValue;
  if (TryCoalesceWheel(value, timestampNanoseconds))
    return terminal_ ? StateError::SequenceExhausted : StateError::None;
  probe.firstSequence = probe.lastSequence = 0;
  StateError queued = QueueOrdinary(probe);
  if (queued != StateError::QueueFull)
    return queued;
  StateError loss = BeginLoss(LossReason::QueueOverflow, timestampNanoseconds);
  return loss == StateError::None ? StateError::QueueFull : loss;
}

StateError HostInputCoordinator::ObserveKey(KeyValue value,
                                            uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  InputEvent validation;
  validation.kind = EventKind::Key;
  validation.epoch = 1;
  validation.firstSequence = validation.lastSequence = 1;
  validation.geometry = ValidationGeometry();
  validation.key = value;
  if (ValidateInputEvent(validation) != CodecError::None)
    return StateError::InvalidValue;
  if (!focused_)
    return StateError::Suppressed;
  bool wasPressed = pressedKeys_.test(value.scancode);
  bool isPressed = value.phase == KeyPhase::Down;
  if (wasPressed != isPressed) {
    pressedKeys_.set(value.scancode, isPressed);
    MarkPhysicalStateChanged();
  }
  if (!live_ || !activeGeometry_) {
    StateError pumped = Pump(timestampNanoseconds);
    return pumped == StateError::None ? StateError::Suppressed : pumped;
  }
  InputEvent event;
  event.kind = EventKind::Key;
  event.timestampNanoseconds = timestampNanoseconds;
  event.geometry = *activeGeometry_;
  event.key = value;
  StateError queued = QueueOrdinary(event);
  if (queued != StateError::QueueFull)
    return queued;
  StateError loss = BeginLoss(LossReason::QueueOverflow, timestampNanoseconds);
  return loss == StateError::None ? StateError::QueueFull : loss;
}

StateError HostInputCoordinator::ObserveFocus(bool focused,
                                              uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  if (focused_ != focused) {
    focused_ = focused;
    MarkPhysicalStateChanged();
  }
  if (!focused) {
    pointerButtons_ = 0;
    pressedKeys_.reset();
    MarkPhysicalStateChanged();
  }
  if (!live_)
    return Pump(timestampNanoseconds);
  InputEvent event;
  event.kind = EventKind::Focus;
  event.timestampNanoseconds = timestampNanoseconds;
  event.focus.focused = focused;
  StateError queued = QueueOrdinary(event);
  if (!focused) {
    StateError loss = BeginLoss(LossReason::FocusLost, timestampNanoseconds);
    if (loss != StateError::None)
      return loss;
  } else if (queued == StateError::QueueFull) {
    StateError loss =
        BeginLoss(LossReason::QueueOverflow, timestampNanoseconds);
    if (loss != StateError::None)
      return loss;
  }
  return queued;
}

StateError HostInputCoordinator::ObserveCapture(uint64_t pointerId,
                                                CaptureState state,
                                                uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  if (!focused_ || !live_ || !activeGeometry_)
    return StateError::Suppressed;
  InputEvent validation;
  validation.kind = EventKind::PointerCapture;
  validation.epoch = 1;
  validation.firstSequence = validation.lastSequence = 1;
  validation.geometry = *activeGeometry_;
  validation.capture = {pointerId, state};
  if (ValidateInputEvent(validation) != CodecError::None)
    return StateError::InvalidValue;
  InputEvent event;
  event.kind = EventKind::PointerCapture;
  event.timestampNanoseconds = timestampNanoseconds;
  event.geometry = *activeGeometry_;
  event.capture = {pointerId, state};
  StateError queued = QueueOrdinary(event);
  if (queued != StateError::QueueFull)
    return queued;
  StateError loss = BeginLoss(LossReason::QueueOverflow, timestampNanoseconds);
  return loss == StateError::None ? StateError::QueueFull : loss;
}

StateError HostInputCoordinator::ForceLoss(LossReason reason,
                                           uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  return BeginLoss(reason, timestampNanoseconds);
}

StateError
HostInputCoordinator::ReceiveCommand(const CoordinatorCommand &command,
                                     uint64_t timestampNanoseconds) {
  if (terminal_)
    return StateError::Terminal;
  std::vector<uint8_t> encoded;
  if (EncodeCoordinatorCommand(command, &encoded) != CodecError::None)
    return StateError::InvalidValue;
  if (command.session != session_)
    return StateError::StaleSession;
  if (command.epoch != epoch_)
    return StateError::StaleEpoch;
  if (command.kind == CommandKind::ActivateGeometry) {
    if (!lastObservedSent_ || !latestObserved_ ||
        latestObserved_->revision != command.geometry.revision ||
        !SameObservedGeometry(*lastObservedSent_, command.geometry))
      return StateError::StaleGeometry;
    pendingActivation_ = command.geometry;
    return Pump(timestampNanoseconds);
  }
  if (command.resyncToken != latestSnapshotToken_ ||
      command.resyncToken != latestSnapshotSentToken_ || !activeGeometry_ ||
      !latestObserved_ ||
      !SameObservedGeometry(*activeGeometry_, *latestObserved_) ||
      !SameGeometry(command.geometry, *activeGeometry_))
    return StateError::InvalidTransition;
  if (!AllPhysicalInputsReleased() ||
      latestSnapshotPhysicalRevision_ != physicalRevision_)
    return StateError::PressedStateChanged;
  pendingResyncCompleteToken_ = command.resyncToken;
  return Pump(timestampNanoseconds);
}

StateError HostInputCoordinator::PeekBatch(InputBatch *batch,
                                           size_t maximumEntries,
                                           size_t maximumBytes) {
  if (terminal_)
    return StateError::Terminal;
  if (!batch || maximumEntries == 0 ||
      maximumEntries > kMaximumInputBatchEntries ||
      maximumBytes < kInputBatchHeaderBytes + kInputRecordBytes ||
      maximumBytes > kMaximumInputBatchBytes)
    return StateError::InvalidValue;
  if (queue_.count == 0)
    return StateError::Suppressed;
  const size_t byteEntries =
      (maximumBytes - kInputBatchHeaderBytes) / kInputRecordBytes;
  const size_t count =
      inFlightCount_ == 0
          ? std::min({queue_.count, maximumEntries, byteEntries})
          : inFlightCount_;
  if (count == 0)
    return StateError::InvalidValue;
  if (count > maximumEntries || count > byteEntries)
    return StateError::InvalidValue;
  if (inFlightCount_ == 0)
    inFlightCount_ = count;
  batch->session = session_;
  batch->count = count;
  for (size_t index = 0; index < count; index++)
    batch->events[index] = *QueueAt(index);
  return StateError::None;
}

StateError HostInputCoordinator::ConfirmBatchSent(size_t count) {
  if (terminal_)
    return StateError::Terminal;
  if (count == 0 || count != inFlightCount_ || count > queue_.count)
    return StateError::InvalidValue;
  for (size_t index = 0; index < count; index++) {
    InputEvent event;
    if (!Pop(&event))
      return StateError::InvalidTransition;
    if (event.kind == EventKind::GeometryObserved) {
      lastObservedSent_ = event.geometry;
      if (queuedObservedRevision_ == event.geometry.revision)
        queuedObservedRevision_ = 0;
    } else if (event.kind == EventKind::ResyncSnapshot) {
      latestSnapshotSentToken_ = event.resync.token;
    }
  }
  inFlightCount_ = 0;
  return Pump(0);
}

BunInputCoordinator::BunInputCoordinator(uint64_t session,
                                         uint64_t initialEpoch)
    : session_(session), epoch_(initialEpoch) {
  if (session_ == 0 || epoch_ == 0)
    terminal_ = true;
}

StateError BunInputCoordinator::Fail(StateError error) {
  terminal_ = true;
  live_ = false;
  return error;
}

StateError BunInputCoordinator::AcceptEvent(const InputEvent &event) {
  if (ValidateInputEvent(event) != CodecError::None)
    return Fail(StateError::InvalidValue);
  if (event.kind == EventKind::InputLoss) {
    if (epoch_ == std::numeric_limits<uint64_t>::max() ||
        event.epoch != epoch_ + 1 || event.loss.previousEpoch != epoch_ ||
        event.firstSequence != 1 || event.lastSequence != 1)
      return Fail(StateError::StaleEpoch);
    epoch_ = event.epoch;
    lastSequence_ = 1;
    recovering_ = true;
    live_ = false;
    latestSnapshotToken_ = 0;
    acknowledgedSnapshotToken_ = 0;
    pendingCommand_.reset();
    globalCancellationPending_ = true;
    pointerCancellationRead_ = 0;
    pointerCancellationCount_ = 0;
    return StateError::None;
  }
  if (event.epoch != epoch_)
    return Fail(StateError::StaleEpoch);
  if (lastSequence_ == std::numeric_limits<uint64_t>::max() ||
      event.firstSequence != lastSequence_ + 1)
    return Fail(StateError::StaleSequence);
  lastSequence_ = event.lastSequence;
  switch (event.kind) {
  case EventKind::GeometryObserved:
    if (!recovering_ || (latestObserved_ &&
                         event.geometry.revision <= latestObserved_->revision))
      return Fail(StateError::StaleGeometry);
    latestObserved_ = event.geometry;
    activationCommandRevision_ = 0;
    latestSnapshotToken_ = 0;
    acknowledgedSnapshotToken_ = 0;
    pendingCommand_.reset();
    return StateError::None;
  case EventKind::GeometryActivated:
    if (!recovering_ || !latestObserved_ ||
        !SameObservedGeometry(*latestObserved_, event.geometry) ||
        activationCommandRevision_ != event.geometry.revision)
      return Fail(StateError::InvalidTransition);
    activeGeometry_ = event.geometry;
    return StateError::None;
  case EventKind::Pointer:
  case EventKind::Wheel:
  case EventKind::Key:
    if (!live_ || !focused_ || !activeGeometry_)
      return Fail(StateError::InvalidTransition);
    if (!SameGeometry(event.geometry, *activeGeometry_))
      return Fail(StateError::StaleGeometry);
    return StateError::None;
  case EventKind::PointerCapture:
    if (!live_ || !focused_ || !activeGeometry_)
      return Fail(StateError::InvalidTransition);
    if (!SameGeometry(event.geometry, *activeGeometry_))
      return Fail(StateError::StaleGeometry);
    if (event.capture.state == CaptureState::Lost) {
      if (pointerCancellationCount_ == pointerCancellations_.size())
        return Fail(StateError::QueueFull);
      const size_t index =
          (pointerCancellationRead_ + pointerCancellationCount_) %
          pointerCancellations_.size();
      pointerCancellations_[index] = event.capture.pointerId;
      pointerCancellationCount_++;
    }
    return StateError::None;
  case EventKind::Focus:
    focused_ = event.focus.focused;
    return StateError::None;
  case EventKind::ResyncSnapshot:
    if (!recovering_ || !activeGeometry_ ||
        !SameGeometry(event.geometry, *activeGeometry_) ||
        event.resync.token <= latestSnapshotToken_)
      return Fail(StateError::InvalidTransition);
    latestSnapshotToken_ = event.resync.token;
    focused_ = event.resync.focused;
    acknowledgedSnapshotToken_ = 0;
    if (pendingCommand_ &&
        pendingCommand_->kind == CommandKind::AcknowledgeResync)
      pendingCommand_.reset();
    return StateError::None;
  case EventKind::ResyncComplete:
    if (!recovering_ || !activeGeometry_ ||
        !SameGeometry(event.geometry, *activeGeometry_) ||
        acknowledgedSnapshotToken_ == 0 ||
        acknowledgedSnapshotToken_ != latestSnapshotToken_)
      return Fail(StateError::InvalidTransition);
    recovering_ = false;
    live_ = true;
    return StateError::None;
  case EventKind::InputLoss:
    break;
  }
  return Fail(StateError::InvalidValue);
}

StateError BunInputCoordinator::AcceptBatch(const InputBatch &batch) {
  if (terminal_)
    return StateError::Terminal;
  if (batch.session != session_)
    return Fail(StateError::StaleSession);
  if (batch.count == 0 || batch.count > kMaximumInputBatchEntries ||
      kInputBatchHeaderBytes + batch.count * kInputRecordBytes >
          kMaximumInputBatchBytes)
    return Fail(StateError::InvalidValue);
  for (size_t index = 0; index < batch.count; index++) {
    StateError accepted = AcceptEvent(batch.events[index]);
    if (accepted != StateError::None)
      return accepted;
  }
  return StateError::None;
}

StateError
BunInputCoordinator::AcknowledgeGeometryPublished(uint64_t expectedRevision,
                                                  uint64_t surfaceGeneration,
                                                  CoordinatorCommand *command) {
  if (terminal_)
    return StateError::Terminal;
  if (!command || !recovering_ || !latestObserved_ || expectedRevision == 0 ||
      latestObserved_->revision != expectedRevision || surfaceGeneration == 0 ||
      activationCommandRevision_ == latestObserved_->revision)
    return latestObserved_ && latestObserved_->revision != expectedRevision
               ? StateError::StaleGeometry
               : StateError::InvalidTransition;
  if (pendingCommand_) {
    if (pendingCommand_->kind != CommandKind::ActivateGeometry ||
        pendingCommand_->geometry.revision != latestObserved_->revision ||
        pendingCommand_->geometry.surfaceGeneration != surfaceGeneration)
      return StateError::InvalidTransition;
    *command = *pendingCommand_;
    return StateError::None;
  }
  GeometryIdentity active = *latestObserved_;
  active.surfaceGeneration = surfaceGeneration;
  *command = {CommandKind::ActivateGeometry, session_, epoch_, 0, active};
  pendingCommand_ = *command;
  return StateError::None;
}

StateError
BunInputCoordinator::AcknowledgeResyncApplied(uint64_t expectedToken,
                                               CoordinatorCommand *command) {
  if (terminal_)
    return StateError::Terminal;
  if (!command || !recovering_ || !activeGeometry_ ||
      expectedToken == 0 || latestSnapshotToken_ != expectedToken ||
      globalCancellationPending_ ||
      acknowledgedSnapshotToken_ == latestSnapshotToken_)
    return StateError::InvalidTransition;
  if (pendingCommand_) {
    if (pendingCommand_->kind != CommandKind::AcknowledgeResync ||
        pendingCommand_->resyncToken != latestSnapshotToken_ ||
        !SameGeometry(pendingCommand_->geometry, *activeGeometry_))
      return StateError::InvalidTransition;
    *command = *pendingCommand_;
    return StateError::None;
  }
  *command = {CommandKind::AcknowledgeResync, session_, epoch_,
              latestSnapshotToken_, *activeGeometry_};
  pendingCommand_ = *command;
  return StateError::None;
}

StateError
BunInputCoordinator::ConfirmCommandQueued(const CoordinatorCommand &command) {
  if (terminal_)
    return StateError::Terminal;
  if (!pendingCommand_ || !SameCommand(*pendingCommand_, command))
    return StateError::InvalidTransition;
  if (command.kind == CommandKind::ActivateGeometry)
    activationCommandRevision_ = command.geometry.revision;
  else if (command.kind == CommandKind::AcknowledgeResync)
    acknowledgedSnapshotToken_ = command.resyncToken;
  else
    return StateError::InvalidValue;
  pendingCommand_.reset();
  return StateError::None;
}

bool BunInputCoordinator::TakePointerCancellation(uint64_t *pointerId) {
  if (!pointerId || pointerCancellationCount_ == 0)
    return false;
  *pointerId = pointerCancellations_[pointerCancellationRead_];
  pointerCancellationRead_ =
      (pointerCancellationRead_ + 1) % pointerCancellations_.size();
  pointerCancellationCount_--;
  return true;
}

} // namespace yore::native::input
