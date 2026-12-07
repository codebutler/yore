#include "native-input-codec.h"
#include "native-input-integration.h"
#include "native-input-sdl.h"
#include "native-input-state.h"

#include <SDL3/SDL_events.h>
#include <SDL3/SDL_keyboard.h>
#include <SDL3/SDL_mouse.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <span>
#include <vector>

namespace input = yore::native::input;

namespace {

size_t assertions = 0;
const char *currentTest = "startup";

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr, "native input assertion failed in %s at line %d: %s\n",
               currentTest, line, expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                  \
  } while (false)

input::GeometryIdentity Geometry(uint64_t revision, uint64_t generation = 0) {
  return {revision, generation, 640, 480, 2, 1280, 960};
}

input::PointerValue
Move(uint64_t pointerId, double x, double y, double deltaX, double deltaY,
     input::CaptureState capture = input::CaptureState::Unchanged) {
  input::PointerValue value;
  value.pointerId = pointerId;
  value.phase = input::PointerPhase::Move;
  value.pointerType = input::PointerType::Mouse;
  value.button = input::kNoPointerButton;
  value.capture = capture;
  value.x = x;
  value.y = y;
  value.deltaX = deltaX;
  value.deltaY = deltaY;
  value.primary = true;
  return value;
}

input::PointerValue Button(input::PointerPhase phase, uint32_t buttons) {
  input::PointerValue value = Move(1, 10, 10, 0, 0);
  value.phase = phase;
  value.button = 0;
  value.buttons = buttons;
  return value;
}

input::KeyValue Key(input::KeyPhase phase, uint32_t scancode) {
  return {phase,    input::KeyLocation::Standard,
          scancode, static_cast<uint32_t>('a' + (scancode % 26)),
          0,        0,
          false};
}

input::InputBatch Peek(input::HostInputCoordinator *host,
                       size_t maximumEntries = input::kMaximumInputBatchEntries,
                       size_t maximumBytes = input::kMaximumInputBatchBytes) {
  input::InputBatch batch;
  EXPECT(host->PeekBatch(&batch, maximumEntries, maximumBytes) ==
         input::StateError::None);
  return batch;
}

void TransferOne(input::HostInputCoordinator *host,
                 input::BunInputCoordinator *bun) {
  input::InputBatch batch = Peek(host);
  std::vector<uint8_t> encoded;
  EXPECT(input::EncodeInputBatch(batch, &encoded) == input::CodecError::None);
  input::InputBatch decoded;
  EXPECT(input::DecodeInputBatch(encoded, &decoded) == input::CodecError::None);
  EXPECT(bun->AcceptBatch(decoded) == input::StateError::None);
  EXPECT(host->ConfirmBatchSent(batch.count) == input::StateError::None);
}

void Transfer(input::HostInputCoordinator *host,
              input::BunInputCoordinator *bun) {
  while (host->queuedEntries() != 0)
    TransferOne(host, bun);
}

void RoundTripCommand(const input::CoordinatorCommand &command,
                      input::CoordinatorCommand *decoded) {
  std::vector<uint8_t> bytes;
  EXPECT(input::EncodeCoordinatorCommand(command, &bytes) ==
         input::CodecError::None);
  EXPECT(input::DecodeCoordinatorCommand(bytes, decoded) ==
         input::CodecError::None);
}

bool SameEncodedCommand(const input::CoordinatorCommand &left,
                        const input::CoordinatorCommand &right) {
  std::vector<uint8_t> leftBytes;
  std::vector<uint8_t> rightBytes;
  return input::EncodeCoordinatorCommand(left, &leftBytes) ==
             input::CodecError::None &&
         input::EncodeCoordinatorCommand(right, &rightBytes) ==
             input::CodecError::None &&
         leftBytes == rightBytes;
}

void ActivateAndResync(input::HostInputCoordinator *host,
                       input::BunInputCoordinator *bun, uint64_t revision,
                       uint64_t generation) {
  EXPECT(host->ObserveFocus(true, revision * 100 - 1) ==
         input::StateError::None);
  EXPECT(host->ObserveGeometry(Geometry(revision), revision * 100) ==
         input::StateError::None);
  Transfer(host, bun);
  input::CoordinatorCommand activation;
  EXPECT(bun->AcknowledgeGeometryPublished(revision, generation, &activation) ==
         input::StateError::None);
  input::CoordinatorCommand decodedActivation;
  RoundTripCommand(activation, &decodedActivation);
  EXPECT(bun->ConfirmCommandQueued(decodedActivation) ==
         input::StateError::None);
  EXPECT(host->ReceiveCommand(decodedActivation, revision * 100 + 1) ==
         input::StateError::None);
  EXPECT(!host->live());
  Transfer(host, bun);
  input::CoordinatorCommand resync;
  EXPECT(bun->AcknowledgeResyncApplied(bun->latestSnapshotToken() + 1,
                                       &resync) ==
         input::StateError::InvalidTransition);
  EXPECT(bun->AcknowledgeResyncApplied(bun->latestSnapshotToken(), &resync) ==
         input::StateError::None);
  input::CoordinatorCommand decodedResync;
  RoundTripCommand(resync, &decodedResync);
  EXPECT(bun->ConfirmCommandQueued(decodedResync) == input::StateError::None);
  EXPECT(host->ReceiveCommand(decodedResync, revision * 100 + 2) ==
         input::StateError::None);
  input::InputBatch completion = Peek(host);
  EXPECT(completion.count == 1);
  EXPECT(completion.events[0].kind == input::EventKind::ResyncComplete);
  EXPECT(completion.events[0].resync.token == decodedResync.resyncToken);
  std::vector<uint8_t> completionBytes;
  EXPECT(input::EncodeInputBatch(completion, &completionBytes) ==
         input::CodecError::None);
  input::InputBatch decodedCompletion;
  EXPECT(input::DecodeInputBatch(completionBytes, &decodedCompletion) ==
         input::CodecError::None);
  EXPECT(decodedCompletion.events[0].resync.token ==
         decodedResync.resyncToken);
  Transfer(host, bun);
  EXPECT(host->live());
  EXPECT(bun->live());
  EXPECT(host->activeGeometry()->surfaceGeneration == generation);
  EXPECT(bun->activeGeometry()->surfaceGeneration == generation);
}

