#include "phase2-presentation.h"

#include <utility>

namespace yore::native::phase2::helper {

bool PatternPresentationBridge::QueueMain(MainCommand value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopping_ || main_.count == kCapacity) {
    overflowed_ = overflowed_ || main_.count == kCapacity;
    return false;
  }
  main_.values[main_.write] = std::move(value);
  main_.write = (main_.write + 1) % kCapacity;
  main_.count++;
  return true;
}

bool PatternPresentationBridge::TakeMain(MainCommand *value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!value || main_.count == 0)
    return false;
  *value = std::move(main_.values[main_.read]);
  main_.values[main_.read] = {};
  main_.read = (main_.read + 1) % kCapacity;
  main_.count--;
  return true;
}

bool PatternPresentationBridge::PeekMainKind(MainCommandKind *kind) const {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!kind || main_.count == 0)
    return false;
  *kind = main_.values[main_.read].kind;
  return true;
}

bool PatternPresentationBridge::QueueSupervisor(SurfaceEvent value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopping_ || supervisor_.count == kCapacity) {
    overflowed_ = overflowed_ || supervisor_.count == kCapacity;
    return false;
  }
  supervisor_.values[supervisor_.write] = std::move(value);
  supervisor_.write = (supervisor_.write + 1) % kCapacity;
  supervisor_.count++;
  return true;
}

bool PatternPresentationBridge::TakeSupervisor(SurfaceEvent *value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!value || supervisor_.count == 0)
    return false;
  *value = std::move(supervisor_.values[supervisor_.read]);
  supervisor_.values[supervisor_.read] = {};
  supervisor_.read = (supervisor_.read + 1) % kCapacity;
  supervisor_.count--;
  return true;
}

bool PatternPresentationBridge::QueueInput(
    input::integration::RawValue value) {
  return input_.TryPush(value);
}

bool PatternPresentationBridge::TakeInput(
    input::integration::RawValue *value) {
  return input_.TryPop(value);
}

bool PatternPresentationBridge::inputOverflowed() const {
  return input_.overflowed();
}

bool PatternPresentationBridge::RequestInputFixture(uint64_t token) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopping_ || inputFixtureRequested_)
    return false;
  inputFixtureRequested_ = true;
  inputFixtureToken_ = token;
  return true;
}

bool PatternPresentationBridge::TakeInputFixtureRequest(uint64_t *token) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (!token || !inputFixtureRequested_)
    return false;
  *token = inputFixtureToken_;
  inputFixtureRequested_ = false;
  inputFixtureToken_ = 0;
  return true;
}

void PatternPresentationBridge::RequestStop(PresentationStopReason reason) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopReason_ != PresentationStopReason::None ||
      reason == PresentationStopReason::None)
    return;
  stopReason_ = reason;
}

bool PatternPresentationBridge::StopRequested(
    PresentationStopReason *reason) const {
  std::lock_guard<std::mutex> lock(mutex_);
  if (stopReason_ == PresentationStopReason::None)
    return false;
  if (reason)
    *reason = stopReason_;
  return true;
}

void PatternPresentationBridge::MarkStopping() {
  std::lock_guard<std::mutex> lock(mutex_);
  stopping_ = true;
}

bool PatternPresentationBridge::stopping() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return stopping_;
}

bool PatternPresentationBridge::overflowed() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return overflowed_;
}

} // namespace yore::native::phase2::helper
