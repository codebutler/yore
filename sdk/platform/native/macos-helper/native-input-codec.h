#pragma once

#include "transport-core.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace yore::native::input {

constexpr uint16_t kInputCodecVersion = 1;
constexpr uint16_t kInputRecordBytes = 192;
constexpr uint16_t kInputBatchHeaderBytes = 24;
constexpr uint32_t kCoordinatorCommandBytes = 96;
constexpr size_t kMaximumInputBatchEntries = 64;
constexpr size_t kMaximumInputBatchBytes = 16 * 1024;
constexpr uint32_t kMaximumNativeScancode = 511;
constexpr uint16_t kNoPointerButton = UINT16_MAX;
/** Slice 1 deliberately admits only SDL's normalized single mouse stream.
 * Touch/pen and multiple pointer identities require bounded per-contact state
 * before they can participate in the all-released resync assertion. */
constexpr uint64_t kSingleMousePointerId = 1;

enum class CodecError {
  None,
  WrongSize,
  InvalidValue,
  CapacityExceeded,
  AllocationFailed,
};

const char *CodecErrorName(CodecError error);

enum class EventKind : uint16_t {
  GeometryObserved = 1,
  GeometryActivated = 2,
  Pointer = 3,
  Wheel = 4,
  Key = 5,
  Focus = 6,
  PointerCapture = 7,
  InputLoss = 8,
  ResyncSnapshot = 9,
  ResyncComplete = 10,
};

enum class CommandKind : uint16_t {
  ActivateGeometry = 1,
  AcknowledgeResync = 2,
};

enum class PointerPhase : uint16_t {
  Move = 1,
  Down = 2,
  Up = 3,
  Cancel = 4,
  Enter = 5,
  Leave = 6,
};

enum class PointerType : uint16_t {
  Mouse = 1,
  Touch = 2,
  Pen = 3,
  Unknown = 4,
};

enum class CaptureState : uint16_t {
  Unchanged = 1,
  Confirmed = 2,
  Refused = 3,
  Released = 4,
  Lost = 5,
};

enum class WheelUnit : uint16_t { Pixel = 1, Line = 2 };
enum class KeyPhase : uint16_t { Down = 1, Up = 2 };
enum class KeyLocation : uint16_t {
  Standard = 0,
  Left = 1,
  Right = 2,
  Numpad = 3,
};

enum Modifier : uint32_t {
  ModifierShift = 1u << 0,
  ModifierAlt = 1u << 1,
  ModifierControl = 1u << 2,
  ModifierMeta = 1u << 3,
  ModifierCapsLock = 1u << 4,
  ModifierNumLock = 1u << 5,
  ModifierMode = 1u << 6,
  ModifierScrollLock = 1u << 7,
};
constexpr uint32_t kAllModifiers =
    ModifierShift | ModifierAlt | ModifierControl | ModifierMeta |
    ModifierCapsLock | ModifierNumLock | ModifierMode | ModifierScrollLock;

enum class LossReason : uint16_t {
  QueueOverflow = 1,
  FocusLost = 2,
  GeometryChanged = 3,
  DeviceRemoved = 4,
  SessionInterrupted = 5,
};

enum class PressedStatePolicy : uint16_t { AllReleased = 1 };

struct GeometryIdentity {
  uint64_t revision = 0;
  uint64_t surfaceGeneration = 0;
  double logicalWidth = 0;
  double logicalHeight = 0;
  double scale = 0;
  uint32_t pixelWidth = 0;
  uint32_t pixelHeight = 0;
};

struct PointerValue {
  uint64_t pointerId = 0;
  PointerPhase phase = PointerPhase::Move;
  PointerType pointerType = PointerType::Unknown;
  uint16_t button = kNoPointerButton;
  CaptureState capture = CaptureState::Unchanged;
  uint32_t buttons = 0;
  uint32_t modifiers = 0;
  double x = 0;
  double y = 0;
  double deltaX = 0;
  double deltaY = 0;
  double pressure = 0;
  bool primary = false;
  uint32_t sampleCount = 1;
};

struct WheelValue {
  double x = 0;
  double y = 0;
  double deltaX = 0;
  double deltaY = 0;
  WheelUnit unit = WheelUnit::Pixel;
  uint32_t modifiers = 0;
  uint32_t sampleCount = 1;
  bool pinch = false;
};

/** The private wire carries finite native numbers, never SDL names or assumed
 * DOM strings. The later Bun adapter must map these values through an explicit
 * table into KeyInput.key/code and must refuse values it cannot map. */
struct KeyValue {
  KeyPhase phase = KeyPhase::Down;
  KeyLocation location = KeyLocation::Standard;
  uint32_t scancode = 0;
  uint32_t keycode = 0;
  uint16_t raw = 0;
  uint32_t modifiers = 0;
  bool repeat = false;
};

struct FocusValue {
  bool focused = false;
};

struct CaptureValue {
  uint64_t pointerId = 0;
  CaptureState state = CaptureState::Unchanged;
};

struct LossValue {
  LossReason reason = LossReason::QueueOverflow;
  uint64_t previousEpoch = 0;
};

struct ResyncValue {
  uint64_t token = 0;
  bool focused = false;
  bool keyboardReleased = false;
  uint32_t pointerButtons = 0;
  PressedStatePolicy policy = PressedStatePolicy::AllReleased;
};

struct InputEvent {
  EventKind kind = EventKind::Focus;
  uint64_t epoch = 0;
  uint64_t firstSequence = 0;
  uint64_t lastSequence = 0;
  uint64_t timestampNanoseconds = 0;
  GeometryIdentity geometry;
  PointerValue pointer;
  WheelValue wheel;
  KeyValue key;
  FocusValue focus;
  CaptureValue capture;
  LossValue loss;
  ResyncValue resync;
};

struct InputBatch {
  uint64_t session = 0;
  size_t count = 0;
  std::array<InputEvent, kMaximumInputBatchEntries> events;
};

struct CoordinatorCommand {
  CommandKind kind = CommandKind::ActivateGeometry;
  uint64_t session = 0;
  uint64_t epoch = 0;
  uint64_t resyncToken = 0;
  GeometryIdentity geometry;
};

CodecError ValidateGeometry(const GeometryIdentity &value,
                            bool requireGeneration);
CodecError ValidateInputEvent(const InputEvent &value);
CodecError EncodeInputBatch(const InputBatch &value,
                            std::vector<uint8_t> *bytes);
CodecError DecodeInputBatch(std::span<const uint8_t> bytes, InputBatch *value);
CodecError EncodeCoordinatorCommand(const CoordinatorCommand &value,
                                    std::vector<uint8_t> *bytes);
CodecError DecodeCoordinatorCommand(std::span<const uint8_t> bytes,
                                    CoordinatorCommand *value);

bool SameGeometry(const GeometryIdentity &left, const GeometryIdentity &right);

} // namespace yore::native::input