void TestSdlNormalization() {
  static_assert(SDL_BUTTON_LEFT == 1);
  static_assert(SDL_BUTTON_MIDDLE == 2);
  static_assert(SDL_BUTTON_RIGHT == 3);
  static_assert(SDL_SCANCODE_COUNT - 1 == input::kMaximumNativeScancode);
  static_assert(sizeof(SDL_Keycode) == sizeof(uint32_t));
  uint16_t button = input::kNoPointerButton;
  EXPECT(input::NormalizeSdlMouseButton(SDL_BUTTON_LEFT, &button) &&
         button == 0);
  EXPECT(input::NormalizeSdlMouseButton(SDL_BUTTON_MIDDLE, &button) &&
         button == 1);
  EXPECT(input::NormalizeSdlMouseButton(SDL_BUTTON_RIGHT, &button) &&
         button == 2);
  EXPECT(input::NormalizeSdlMouseButton(SDL_BUTTON_X1, &button) && button == 3);
  EXPECT(!input::NormalizeSdlMouseButton(0, &button));

  uint32_t buttons = 0;
  EXPECT(input::NormalizeSdlMouseButtons(
      SDL_BUTTON_LMASK | SDL_BUTTON_MMASK | SDL_BUTTON_RMASK, &buttons));
  EXPECT(buttons == (1u | 2u | 4u));
  EXPECT(input::NormalizeSdlMouseButtons(SDL_BUTTON_X1MASK | SDL_BUTTON_X2MASK,
                                         &buttons));
  EXPECT(buttons == (8u | 16u));

  uint32_t modifiers = 0;
  EXPECT(input::NormalizeSdlModifiers(
      static_cast<SDL_Keymod>(SDL_KMOD_LSHIFT | SDL_KMOD_RALT | SDL_KMOD_LCTRL |
                              SDL_KMOD_RGUI | SDL_KMOD_CAPS),
      &modifiers));
  EXPECT(modifiers ==
         (input::ModifierShift | input::ModifierAlt | input::ModifierControl |
          input::ModifierMeta | input::ModifierCapsLock));
  // These numeric boundaries are pinned to SDL 3.4.16. Exhaust the entire
  // admitted range so holes between keypad runs cannot silently become
  // numpad again when the helper or tests are refactored.
  static_assert(SDL_SCANCODE_KP_DIVIDE == 84);
  static_assert(SDL_SCANCODE_KP_PERIOD == 99);
  static_assert(SDL_SCANCODE_KP_EQUALS == 103);
  static_assert(SDL_SCANCODE_KP_COMMA == 133);
  static_assert(SDL_SCANCODE_KP_EQUALSAS400 == 134);
  static_assert(SDL_SCANCODE_KP_00 == 176);
  static_assert(SDL_SCANCODE_KP_HEXADECIMAL == 221);
  static_assert(SDL_SCANCODE_LCTRL == 224);
  static_assert(SDL_SCANCODE_RGUI == 231);
  for (int value = 0; value < SDL_SCANCODE_COUNT; value++) {
    const SDL_Scancode scancode = static_cast<SDL_Scancode>(value);
    input::KeyLocation expected = input::KeyLocation::Standard;
    if (value >= SDL_SCANCODE_LCTRL && value <= SDL_SCANCODE_LGUI)
      expected = input::KeyLocation::Left;
    else if (value >= SDL_SCANCODE_RCTRL && value <= SDL_SCANCODE_RGUI)
      expected = input::KeyLocation::Right;
    else if ((value >= SDL_SCANCODE_KP_DIVIDE &&
              value <= SDL_SCANCODE_KP_PERIOD) ||
             value == SDL_SCANCODE_KP_EQUALS ||
             (value >= SDL_SCANCODE_KP_COMMA &&
              value <= SDL_SCANCODE_KP_EQUALSAS400) ||
             (value >= SDL_SCANCODE_KP_00 &&
              value <= SDL_SCANCODE_KP_HEXADECIMAL))
      expected = input::KeyLocation::Numpad;
    EXPECT(input::SdlKeyLocation(scancode) == expected);
  }

  // The complete committed TypeScript mapper support set must agree with the
  // native mechanical location. The mapper separately rejects values outside
  // this finite vocabulary as physical-code unsupported.
  for (int value = SDL_SCANCODE_A; value <= SDL_SCANCODE_BACKSLASH; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Standard);
  for (int value = SDL_SCANCODE_SEMICOLON;
       value <= SDL_SCANCODE_NUMLOCKCLEAR; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_NONUSBACKSLASH) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_APPLICATION) ==
         input::KeyLocation::Standard);
  for (int value = SDL_SCANCODE_F13; value <= SDL_SCANCODE_F24; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Standard);
  for (int value = SDL_SCANCODE_KP_DIVIDE;
       value <= SDL_SCANCODE_KP_PERIOD; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Numpad);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_KP_EQUALS) ==
         input::KeyLocation::Numpad);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_KP_COMMA) ==
         input::KeyLocation::Numpad);
  for (int value = SDL_SCANCODE_LCTRL; value <= SDL_SCANCODE_LGUI; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Left);
  for (int value = SDL_SCANCODE_RCTRL; value <= SDL_SCANCODE_RGUI; value++)
    EXPECT(input::SdlKeyLocation(static_cast<SDL_Scancode>(value)) ==
           input::KeyLocation::Right);

  // NumLock is explicitly Standard for compatibility. F13 and the intervening
  // unsupported editing/international holes are no longer false numpad keys.
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_NUMLOCKCLEAR) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_APPLICATION) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_F13) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_EXECUTE) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_INTERNATIONAL1) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_LANG1) ==
         input::KeyLocation::Standard);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_EXSEL) ==
         input::KeyLocation::Standard);
  // KP_EQUALSAS400 and KP_00 are correctly located but remain beyond the
  // TypeScript mapper's finite supported physical-key boundary.
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_KP_EQUALSAS400) ==
         input::KeyLocation::Numpad);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_KP_00) ==
         input::KeyLocation::Numpad);
  EXPECT(input::SdlKeyLocation(SDL_SCANCODE_KP_HEXADECIMAL) ==
         input::KeyLocation::Numpad);

  double x = 0;
  double y = 0;
  EXPECT(input::NormalizeSdlWheel(SDL_MOUSEWHEEL_NORMAL, 2.5, -3, &x, &y));
  EXPECT(x == 2.5 && y == -3);
  EXPECT(input::NormalizeSdlWheel(SDL_MOUSEWHEEL_FLIPPED, 2.5, -3, &x, &y));
  EXPECT(x == -2.5 && y == 3);

  double pinchDeltaY = 0;
  EXPECT(input::NormalizeSdlPinch(1.25, &pinchDeltaY));
  EXPECT(std::abs(pinchDeltaY - (-100.0 * std::log(1.25))) < 1e-12);
  EXPECT(input::NormalizeSdlPinch(0.8, &pinchDeltaY));
  EXPECT(std::abs(pinchDeltaY - (-100.0 * std::log(0.8))) < 1e-12);
  EXPECT(input::NormalizeSdlPinch(1.0, &pinchDeltaY));
  EXPECT(pinchDeltaY == 0.0 && !std::signbit(pinchDeltaY));
  EXPECT(!input::NormalizeSdlPinch(0.0, &pinchDeltaY));
  EXPECT(!input::NormalizeSdlPinch(-1.0, &pinchDeltaY));
  EXPECT(!input::NormalizeSdlPinch(std::numeric_limits<double>::quiet_NaN(),
                                  &pinchDeltaY));
  EXPECT(!input::NormalizeSdlPinch(std::numeric_limits<double>::infinity(),
                                  &pinchDeltaY));
}

