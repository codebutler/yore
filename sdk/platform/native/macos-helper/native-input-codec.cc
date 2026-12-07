#include "native-input-codec.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>
#include <limits>
#include <new>

namespace yore::native::input {

namespace wire = yore::native::transport;

namespace {

constexpr uint32_t kBatchMagic = 0x504e4959;   // "YINP"
constexpr uint32_t kCommandMagic = 0x434e4959; // "YINC"
constexpr double kMaximumCoordinateMagnitude = 16.0 * 1024 * 1024;
constexpr uint32_t kMaximumPixelDimension = 16 * 1024;

bool ValidEventKind(EventKind value) {
  return value >= EventKind::GeometryObserved &&
         value <= EventKind::ResyncComplete;
}

bool ValidCommandKind(CommandKind value) {
  return value == CommandKind::ActivateGeometry ||
         value == CommandKind::AcknowledgeResync;
}

bool ValidPointerPhase(PointerPhase value) {
  return value >= PointerPhase::Move && value <= PointerPhase::Leave;
}

bool ValidPointerType(PointerType value) {
  return value >= PointerType::Mouse && value <= PointerType::Unknown;
}

bool ValidCaptureState(CaptureState value) {
  return value >= CaptureState::Unchanged && value <= CaptureState::Lost;
}

bool ValidWheelUnit(WheelUnit value) {
  return value == WheelUnit::Pixel || value == WheelUnit::Line;
}

bool ValidKeyPhase(KeyPhase value) {
  return value == KeyPhase::Down || value == KeyPhase::Up;
}

bool ValidKeyLocation(KeyLocation value) {
  return value >= KeyLocation::Standard && value <= KeyLocation::Numpad;
}

bool ValidLossReason(LossReason value) {
  return value >= LossReason::QueueOverflow &&
         value <= LossReason::SessionInterrupted;
}

bool FiniteCoordinate(double value) {
  return std::isfinite(value) && std::abs(value) <= kMaximumCoordinateMagnitude;
}

uint32_t SemanticButtonMask(uint16_t button) {
  if (button == 0)
    return 1;
  if (button == 1)
    return 4;
  if (button == 2)
    return 2;
  return 1u << button;
}

bool EmptyGeometry(const GeometryIdentity &value) {
  return value.revision == 0 && value.surfaceGeneration == 0 &&
         value.logicalWidth == 0 && value.logicalHeight == 0 &&
         value.scale == 0 && value.pixelWidth == 0 && value.pixelHeight == 0;
}

uint64_t SequenceCount(const InputEvent &value) {
  if (value.firstSequence == 0 || value.lastSequence < value.firstSequence)
    return 0;
  return value.lastSequence - value.firstSequence + 1;
}

void StoreDouble(std::span<uint8_t> output, size_t offset, double value) {
  wire::StoreU64(output, offset, std::bit_cast<uint64_t>(value));
}

double LoadDouble(std::span<const uint8_t> input, size_t offset) {
  return std::bit_cast<double>(wire::LoadU64(input, offset));
}

void StoreGeometry(std::span<uint8_t> output, size_t offset,
                   const GeometryIdentity &value) {
  wire::StoreU64(output, offset, value.revision);
  wire::StoreU64(output, offset + 8, value.surfaceGeneration);
  StoreDouble(output, offset + 16, value.logicalWidth);
  StoreDouble(output, offset + 24, value.logicalHeight);
  StoreDouble(output, offset + 32, value.scale);
  wire::StoreU32(output, offset + 40, value.pixelWidth);
  wire::StoreU32(output, offset + 44, value.pixelHeight);
}

GeometryIdentity LoadGeometry(std::span<const uint8_t> input, size_t offset) {
  return {wire::LoadU64(input, offset),     wire::LoadU64(input, offset + 8),
          LoadDouble(input, offset + 16),   LoadDouble(input, offset + 24),
          LoadDouble(input, offset + 32),   wire::LoadU32(input, offset + 40),
          wire::LoadU32(input, offset + 44)};
}

void EncodeRecord(const InputEvent &value, std::span<uint8_t> output) {
  std::fill(output.begin(), output.end(), 0);
  wire::StoreU16(output, 0, static_cast<uint16_t>(value.kind));
  wire::StoreU64(output, 8, value.epoch);
  wire::StoreU64(output, 16, value.firstSequence);
  wire::StoreU64(output, 24, value.lastSequence);
  wire::StoreU64(output, 32, value.timestampNanoseconds);
  StoreGeometry(output, 40, value.geometry);
  switch (value.kind) {
  case EventKind::Pointer:
    wire::StoreU64(output, 88, value.pointer.pointerId);
    wire::StoreU16(output, 96, static_cast<uint16_t>(value.pointer.phase));
    wire::StoreU16(output, 98,
                   static_cast<uint16_t>(value.pointer.pointerType));
    wire::StoreU16(output, 100, value.pointer.button);
    wire::StoreU16(output, 102, static_cast<uint16_t>(value.pointer.capture));
    wire::StoreU32(output, 104, value.pointer.buttons);
    wire::StoreU32(output, 108, value.pointer.modifiers);
    StoreDouble(output, 112, value.pointer.x);
    StoreDouble(output, 120, value.pointer.y);
    StoreDouble(output, 128, value.pointer.deltaX);
    StoreDouble(output, 136, value.pointer.deltaY);
    StoreDouble(output, 144, value.pointer.pressure);
    output[152] = value.pointer.primary ? 1 : 0;
    wire::StoreU32(output, 156, value.pointer.sampleCount);
    break;
  case EventKind::Wheel:
    StoreDouble(output, 88, value.wheel.x);
    StoreDouble(output, 96, value.wheel.y);
    StoreDouble(output, 104, value.wheel.deltaX);
    StoreDouble(output, 112, value.wheel.deltaY);
    wire::StoreU16(output, 120, static_cast<uint16_t>(value.wheel.unit));
    wire::StoreU32(output, 124, value.wheel.modifiers);
    wire::StoreU32(output, 128, value.wheel.sampleCount);
    output[132] = value.wheel.pinch ? 1 : 0;
    break;
  case EventKind::Key:
    wire::StoreU16(output, 88, static_cast<uint16_t>(value.key.phase));
    wire::StoreU16(output, 90, static_cast<uint16_t>(value.key.location));
    wire::StoreU32(output, 92, value.key.scancode);
    wire::StoreU32(output, 96, value.key.keycode);
    wire::StoreU16(output, 100, value.key.raw);
    wire::StoreU32(output, 104, value.key.modifiers);
    output[108] = value.key.repeat ? 1 : 0;
    break;
  case EventKind::Focus:
    output[88] = value.focus.focused ? 1 : 0;
    break;
  case EventKind::PointerCapture:
    wire::StoreU64(output, 88, value.capture.pointerId);
    wire::StoreU16(output, 96, static_cast<uint16_t>(value.capture.state));
    break;
  case EventKind::InputLoss:
    wire::StoreU16(output, 88, static_cast<uint16_t>(value.loss.reason));
    wire::StoreU64(output, 96, value.loss.previousEpoch);
    break;
  case EventKind::ResyncSnapshot:
    wire::StoreU64(output, 88, value.resync.token);
    output[96] = value.resync.focused ? 1 : 0;
    output[97] = value.resync.keyboardReleased ? 1 : 0;
    wire::StoreU16(output, 98, static_cast<uint16_t>(value.resync.policy));
    wire::StoreU32(output, 100, value.resync.pointerButtons);
    break;
  case EventKind::ResyncComplete:
    wire::StoreU64(output, 88, value.resync.token);
    break;
  case EventKind::GeometryObserved:
  case EventKind::GeometryActivated:
    break;
  }
}

CodecError DecodeRecord(std::span<const uint8_t> input, InputEvent *value) {
  if (!value || input.size() != kInputRecordBytes)
    return CodecError::WrongSize;
  InputEvent decoded;
  decoded.kind = static_cast<EventKind>(wire::LoadU16(input, 0));
  if (!ValidEventKind(decoded.kind))
    return CodecError::InvalidValue;
  decoded.epoch = wire::LoadU64(input, 8);
  decoded.firstSequence = wire::LoadU64(input, 16);
  decoded.lastSequence = wire::LoadU64(input, 24);
  decoded.timestampNanoseconds = wire::LoadU64(input, 32);
  decoded.geometry = LoadGeometry(input, 40);
  switch (decoded.kind) {
  case EventKind::Pointer:
    decoded.pointer.pointerId = wire::LoadU64(input, 88);
    decoded.pointer.phase = static_cast<PointerPhase>(wire::LoadU16(input, 96));
    decoded.pointer.pointerType =
        static_cast<PointerType>(wire::LoadU16(input, 98));
    decoded.pointer.button = wire::LoadU16(input, 100);
    decoded.pointer.capture =
        static_cast<CaptureState>(wire::LoadU16(input, 102));
    decoded.pointer.buttons = wire::LoadU32(input, 104);
    decoded.pointer.modifiers = wire::LoadU32(input, 108);
    decoded.pointer.x = LoadDouble(input, 112);
    decoded.pointer.y = LoadDouble(input, 120);
    decoded.pointer.deltaX = LoadDouble(input, 128);
    decoded.pointer.deltaY = LoadDouble(input, 136);
    decoded.pointer.pressure = LoadDouble(input, 144);
    if (input[152] > 1)
      return CodecError::InvalidValue;
    decoded.pointer.primary = input[152] != 0;
    decoded.pointer.sampleCount = wire::LoadU32(input, 156);
    break;
  case EventKind::Wheel:
    decoded.wheel.x = LoadDouble(input, 88);
    decoded.wheel.y = LoadDouble(input, 96);
    decoded.wheel.deltaX = LoadDouble(input, 104);
    decoded.wheel.deltaY = LoadDouble(input, 112);
    decoded.wheel.unit = static_cast<WheelUnit>(wire::LoadU16(input, 120));
    decoded.wheel.modifiers = wire::LoadU32(input, 124);
    decoded.wheel.sampleCount = wire::LoadU32(input, 128);
    if (input[132] > 1)
      return CodecError::InvalidValue;
    decoded.wheel.pinch = input[132] != 0;
    break;
  case EventKind::Key:
    decoded.key.phase = static_cast<KeyPhase>(wire::LoadU16(input, 88));
    decoded.key.location = static_cast<KeyLocation>(wire::LoadU16(input, 90));
    decoded.key.scancode = wire::LoadU32(input, 92);
    decoded.key.keycode = wire::LoadU32(input, 96);
    decoded.key.raw = wire::LoadU16(input, 100);
    decoded.key.modifiers = wire::LoadU32(input, 104);
    if (input[108] > 1)
      return CodecError::InvalidValue;
    decoded.key.repeat = input[108] != 0;
    break;
  case EventKind::Focus:
    if (input[88] > 1)
      return CodecError::InvalidValue;
    decoded.focus.focused = input[88] != 0;
    break;
  case EventKind::PointerCapture:
    decoded.capture.pointerId = wire::LoadU64(input, 88);
    decoded.capture.state = static_cast<CaptureState>(wire::LoadU16(input, 96));
    break;
  case EventKind::InputLoss:
    decoded.loss.reason = static_cast<LossReason>(wire::LoadU16(input, 88));
    decoded.loss.previousEpoch = wire::LoadU64(input, 96);
    break;
  case EventKind::ResyncSnapshot:
    decoded.resync.token = wire::LoadU64(input, 88);
    if (input[96] > 1 || input[97] > 1)
      return CodecError::InvalidValue;
    decoded.resync.focused = input[96] != 0;
    decoded.resync.keyboardReleased = input[97] != 0;
    decoded.resync.policy =
        static_cast<PressedStatePolicy>(wire::LoadU16(input, 98));
    decoded.resync.pointerButtons = wire::LoadU32(input, 100);
    break;
  case EventKind::ResyncComplete:
    decoded.resync.token = wire::LoadU64(input, 88);
    break;
  case EventKind::GeometryObserved:
  case EventKind::GeometryActivated:
    break;
  }
  CodecError valid = ValidateInputEvent(decoded);
  if (valid != CodecError::None)
    return valid;
  std::array<uint8_t, kInputRecordBytes> canonical{};
  EncodeRecord(decoded, canonical);
  if (!std::equal(input.begin(), input.end(), canonical.begin()))
    return CodecError::InvalidValue;
  *value = decoded;
  return CodecError::None;
}

void EncodeCommand(const CoordinatorCommand &value, std::span<uint8_t> output) {
  std::fill(output.begin(), output.end(), 0);
  wire::StoreU32(output, 0, kCommandMagic);
  wire::StoreU16(output, 4, kInputCodecVersion);
  wire::StoreU16(output, 6, static_cast<uint16_t>(value.kind));
  wire::StoreU32(output, 8, kCoordinatorCommandBytes);
  wire::StoreU64(output, 16, value.session);
  wire::StoreU64(output, 24, value.epoch);
  wire::StoreU64(output, 32, value.resyncToken);
  StoreGeometry(output, 40, value.geometry);
}

CodecError ValidateCommand(const CoordinatorCommand &value) {
  if (!ValidCommandKind(value.kind) || value.session == 0 || value.epoch == 0)
    return CodecError::InvalidValue;
  CodecError geometry = ValidateGeometry(value.geometry, true);
  if (geometry != CodecError::None)
    return geometry;
  if (value.kind == CommandKind::ActivateGeometry && value.resyncToken != 0)
    return CodecError::InvalidValue;
  if (value.kind == CommandKind::AcknowledgeResync && value.resyncToken == 0)
    return CodecError::InvalidValue;
  return CodecError::None;
}

} // namespace

const char *CodecErrorName(CodecError error) {
  switch (error) {
  case CodecError::None:
    return "none";
  case CodecError::WrongSize:
    return "wrong-size";
  case CodecError::InvalidValue:
    return "invalid-value";
  case CodecError::CapacityExceeded:
    return "capacity-exceeded";
  case CodecError::AllocationFailed:
    return "allocation-failed";
  }
  return "unknown";
}

bool SameGeometry(const GeometryIdentity &left, const GeometryIdentity &right) {
  return left.revision == right.revision &&
         left.surfaceGeneration == right.surfaceGeneration &&
         std::bit_cast<uint64_t>(left.logicalWidth) ==
             std::bit_cast<uint64_t>(right.logicalWidth) &&
         std::bit_cast<uint64_t>(left.logicalHeight) ==
             std::bit_cast<uint64_t>(right.logicalHeight) &&
         std::bit_cast<uint64_t>(left.scale) ==
             std::bit_cast<uint64_t>(right.scale) &&
         left.pixelWidth == right.pixelWidth &&
         left.pixelHeight == right.pixelHeight;
}

CodecError ValidateGeometry(const GeometryIdentity &value,
                            bool requireGeneration) {
  if (value.revision == 0 ||
      (requireGeneration ? value.surfaceGeneration == 0
                         : value.surfaceGeneration != 0) ||
      !std::isfinite(value.logicalWidth) || value.logicalWidth <= 0 ||
      value.logicalWidth > kMaximumCoordinateMagnitude ||
      !std::isfinite(value.logicalHeight) || value.logicalHeight <= 0 ||
      value.logicalHeight > kMaximumCoordinateMagnitude ||
      !std::isfinite(value.scale) || value.scale <= 0 || value.scale > 4 ||
      value.pixelWidth == 0 || value.pixelHeight == 0 ||
      value.pixelWidth > kMaximumPixelDimension ||
      value.pixelHeight > kMaximumPixelDimension)
    return CodecError::InvalidValue;
  return CodecError::None;
}

CodecError ValidateInputEvent(const InputEvent &value) {
  if (!ValidEventKind(value.kind) || value.epoch == 0 ||
      SequenceCount(value) == 0)
    return CodecError::InvalidValue;
  const uint64_t sequenceCount = SequenceCount(value);
  auto requireSingle = [&]() {
    return sequenceCount == 1 ? CodecError::None : CodecError::InvalidValue;
  };
  switch (value.kind) {
  case EventKind::GeometryObserved:
    return requireSingle() == CodecError::None
               ? ValidateGeometry(value.geometry, false)
               : CodecError::InvalidValue;
  case EventKind::GeometryActivated:
    return requireSingle() == CodecError::None
               ? ValidateGeometry(value.geometry, true)
               : CodecError::InvalidValue;
  case EventKind::ResyncComplete:
    return requireSingle() == CodecError::None && value.resync.token != 0
               ? ValidateGeometry(value.geometry, true)
               : CodecError::InvalidValue;
  case EventKind::Pointer: {
    if (ValidateGeometry(value.geometry, true) != CodecError::None ||
        !ValidPointerPhase(value.pointer.phase) ||
        !ValidPointerType(value.pointer.pointerType) ||
        !ValidCaptureState(value.pointer.capture) ||
        value.pointer.pointerId != kSingleMousePointerId ||
        value.pointer.pointerType != PointerType::Mouse ||
        (value.pointer.modifiers & ~kAllModifiers) != 0 ||
        !FiniteCoordinate(value.pointer.x) ||
        !FiniteCoordinate(value.pointer.y) ||
        !FiniteCoordinate(value.pointer.deltaX) ||
        !FiniteCoordinate(value.pointer.deltaY) ||
        !std::isfinite(value.pointer.pressure) || value.pointer.pressure < 0 ||
        value.pointer.pressure > 1 || value.pointer.sampleCount == 0 ||
        value.pointer.sampleCount != sequenceCount)
      return CodecError::InvalidValue;
    if ((value.pointer.phase == PointerPhase::Down ||
         value.pointer.phase == PointerPhase::Up) &&
        value.pointer.button >= 32)
      return CodecError::InvalidValue;
    if (value.pointer.phase == PointerPhase::Down &&
        (value.pointer.buttons & SemanticButtonMask(value.pointer.button)) == 0)
      return CodecError::InvalidValue;
    if (value.pointer.phase == PointerPhase::Up &&
        (value.pointer.buttons & SemanticButtonMask(value.pointer.button)) != 0)
      return CodecError::InvalidValue;
    if (value.pointer.phase == PointerPhase::Cancel &&
        value.pointer.buttons != 0)
      return CodecError::InvalidValue;
    if (value.pointer.phase != PointerPhase::Down &&
        value.pointer.phase != PointerPhase::Up &&
        value.pointer.button != kNoPointerButton)
      return CodecError::InvalidValue;
    if (value.pointer.phase != PointerPhase::Move && sequenceCount != 1)
      return CodecError::InvalidValue;
    return CodecError::None;
  }
  case EventKind::Wheel:
    if (ValidateGeometry(value.geometry, true) != CodecError::None ||
        !FiniteCoordinate(value.wheel.x) || !FiniteCoordinate(value.wheel.y) ||
        !FiniteCoordinate(value.wheel.deltaX) ||
        !FiniteCoordinate(value.wheel.deltaY) ||
        !ValidWheelUnit(value.wheel.unit) ||
        (value.wheel.modifiers & ~kAllModifiers) != 0 ||
        value.wheel.sampleCount == 0 ||
        value.wheel.sampleCount != sequenceCount ||
        (value.wheel.pinch &&
         (value.wheel.unit != WheelUnit::Pixel || value.wheel.deltaX != 0.0)))
      return CodecError::InvalidValue;
    return CodecError::None;
  case EventKind::Key:
    if (requireSingle() != CodecError::None ||
        ValidateGeometry(value.geometry, true) != CodecError::None ||
        !ValidKeyPhase(value.key.phase) ||
        !ValidKeyLocation(value.key.location) ||
        value.key.scancode > kMaximumNativeScancode ||
        (value.key.modifiers & ~kAllModifiers) != 0)
      return CodecError::InvalidValue;
    return CodecError::None;
  case EventKind::Focus:
    return requireSingle() == CodecError::None && EmptyGeometry(value.geometry)
               ? CodecError::None
               : CodecError::InvalidValue;
  case EventKind::PointerCapture:
    if (requireSingle() != CodecError::None ||
        ValidateGeometry(value.geometry, true) != CodecError::None ||
        value.capture.pointerId != kSingleMousePointerId ||
        !ValidCaptureState(value.capture.state) ||
        value.capture.state == CaptureState::Unchanged)
      return CodecError::InvalidValue;
    return CodecError::None;
  case EventKind::InputLoss:
    if (requireSingle() != CodecError::None || !EmptyGeometry(value.geometry) ||
        !ValidLossReason(value.loss.reason) || value.loss.previousEpoch == 0 ||
        value.loss.previousEpoch == std::numeric_limits<uint64_t>::max() ||
        value.epoch != value.loss.previousEpoch + 1)
      return CodecError::InvalidValue;
    return CodecError::None;
  case EventKind::ResyncSnapshot:
    if (requireSingle() != CodecError::None ||
        ValidateGeometry(value.geometry, true) != CodecError::None ||
        value.resync.token == 0 || !value.resync.keyboardReleased ||
        value.resync.pointerButtons != 0 ||
        value.resync.policy != PressedStatePolicy::AllReleased)
      return CodecError::InvalidValue;
    return CodecError::None;
  }
  return CodecError::InvalidValue;
}

CodecError EncodeInputBatch(const InputBatch &value,
                            std::vector<uint8_t> *bytes) {
  if (!bytes || value.session == 0 || value.count == 0 ||
      value.count > kMaximumInputBatchEntries)
    return CodecError::InvalidValue;
  const size_t size = kInputBatchHeaderBytes + value.count * kInputRecordBytes;
  if (size > kMaximumInputBatchBytes)
    return CodecError::CapacityExceeded;
  for (size_t index = 0; index < value.count; index++) {
    CodecError error = ValidateInputEvent(value.events[index]);
    if (error != CodecError::None)
      return error;
  }
  try {
    bytes->assign(size, 0);
  } catch (const std::bad_alloc &) {
    return CodecError::AllocationFailed;
  }
  wire::StoreU32(*bytes, 0, kBatchMagic);
  wire::StoreU16(*bytes, 4, kInputCodecVersion);
  wire::StoreU16(*bytes, 6, kInputRecordBytes);
  wire::StoreU16(*bytes, 8, static_cast<uint16_t>(value.count));
  wire::StoreU32(*bytes, 12, static_cast<uint32_t>(size));
  wire::StoreU64(*bytes, 16, value.session);
  for (size_t index = 0; index < value.count; index++)
    EncodeRecord(value.events[index],
                 std::span<uint8_t>(*bytes).subspan(
                     kInputBatchHeaderBytes + index * kInputRecordBytes,
                     kInputRecordBytes));
  return CodecError::None;
}

CodecError DecodeInputBatch(std::span<const uint8_t> bytes, InputBatch *value) {
  if (!value || bytes.size() < kInputBatchHeaderBytes ||
      bytes.size() > kMaximumInputBatchBytes)
    return CodecError::WrongSize;
  if (wire::LoadU32(bytes, 0) != kBatchMagic ||
      wire::LoadU16(bytes, 4) != kInputCodecVersion ||
      wire::LoadU16(bytes, 6) != kInputRecordBytes ||
      wire::LoadU16(bytes, 10) != 0)
    return CodecError::InvalidValue;
  const size_t count = wire::LoadU16(bytes, 8);
  const size_t expected = kInputBatchHeaderBytes + count * kInputRecordBytes;
  if (count == 0 || count > kMaximumInputBatchEntries ||
      expected != bytes.size() || wire::LoadU32(bytes, 12) != expected)
    return CodecError::WrongSize;
  InputBatch decoded;
  decoded.session = wire::LoadU64(bytes, 16);
  decoded.count = count;
  if (decoded.session == 0)
    return CodecError::InvalidValue;
  for (size_t index = 0; index < count; index++) {
    CodecError error = DecodeRecord(
        bytes.subspan(kInputBatchHeaderBytes + index * kInputRecordBytes,
                      kInputRecordBytes),
        &decoded.events[index]);
    if (error != CodecError::None)
      return error;
  }
  *value = decoded;
  return CodecError::None;
}

CodecError EncodeCoordinatorCommand(const CoordinatorCommand &value,
                                    std::vector<uint8_t> *bytes) {
  if (!bytes)
    return CodecError::InvalidValue;
  CodecError valid = ValidateCommand(value);
  if (valid != CodecError::None)
    return valid;
  try {
    bytes->assign(kCoordinatorCommandBytes, 0);
  } catch (const std::bad_alloc &) {
    return CodecError::AllocationFailed;
  }
  EncodeCommand(value, *bytes);
  return CodecError::None;
}

CodecError DecodeCoordinatorCommand(std::span<const uint8_t> bytes,
                                    CoordinatorCommand *value) {
  if (!value || bytes.size() != kCoordinatorCommandBytes)
    return CodecError::WrongSize;
  if (wire::LoadU32(bytes, 0) != kCommandMagic ||
      wire::LoadU16(bytes, 4) != kInputCodecVersion ||
      wire::LoadU32(bytes, 8) != kCoordinatorCommandBytes ||
      wire::LoadU32(bytes, 12) != 0)
    return CodecError::InvalidValue;
  CoordinatorCommand decoded;
  decoded.kind = static_cast<CommandKind>(wire::LoadU16(bytes, 6));
  decoded.session = wire::LoadU64(bytes, 16);
  decoded.epoch = wire::LoadU64(bytes, 24);
  decoded.resyncToken = wire::LoadU64(bytes, 32);
  decoded.geometry = LoadGeometry(bytes, 40);
  CodecError valid = ValidateCommand(decoded);
  if (valid != CodecError::None)
    return valid;
  std::array<uint8_t, kCoordinatorCommandBytes> canonical{};
  EncodeCommand(decoded, canonical);
  if (!std::equal(bytes.begin(), bytes.end(), canonical.begin()))
    return CodecError::InvalidValue;
  *value = decoded;
  return CodecError::None;
}

} // namespace yore::native::input