void TestCodecBoundsAndCanonicalEncoding() {
  input::InputBatch batch;
  batch.session = 9;
  batch.count = 1;
  input::InputEvent &event = batch.events[0];
  event.kind = input::EventKind::Pointer;
  event.epoch = 2;
  event.firstSequence = 10;
  event.lastSequence = 12;
  event.timestampNanoseconds = 1234;
  event.geometry = Geometry(3, 7);
  event.pointer = Move(1, 40, 50, 6, -3);
  event.pointer.sampleCount = 3;
  std::vector<uint8_t> bytes;
  EXPECT(input::EncodeInputBatch(batch, &bytes) == input::CodecError::None);
  EXPECT(bytes.size() ==
         input::kInputBatchHeaderBytes + input::kInputRecordBytes);
  input::InputBatch decoded;
  EXPECT(input::DecodeInputBatch(bytes, &decoded) == input::CodecError::None);
  EXPECT(decoded.session == 9 && decoded.count == 1);
  EXPECT(decoded.events[0].pointer.x == 40);
  EXPECT(decoded.events[0].pointer.deltaX == 6);
  EXPECT(decoded.events[0].pointer.sampleCount == 3);
  EXPECT(decoded.events[0].firstSequence == 10 &&
         decoded.events[0].lastSequence == 12);

  event.pointer.pointerId = 2;
  EXPECT(input::EncodeInputBatch(batch, &bytes) ==
         input::CodecError::InvalidValue);
  event.pointer.pointerId = input::kSingleMousePointerId;
  event.pointer.pointerType = input::PointerType::Touch;
  EXPECT(input::EncodeInputBatch(batch, &bytes) ==
         input::CodecError::InvalidValue);
  event.pointer.pointerType = input::PointerType::Mouse;
  EXPECT(input::EncodeInputBatch(batch, &bytes) == input::CodecError::None);

  bytes.back() = 1;
  EXPECT(input::DecodeInputBatch(bytes, &decoded) ==
         input::CodecError::InvalidValue);
  bytes.back() = 0;
  yore::native::transport::StoreU32(bytes, 12,
                                    static_cast<uint32_t>(bytes.size() + 1));
  EXPECT(input::DecodeInputBatch(bytes, &decoded) ==
         input::CodecError::WrongSize);

  batch.count = input::kMaximumInputBatchEntries;
  for (size_t index = 0; index < batch.count; index++) {
    input::InputEvent &focus = batch.events[index];
    focus = {};
    focus.kind = input::EventKind::Focus;
    focus.epoch = 1;
    focus.firstSequence = focus.lastSequence = index + 1;
    focus.focus.focused = index % 2 == 0;
  }
  EXPECT(input::EncodeInputBatch(batch, &bytes) == input::CodecError::None);
  EXPECT(bytes.size() <= input::kMaximumInputBatchBytes);
  batch.count = input::kMaximumInputBatchEntries + 1;
  EXPECT(input::EncodeInputBatch(batch, &bytes) ==
         input::CodecError::InvalidValue);

  input::CoordinatorCommand activation{input::CommandKind::ActivateGeometry, 9,
                                       2, 0, Geometry(3, 7)};
  input::CoordinatorCommand command;
  RoundTripCommand(activation, &command);
  EXPECT(command.kind == input::CommandKind::ActivateGeometry);
  EXPECT(command.geometry.surfaceGeneration == 7);
  activation.resyncToken = 1;
  EXPECT(input::EncodeCoordinatorCommand(activation, &bytes) ==
         input::CodecError::InvalidValue);

  batch = {};
  batch.session = 10;
  batch.count = 1;
  input::InputEvent &pinch = batch.events[0];
  pinch.kind = input::EventKind::Wheel;
  pinch.epoch = 2;
  pinch.firstSequence = pinch.lastSequence = 1;
  pinch.timestampNanoseconds = 5000;
  pinch.geometry = Geometry(3, 7);
  pinch.wheel = {50, 60, 0.0, -22.314355131420977, input::WheelUnit::Pixel,
                 input::ModifierMeta, 1, true};
  EXPECT(input::EncodeInputBatch(batch, &bytes) == input::CodecError::None);
  EXPECT(bytes[input::kInputBatchHeaderBytes + 132] == 1);
  EXPECT(input::DecodeInputBatch(bytes, &decoded) == input::CodecError::None);
  EXPECT(decoded.events[0].wheel.pinch);
  EXPECT(decoded.events[0].wheel.unit == input::WheelUnit::Pixel);
  EXPECT(decoded.events[0].wheel.modifiers == input::ModifierMeta);

  bytes[input::kInputBatchHeaderBytes + 132] = 2;
  EXPECT(input::DecodeInputBatch(bytes, &decoded) ==
         input::CodecError::InvalidValue);

  pinch.wheel.pinch = false;
  EXPECT(input::EncodeInputBatch(batch, &bytes) == input::CodecError::None);
  EXPECT(bytes[input::kInputBatchHeaderBytes + 132] == 0);
  EXPECT(input::DecodeInputBatch(bytes, &decoded) == input::CodecError::None);
  EXPECT(!decoded.events[0].wheel.pinch);

  pinch.wheel.pinch = true;
  pinch.wheel.unit = input::WheelUnit::Line;
  EXPECT(input::EncodeInputBatch(batch, &bytes) ==
         input::CodecError::InvalidValue);
  pinch.wheel.unit = input::WheelUnit::Pixel;
  pinch.wheel.deltaX = 1.0;
  EXPECT(input::EncodeInputBatch(batch, &bytes) ==
         input::CodecError::InvalidValue);
}

void TestIngressAndTransportEnvelope() {
  input::integration::NativeInputIngress ingress;
  input::integration::RawValue raw;
  raw.kind = input::integration::RawKind::Focus;
  for (size_t index = 0;
       index < input::integration::NativeInputIngress::kCapacity; index++) {
    raw.timestampNanoseconds = index + 1;
    raw.focused = index % 2 == 0;
    EXPECT(ingress.TryPush(raw));
  }
  EXPECT(ingress.size() == input::integration::NativeInputIngress::kCapacity);
  EXPECT(input::integration::NativeInputIngress::kMaximumBytes ==
         input::integration::NativeInputIngress::kCapacity *
             sizeof(input::integration::RawValue));
  EXPECT(!ingress.TryPush(raw));
  EXPECT(ingress.overflowed());
  for (size_t index = 0;
       index < input::integration::NativeInputIngress::kCapacity; index++) {
    input::integration::RawValue observed;
    EXPECT(ingress.TryPop(&observed));
    EXPECT(observed.timestampNanoseconds == index + 1);
    EXPECT(observed.focused == (index % 2 == 0));
  }
  EXPECT(ingress.size() == 0);
  EXPECT(!ingress.TryPush(raw));

  input::InputBatch batch;
  batch.session = 91;
  batch.count = 1;
  batch.events[0].kind = input::EventKind::GeometryObserved;
  batch.events[0].epoch = 1;
  batch.events[0].firstSequence = batch.events[0].lastSequence = 1;
  batch.events[0].geometry = Geometry(1);
  std::array<uint8_t, input::integration::kTransportBatchPayloadBytes> payload;
  EXPECT(input::integration::EncodeTransportBatch(batch, &payload) ==
         input::CodecError::None);
  input::InputBatch decoded;
  EXPECT(input::integration::DecodeTransportBatch(payload, &decoded) ==
         input::CodecError::None);
  EXPECT(decoded.session == batch.session && decoded.count == 1);
  EXPECT(decoded.events[0].geometry.revision == 1);

  const size_t encodedBytes = yore::native::transport::LoadU32(payload, 0);
  EXPECT(encodedBytes <= input::integration::kMaximumEncodedBatchBytes);
  payload[4 + encodedBytes] = 1;
  EXPECT(input::integration::DecodeTransportBatch(payload, &decoded) ==
         input::CodecError::InvalidValue);
  payload[4 + encodedBytes] = 0;

  yore::native::transport::Header header{
      yore::native::transport::Phase2PatternPolicy().version(),
      input::integration::kInputBatchMessageKind,
      0,
      static_cast<uint32_t>(payload.size()),
      1,
      1,
      1,
  };
  yore::native::transport::Error transportError =
      yore::native::transport::Error::IoError;
  std::vector<uint8_t> envelope = yore::native::transport::EncodeEnvelope(
      yore::native::transport::Phase2PatternPolicy(), header, payload,
      &transportError);
  EXPECT(transportError == yore::native::transport::Error::None);
  EXPECT(envelope.size() ==
         yore::native::transport::kHeaderBytes + payload.size());
}

void TestActivationBarrierAndCoalescing() {
  input::HostInputCoordinator host(101);
  input::BunInputCoordinator bun(101);
  EXPECT(host.ObserveFocus(true, 1) == input::StateError::None);
  EXPECT(host.ObservePointer(Move(1, 1, 1, 1, 1), 2) ==
         input::StateError::Suppressed);
  ActivateAndResync(&host, &bun, 1, 11);

  EXPECT(host.ObservePointer(Move(1, 10, 10, 1, 2), 10) ==
         input::StateError::None);
  EXPECT(host.ObservePointer(Move(1, 14, 18, 4, 8), 11) ==
         input::StateError::None);
  EXPECT(host.ObservePointer(Move(1, 20, 30, 6, 12), 12) ==
         input::StateError::None);
  input::InputBatch batch = Peek(&host);
  EXPECT(batch.count == 1);
  EXPECT(batch.events[0].pointer.sampleCount == 3);
  EXPECT(batch.events[0].lastSequence - batch.events[0].firstSequence == 2);
  EXPECT(batch.events[0].pointer.x == 20 && batch.events[0].pointer.y == 30);
  EXPECT(batch.events[0].pointer.deltaX == 11 &&
         batch.events[0].pointer.deltaY == 22);
  EXPECT(host.inFlightEntries() == 1);
  EXPECT(host.ObservePointer(Move(1, 21, 31, 1, 1), 13) ==
         input::StateError::None);
  input::InputBatch retry = Peek(&host);
  EXPECT(retry.count == 1);
  EXPECT(retry.events[0].pointer.sampleCount == 3);
  EXPECT(retry.events[0].pointer.x == 20);
  EXPECT(host.ConfirmBatchSent(2) == input::StateError::InvalidValue);
  EXPECT(host.inFlightEntries() == 1);
  TransferOne(&host, &bun);

  EXPECT(host.ObserveCapture(1, input::CaptureState::Confirmed, 14) ==
         input::StateError::None);
  EXPECT(host.ObservePointer(Move(1, 22, 32, 1, 1), 15) ==
         input::StateError::None);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Down, SDL_SCANCODE_A), 16) ==
         input::StateError::None);
  input::WheelValue wheel;
  wheel.x = 21;
  wheel.y = 31;
  wheel.deltaY = 1;
  EXPECT(host.ObserveWheel(wheel, 17) == input::StateError::None);
  wheel.x = 22;
  wheel.deltaY = 2;
  EXPECT(host.ObserveWheel(wheel, 18) == input::StateError::None);
  batch = Peek(&host);
  EXPECT(batch.count == 5);
  EXPECT(batch.events[1].kind == input::EventKind::PointerCapture);
  EXPECT(batch.events[2].kind == input::EventKind::Pointer);
  EXPECT(batch.events[3].kind == input::EventKind::Key);
  EXPECT(batch.events[4].kind == input::EventKind::Wheel);
  EXPECT(batch.events[4].wheel.sampleCount == 2);
  EXPECT(batch.events[4].wheel.deltaY == 3);
  Transfer(&host, &bun);
  EXPECT(bun.live());

  input::WheelValue pinch1{30, 40, 0.0, -10.0, input::WheelUnit::Pixel,
                           input::ModifierShift, 1, true};
  input::WheelValue pinch2{30, 40, 0.0, -12.0, input::WheelUnit::Pixel,
                           input::ModifierShift, 1, true};
  input::WheelValue pixelScroll{30, 40, 0.0, 5.0, input::WheelUnit::Pixel,
                                input::ModifierShift, 1, false};
  EXPECT(host.ObserveWheel(pinch1, 19) == input::StateError::None);
  EXPECT(host.ObserveWheel(pinch2, 20) == input::StateError::None);
  EXPECT(host.ObserveWheel(pixelScroll, 21) == input::StateError::None);
  batch = Peek(&host);
  EXPECT(batch.count == 2);
  EXPECT(batch.events[0].kind == input::EventKind::Wheel);
  EXPECT(batch.events[0].wheel.pinch);
  EXPECT(batch.events[0].wheel.sampleCount == 2);
  EXPECT(batch.events[0].wheel.deltaY == -22.0);
  EXPECT(batch.events[1].kind == input::EventKind::Wheel);
  EXPECT(!batch.events[1].wheel.pinch);
  EXPECT(batch.events[1].wheel.sampleCount == 1);
  EXPECT(batch.events[1].wheel.deltaY == 5.0);
  Transfer(&host, &bun);

  EXPECT(host.ObserveCapture(1, input::CaptureState::Lost, 19) ==
         input::StateError::None);
  EXPECT(host.live() && !host.recovering());
  EXPECT(host.ObservePointer(Move(1, 30, 30, 1, 1), 20) ==
         input::StateError::None);
  batch = Peek(&host);
  EXPECT(batch.count == 2);
  EXPECT(batch.events[0].kind == input::EventKind::PointerCapture);
  EXPECT(batch.events[0].capture.pointerId == 1);
  EXPECT(batch.events[1].pointer.pointerId == 1);
  TransferOne(&host, &bun);
  EXPECT(!bun.globalCancellationPending());
  EXPECT(bun.live());
  EXPECT(bun.pendingPointerCancellations() == 1);
  uint64_t cancelledPointer = 0;
  EXPECT(bun.TakePointerCancellation(&cancelledPointer));
  EXPECT(cancelledPointer == 1);
  EXPECT(!bun.TakePointerCancellation(&cancelledPointer));
}

void TestBoundedLossAndExplicitResync() {
  input::CoordinatorLimits limits;
  limits.maximumEntries = 4;
  limits.maximumBytes =
      input::kInputBatchHeaderBytes + 4 * input::kInputRecordBytes;
  input::HostInputCoordinator host(202, limits);
  input::BunInputCoordinator bun(202);
  EXPECT(host.ObserveFocus(true, 1) == input::StateError::None);
  ActivateAndResync(&host, &bun, 1, 21);

  EXPECT(host.ObserveKey(Key(input::KeyPhase::Down, 4), 10) ==
         input::StateError::None);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Down, 5), 11) ==
         input::StateError::None);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Up, 4), 12) ==
         input::StateError::None);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Up, 5), 13) ==
         input::StateError::QueueFull);
  EXPECT(host.queuedEntries() == 4);
  input::InputBatch queued = Peek(&host);
  EXPECT(queued.events[3].kind == input::EventKind::InputLoss);
  EXPECT(queued.events[3].firstSequence == 1);
  EXPECT(queued.events[3].epoch == 2);
  EXPECT(queued.events[3].loss.previousEpoch == 1);
  TransferOne(&host, &bun);
  EXPECT(bun.globalCancellationPending());
  EXPECT(!bun.live() && host.recovering());

  // The all-released snapshot is explicit and cannot complete without Bun's
  // acknowledgement after semantic cancellation has been applied.
  input::InputBatch snapshot = Peek(&host);
  EXPECT(snapshot.count == 1);
  EXPECT(snapshot.events[0].kind == input::EventKind::ResyncSnapshot);
  EXPECT(snapshot.events[0].resync.keyboardReleased);
  EXPECT(snapshot.events[0].resync.pointerButtons == 0);
  EXPECT(snapshot.events[0].resync.policy ==
         input::PressedStatePolicy::AllReleased);
  Transfer(&host, &bun);
  input::CoordinatorCommand command;
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &command) ==
         input::StateError::InvalidTransition);
  bun.ConfirmGlobalCancellationApplied();
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &command) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(command) == input::StateError::None);
  EXPECT(host.ReceiveCommand(command, 20) == input::StateError::None);
  EXPECT(host.live());
  EXPECT(!bun.live());
  Transfer(&host, &bun);
  EXPECT(bun.live());
}

void TestGeometryReactivationAndStaleRejection() {
  input::HostInputCoordinator host(303);
  input::BunInputCoordinator bun(303);
  ActivateAndResync(&host, &bun, 1, 31);
  EXPECT(host.ObserveGeometry(Geometry(2), 20) == input::StateError::None);
  EXPECT(!host.live());
  EXPECT(host.ObservePointer(Move(1, 5, 5, 1, 1), 21) ==
         input::StateError::Suppressed);
  Transfer(&host, &bun);
  EXPECT(bun.globalCancellationPending());
  bun.ConfirmGlobalCancellationApplied();
  EXPECT(host.queuedEntries() == 0);

  input::CoordinatorCommand stale{input::CommandKind::ActivateGeometry, 303, 2,
                                  0, Geometry(1, 32)};
  EXPECT(host.ReceiveCommand(stale, 22) == input::StateError::StaleGeometry);
  input::CoordinatorCommand activation;
  EXPECT(bun.AcknowledgeGeometryPublished(2, 32, &activation) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(activation) == input::StateError::None);
  EXPECT(host.ReceiveCommand(activation, 23) == input::StateError::None);
  // A newer resize may arrive after the old activation barrier was queued but
  // before it was sent. The old snapshot must become unacknowledgeable.
  EXPECT(host.ObserveGeometry(Geometry(3), 24) == input::StateError::None);
  Transfer(&host, &bun);
  input::CoordinatorCommand resync;
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &resync) ==
         input::StateError::InvalidTransition);
  EXPECT(bun.AcknowledgeGeometryPublished(3, 33, &activation) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(activation) == input::StateError::None);
  EXPECT(host.ReceiveCommand(activation, 25) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &resync) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(resync) == input::StateError::None);
  EXPECT(host.ReceiveCommand(resync, 26) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(host.activeGeometry()->revision == 3);
  EXPECT(host.activeGeometry()->surfaceGeneration == 33);
  EXPECT(host.ObservePointer(Move(1, 8, 9, 1, 1), 27) ==
         input::StateError::None);
  input::InputBatch batch = Peek(&host);
  EXPECT(batch.events[0].geometry.revision == 3);
  EXPECT(batch.events[0].geometry.surfaceGeneration == 33);
  Transfer(&host, &bun);
}

void TestPressedStateGatesResync() {
  input::HostInputCoordinator host(350);
  input::BunInputCoordinator bun(350);
  ActivateAndResync(&host, &bun, 1, 35);
  EXPECT(host.ObservePointer(Button(input::PointerPhase::Down, 1), 10) ==
         input::StateError::None);
  EXPECT(host.ForceLoss(input::LossReason::SessionInterrupted, 11) ==
         input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(host.queuedEntries() == 0);
  EXPECT(host.recovering());
  EXPECT(bun.globalCancellationPending());
  EXPECT(host.ObservePointer(Button(input::PointerPhase::Up, 0), 12) ==
         input::StateError::Suppressed);
  input::InputBatch snapshot = Peek(&host);
  EXPECT(snapshot.count == 1);
  EXPECT(snapshot.events[0].kind == input::EventKind::ResyncSnapshot);
  EXPECT(snapshot.events[0].resync.pointerButtons == 0);
  Transfer(&host, &bun);
  bun.ConfirmGlobalCancellationApplied();
  input::CoordinatorCommand command;
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &command) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(command) == input::StateError::None);
  EXPECT(host.ReceiveCommand(command, 13) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(host.live() && bun.live());
}

void TestFocusLossVersusCaptureLoss() {
  input::HostInputCoordinator host(404);
  input::BunInputCoordinator bun(404);
  ActivateAndResync(&host, &bun, 1, 41);
  EXPECT(host.ObserveCapture(1, input::CaptureState::Lost, 10) ==
         input::StateError::None);
  EXPECT(host.live());
  Transfer(&host, &bun);
  EXPECT(!bun.globalCancellationPending());

  EXPECT(host.ObserveFocus(false, 11) == input::StateError::None);
  EXPECT(!host.live() && host.recovering());
  input::InputBatch batch = Peek(&host);
  EXPECT(batch.count >= 2);
  EXPECT(batch.events[0].kind == input::EventKind::Focus);
  EXPECT(batch.events[1].kind == input::EventKind::InputLoss);
  Transfer(&host, &bun);
  EXPECT(bun.globalCancellationPending());
}

void TestCommandRetryAndCancellation() {
  input::HostInputCoordinator host(450);
  input::BunInputCoordinator bun(450);
  EXPECT(host.ObserveFocus(true, 1) == input::StateError::None);
  EXPECT(host.ObserveGeometry(Geometry(1), 2) == input::StateError::None);
  Transfer(&host, &bun);

  input::CoordinatorCommand activationOne;
  input::CoordinatorCommand activationRetry;
  EXPECT(bun.AcknowledgeGeometryPublished(1, 51, &activationOne) ==
         input::StateError::None);
  // A nonblocking outbound queue rejection leaves the command owned here;
  // retry returns the exact same bytes and cannot silently advance state.
  EXPECT(bun.AcknowledgeGeometryPublished(1, 51, &activationRetry) ==
         input::StateError::None);
  EXPECT(SameEncodedCommand(activationOne, activationRetry));
  EXPECT(bun.AcknowledgeGeometryPublished(1, 52, &activationRetry) ==
         input::StateError::InvalidTransition);

  // A newer observed geometry cancels the unsent activation. Confirming the
  // old transport item cannot activate its identity.
  EXPECT(host.ObserveGeometry(Geometry(2), 3) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(bun.ConfirmCommandQueued(activationOne) ==
         input::StateError::InvalidTransition);
  EXPECT(bun.AcknowledgeGeometryPublished(1, 52, &activationRetry) ==
         input::StateError::StaleGeometry);
  EXPECT(bun.AcknowledgeGeometryPublished(2, 52, &activationRetry) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(activationRetry) == input::StateError::None);
  EXPECT(host.ReceiveCommand(activationRetry, 4) == input::StateError::None);
  Transfer(&host, &bun);

  input::CoordinatorCommand resyncOne;
  input::CoordinatorCommand resyncRetry;
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &resyncOne) ==
         input::StateError::None);
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(),
                                      &resyncRetry) ==
         input::StateError::None);
  EXPECT(SameEncodedCommand(resyncOne, resyncRetry));

  // A physical-state change invalidates the helper snapshot. Once its newer
  // replacement arrives, Bun also cancels the unsent acknowledgement.
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Down, SDL_SCANCODE_B), 5) ==
         input::StateError::Suppressed);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Up, SDL_SCANCODE_B), 6) ==
         input::StateError::Suppressed);
  Transfer(&host, &bun);
  EXPECT(bun.ConfirmCommandQueued(resyncOne) ==
         input::StateError::InvalidTransition);
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(),
                                      &resyncRetry) ==
         input::StateError::None);
  EXPECT(!SameEncodedCommand(resyncOne, resyncRetry));
  EXPECT(bun.ConfirmCommandQueued(resyncRetry) == input::StateError::None);
  EXPECT(host.ReceiveCommand(resyncRetry, 7) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(host.live() && bun.live());
}

void TestUnfocusedSynchronizedStateSuppressesInput() {
  input::HostInputCoordinator host(475);
  input::BunInputCoordinator bun(475);
  EXPECT(host.ObserveGeometry(Geometry(1), 1) == input::StateError::None);
  Transfer(&host, &bun);
  input::CoordinatorCommand command;
  EXPECT(bun.AcknowledgeGeometryPublished(1, 71, &command) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(command) == input::StateError::None);
  EXPECT(host.ReceiveCommand(command, 2) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(bun.AcknowledgeResyncApplied(bun.latestSnapshotToken(), &command) ==
         input::StateError::None);
  EXPECT(bun.ConfirmCommandQueued(command) == input::StateError::None);
  EXPECT(host.ReceiveCommand(command, 3) == input::StateError::None);
  Transfer(&host, &bun);
  EXPECT(host.live() && bun.live());

  input::WheelValue wheel;
  wheel.deltaY = 1;
  EXPECT(host.ObservePointer(Move(1, 1, 1, 1, 1), 4) ==
         input::StateError::Suppressed);
  EXPECT(host.ObserveWheel(wheel, 5) == input::StateError::Suppressed);
  EXPECT(host.ObserveKey(Key(input::KeyPhase::Down, SDL_SCANCODE_A), 6) ==
         input::StateError::Suppressed);
  EXPECT(host.ObserveCapture(1, input::CaptureState::Confirmed, 7) ==
         input::StateError::Suppressed);
  EXPECT(host.queuedEntries() == 0);

  input::PointerValue foreign = Button(input::PointerPhase::Down, 1);
  foreign.pointerId = 2;
  EXPECT(host.ObservePointer(foreign, 8) == input::StateError::InvalidValue);
  foreign.pointerId = input::kSingleMousePointerId;
  foreign.pointerType = input::PointerType::Touch;
  EXPECT(host.ObservePointer(foreign, 9) == input::StateError::InvalidValue);

  // A hostile peer cannot bypass helper suppression with a correctly
  // sequenced background event.
  input::InputBatch batch;
  batch.session = 475;
  batch.count = 1;
  batch.events[0].kind = input::EventKind::Pointer;
  batch.events[0].epoch = bun.epoch();
  batch.events[0].firstSequence = batch.events[0].lastSequence =
      bun.lastSequence() + 1;
  batch.events[0].geometry = *bun.activeGeometry();
  batch.events[0].pointer = Move(1, 1, 1, 0, 0);
  EXPECT(bun.AcceptBatch(batch) == input::StateError::InvalidTransition);
  EXPECT(bun.terminal());

  // The single-pointer restriction is also enforced before host capture
  // state could change once the window becomes focused.
  EXPECT(host.ObserveFocus(true, 10) == input::StateError::None);
  EXPECT(host.ObserveCapture(2, input::CaptureState::Confirmed, 11) ==
         input::StateError::InvalidValue);
}

void TestExhaustionAndReceiverPoisoning() {
  input::CoordinatorLimits sequenceLimits;
  sequenceLimits.initialSequence = std::numeric_limits<uint64_t>::max();
  input::HostInputCoordinator sequenceHost(501, sequenceLimits);
  EXPECT(sequenceHost.ObserveGeometry(Geometry(1), 1) ==
         input::StateError::SequenceExhausted);
  EXPECT(sequenceHost.terminal());

  input::CoordinatorLimits epochLimits;
  epochLimits.initialEpoch = std::numeric_limits<uint64_t>::max();
  input::HostInputCoordinator epochHost(502, epochLimits);
  EXPECT(epochHost.ForceLoss(input::LossReason::SessionInterrupted, 1) ==
         input::StateError::EpochExhausted);
  EXPECT(epochHost.terminal());

  input::BunInputCoordinator bun(503);
  input::InputBatch batch;
  batch.session = 503;
  batch.count = 1;
  batch.events[0].kind = input::EventKind::GeometryObserved;
  batch.events[0].epoch = 1;
  batch.events[0].firstSequence = batch.events[0].lastSequence = 2;
  batch.events[0].geometry = Geometry(1);
  EXPECT(bun.AcceptBatch(batch) == input::StateError::StaleSequence);
  EXPECT(bun.terminal());
  EXPECT(bun.AcceptBatch(batch) == input::StateError::Terminal);
}

void TestGeometryActivationAdmission() {
  input::integration::GeometryActivationCandidate candidate{
      7, 7, 7, 3, 3, true, true, true};
  EXPECT(input::integration::CanActivateGeometry(candidate));

  candidate.observationsEnabled = false;
  EXPECT(!input::integration::CanActivateGeometry(candidate));
  candidate.observationsEnabled = true;

  // Retirement keeps a mapping alive temporarily but closes activation.
  candidate.producerActive = false;
  EXPECT(!input::integration::CanActivateGeometry(candidate));
  candidate.producerActive = true;

  // A newer equal-size geometry is still a distinct identity. Width/height
  // are absent by design; revision and generation alone reject the old one.
  candidate.highestOfferedGeneration = 4;
  EXPECT(!input::integration::CanActivateGeometry(candidate));
  candidate.surfaceGeneration = 4;
  candidate.offerRevision = 8;
  candidate.observedRevision = 8;
  EXPECT(!input::integration::CanActivateGeometry(candidate));
  candidate.expectedRevision = 8;
  EXPECT(input::integration::CanActivateGeometry(candidate));

  candidate.surfaceAccepted = false;
  EXPECT(!input::integration::CanActivateGeometry(candidate));
}

} // namespace

int main() {
  currentTest = "sdl-normalization";
  TestSdlNormalization();
  currentTest = "codec-bounds";
  TestCodecBoundsAndCanonicalEncoding();
  currentTest = "activation-coalescing";
  TestActivationBarrierAndCoalescing();
  currentTest = "ingress-transport-envelope";
  TestIngressAndTransportEnvelope();
  currentTest = "loss-resync";
  TestBoundedLossAndExplicitResync();
  currentTest = "geometry-reactivation";
  TestGeometryReactivationAndStaleRejection();
  currentTest = "pressed-state-resync";
  TestPressedStateGatesResync();
  currentTest = "focus-capture";
  TestFocusLossVersusCaptureLoss();
  currentTest = "command-retry-cancellation";
  TestCommandRetryAndCancellation();
  currentTest = "unfocused-suppression";
  TestUnfocusedSynchronizedStateSuppressesInput();
  currentTest = "exhaustion";
  TestExhaustionAndReceiverPoisoning();
  currentTest = "geometry-activation-admission";
  TestGeometryActivationAdmission();
  std::printf("{\"status\":\"pass\",\"assertions\":%zu,"
              "\"classification\":\"private-native-input-codec-state\","
              "\"evidence\":[\"synthetic-coordinator-transaction\","
              "\"pre-coordinator-ingress-overflow-terminal\","
              "\"immutable-batch-queue-retry\","
              "\"late-geometry-command-cancellation\","
              "\"equal-size-new-revision-rejects-old-activation\","
              "\"retiring-generation-rejects-activation\"]}\n",
              assertions);
  return 0;
}
