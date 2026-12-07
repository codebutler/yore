#include "phase2-pattern-addon.h"

#include "desktop-catalog-checkpoint.h"
#include "native-input-integration.h"
#include "native-input-state.h"
#include "phase2-pattern.h"
#include "phase2-state.h"
#include "protocol.h"
#include "transport-core.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <new>
#include <string>
#include <variant>
#include <vector>

#include <fcntl.h>
#include <pthread.h>
#include <sys/socket.h>
#include <unistd.h>

namespace yore::native::phase2::addon {

namespace wire = yore::native::transport;
namespace acceptance = yore::native::phase2::helper::acceptance;

namespace {

constexpr uint16_t kHello = 1;
constexpr uint16_t kHelloAck = 2;
constexpr uint16_t kHeartbeat = 3;
constexpr uint16_t kShutdownRequest = 4;
constexpr uint16_t kShutdownAck = 5;
constexpr size_t kCommitQueueCapacity = 8;
constexpr size_t kLifecycleQueueCapacity = 8;

using Clock = std::chrono::steady_clock;

enum class CommitFaultMode {
  None,
  ResultAllocationBeforeLease,
  ResponsePropertyAfterPublish,
};

struct ProducerPool {
  explicit ProducerPool(PatternPool value)
      : pool(std::move(value)), producer(pool.offer().surfaceGeneration) {}
  PatternPool pool;
  ProducerGeneration producer;
  bool accepted = false;
  uint64_t lastAcceptedFrameSequence = 0;
  bool retireReadyPending = false;
  bool surfaceReleasedPending = false;
};

struct RejectedProducer {
  explicit RejectedProducer(uint64_t generation) : producer(generation) {}
  ProducerGeneration producer;
  bool retireReadyPending = false;
  bool surfaceReleasedPending = false;
};

struct PatternTransportState {
  explicit PatternTransportState(bool catalogFixture)
      : catalogFixtureMode(catalogFixture),
        policy(catalogFixture ? wire::Phase2CatalogFixturePolicy()
                              : wire::Phase2PatternPolicy()),
        reader(policy), writes(policy) {}

  int descriptor = -1;
  bool disposed = false;
  bool eof = false;
  bool eofReported = false;
  bool writeClosed = false;
  bool helloReceived = false;
  bool helloAckSent = false;
  bool cleanupRegistered = false;
  bool cleanupRan = false;
  bool commitFaultConsumed = false;
  CommitFaultMode commitFault = CommitFaultMode::None;
  uint64_t session = 0;
  uint64_t transportGeneration = 0;
  uint64_t nextSequence = 1;
  uint64_t lastInboundSequence = 0;
  uint64_t helperPid = 0;
  uint64_t highestSurfaceGeneration = 0;
  uint64_t fixtureIdleGeneration = 0;
  bool fixtureIdleBegun = false;
  bool fixtureInvalidationDelivered = false;
  bool inputObservationsEnabled = false;
  bool catalogFixtureMode = false;
  uint64_t mappedBytes = 0;
  std::array<uint8_t, 16> nonce{};
  const wire::Policy &policy;
  wire::ExactSocketReader reader;
  wire::BoundedWriteQueue writes;
  BoundedCommitQueue commits{kCommitQueueCapacity};
  BoundedProducerLifecycleQueue lifecycle{kLifecycleQueueCapacity};
  std::map<uint64_t, std::unique_ptr<ProducerPool>> pools;
  std::map<uint64_t, std::unique_ptr<RejectedProducer>> rejectedPools;
  std::unique_ptr<input::BunInputCoordinator> inputCoordinator;
  acceptance::CatalogFixtureCheckpointOutbox checkpointOutbox;
};

void Throw(napi_env env, const char *code, const std::string &message) {
  napi_throw_error(env, code, message.c_str());
}

bool Check(napi_env env, napi_status status, const char *message) {
  if (status == napi_ok)
    return true;
  Throw(env, "ERR_NATIVE_PATTERN_NAPI", message);
  return false;
}

napi_value Undefined(napi_env env) {
  napi_value value;
  return Check(env, napi_get_undefined(env, &value),
               "Could not allocate undefined")
             ? value
             : nullptr;
}

bool SetString(napi_env env, napi_value object, const char *name,
               const char *value) {
  napi_value text;
  return Check(env,
               napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &text),
               "Could not allocate string") &&
         Check(env, napi_set_named_property(env, object, name, text),
               "Could not set string property");
}

bool SetBool(napi_env env, napi_value object, const char *name, bool value) {
  napi_value boolean;
  return Check(env, napi_get_boolean(env, value, &boolean),
               "Could not allocate boolean") &&
         Check(env, napi_set_named_property(env, object, name, boolean),
               "Could not set boolean property");
}

bool SetNumber(napi_env env, napi_value object, const char *name,
               double value) {
  napi_value number;
  return Check(env, napi_create_double(env, value, &number),
               "Could not allocate number") &&
         Check(env, napi_set_named_property(env, object, name, number),
               "Could not set number property");
}

bool SetBigInt(napi_env env, napi_value object, const char *name,
               uint64_t value) {
  napi_value integer;
  return Check(env, napi_create_bigint_uint64(env, value, &integer),
               "Could not allocate bigint") &&
         Check(env, napi_set_named_property(env, object, name, integer),
               "Could not set bigint property");
}

bool ReadBigInt(napi_env env, napi_value value, uint64_t *result) {
  bool lossless = false;
  return napi_get_value_bigint_uint64(env, value, result, &lossless) ==
             napi_ok &&
         lossless;
}

bool ReadUint32(napi_env env, napi_value value, uint32_t *result) {
  napi_valuetype type = napi_undefined;
  double number = 0;
  if (!result || napi_typeof(env, value, &type) != napi_ok ||
      type != napi_number ||
      napi_get_value_double(env, value, &number) != napi_ok ||
      !std::isfinite(number) || std::floor(number) != number || number < 0 ||
      number > UINT32_MAX)
    return false;
  *result = static_cast<uint32_t>(number);
  return true;
}

bool ReadExclusiveUint8Array(napi_env env, napi_value value,
                             const uint8_t **data, size_t *length) {
  bool typed = false;
  if (!data || !length || napi_is_typedarray(env, value, &typed) != napi_ok ||
      !typed)
    return false;
  napi_typedarray_type elementType = napi_int8_array;
  size_t elementCount = 0;
  void *typedData = nullptr;
  napi_value backing;
  size_t byteOffset = 0;
  if (napi_get_typedarray_info(env, value, &elementType, &elementCount,
                               &typedData, &backing, &byteOffset) != napi_ok ||
      elementType != napi_uint8_array || elementCount == 0)
    return false;
  // SharedArrayBuffer is intentionally rejected: N-API does not classify it
  // as an ArrayBuffer, and another JS thread could otherwise mutate the bytes
  // while the native synchronous copy is in progress.
  bool arrayBuffer = false;
  bool detached = false;
  void *backingData = nullptr;
  size_t backingLength = 0;
  if (napi_is_arraybuffer(env, backing, &arrayBuffer) != napi_ok ||
      !arrayBuffer ||
      napi_is_detached_arraybuffer(env, backing, &detached) != napi_ok ||
      detached ||
      napi_get_arraybuffer_info(env, backing, &backingData, &backingLength) !=
          napi_ok ||
      byteOffset > backingLength || elementCount > backingLength - byteOffset)
    return false;
  if (!backingData)
    return false;
  const auto *expected = static_cast<const uint8_t *>(backingData) + byteOffset;
  if (typedData != expected)
    return false;
  *data = expected;
  *length = elementCount;
  return true;
}

PatternTransportState *Unwrap(napi_env env, napi_callback_info info,
                              size_t capacity = 0,
                              napi_value *arguments = nullptr,
                              size_t *count = nullptr) {
  size_t argumentCount = capacity;
  napi_value receiver;
  if (!Check(env,
             napi_get_cb_info(env, info, &argumentCount, arguments, &receiver,
                              nullptr),
             "Could not read pattern transport call"))
    return nullptr;
  PatternTransportState *state = nullptr;
  if (!Check(env, napi_unwrap(env, receiver, reinterpret_cast<void **>(&state)),
             "Could not unwrap pattern transport"))
    return nullptr;
  if (count)
    *count = argumentCount;
  if (state->disposed) {
    Throw(env, "ERR_NATIVE_PATTERN_DISPOSED", "Pattern transport is disposed");
    return nullptr;
  }
  return state;
}

void CloseState(PatternTransportState *state) {
  if (!state || state->disposed)
    return;
  state->disposed = true;
  state->pools.clear();
  state->rejectedPools.clear();
  state->inputCoordinator.reset();
  state->mappedBytes = 0;
  if (state->descriptor >= 0)
    close(state->descriptor);
  state->descriptor = -1;
}

void EnvironmentCleanup(void *data) {
  auto *state = static_cast<PatternTransportState *>(data);
  state->cleanupRan = true;
  CloseState(state);
}

void FinalizeTransport(napi_env env, void *data, void *) {
  auto *state = static_cast<PatternTransportState *>(data);
  CloseState(state);
  if (state->cleanupRegistered && !state->cleanupRan)
    napi_remove_env_cleanup_hook(env, EnvironmentCleanup, state);
  delete state;
}

napi_value Poison(napi_env env, PatternTransportState *state, const char *code,
                  const std::string &message) {
  CloseState(state);
  Throw(env, code, message);
  return nullptr;
}

bool ValidateInbound(PatternTransportState *state, const wire::Header &header) {
  if (header.session != state->session ||
      header.generation != state->transportGeneration ||
      header.sequence <= state->lastInboundSequence)
    return false;
  state->lastInboundSequence = header.sequence;
  return true;
}

wire::Error TryEnqueue(PatternTransportState *state, uint16_t kind,
                       std::span<const uint8_t> payload,
                       std::vector<wire::OwnedDescriptor> descriptors = {}) {
  wire::Header header{state->policy.version(),
                      kind,
                      0,
                      static_cast<uint32_t>(payload.size()),
                      state->session,
                      state->transportGeneration,
                      state->nextSequence};
  wire::Error error = wire::Error::IoError;
  std::vector<uint8_t> encoded;
  try {
    encoded = wire::EncodeEnvelope(state->policy, header, payload, &error);
  } catch (const std::bad_alloc &) {
    return wire::Error::QueueLimit;
  }
  if (error != wire::Error::None)
    return error;
  wire::OutboundEnvelope outbound{std::move(encoded), std::move(descriptors)};
  error = state->writes.TryEnqueue(&outbound);
  if (error == wire::Error::None)
    state->nextSequence++;
  return error;
}

bool FlushOrPoison(napi_env env, PatternTransportState *state) {
  if (state->writeClosed)
    return true;
  wire::FlushResult result = state->writes.Flush(state->descriptor);
  if (result == wire::FlushResult::Drained ||
      result == wire::FlushResult::WouldBlock)
    return true;
  if (result == wire::FlushResult::PeerClosed) {
    // A failed write does not establish inbound EOF. Keep the descriptor and
    // reader alive so Poll can drain any final frames and observe read-side
    // EOF. This is especially important when the helper dies after receiving
    // HelloAck but before the child has flushed a queued heartbeat.
    state->writeClosed = true;
    return true;
  }
  Poison(env, state, "ERR_NATIVE_PATTERN_IO",
         "Could not flush native pattern transport");
  return false;
}

bool DrainPending(napi_env env, PatternTransportState *state) {
  while (const FrameCommit *commit = state->commits.Front()) {
    CodecError codec = CodecError::None;
    std::vector<uint8_t> payload;
    try {
      payload = EncodeFrameCommit(*commit, &codec);
    } catch (const std::bad_alloc &) {
      codec = CodecError::CapacityExceeded;
    }
    if (codec != CodecError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_CODEC",
                    CodecErrorName(codec)) != nullptr;
    wire::Error queued = TryEnqueue(
        state, static_cast<uint16_t>(MessageKind::FrameCommit), payload);
    if (queued == wire::Error::QueueLimit)
      break;
    if (queued == wire::Error::PeerClosed) {
      state->writeClosed = true;
      Throw(env, "ERR_NATIVE_PATTERN_WRITE_CLOSED",
            "Native pattern write side closed before read EOF");
      return false;
    }
    if (queued != wire::Error::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    wire::ErrorName(queued)) != nullptr;
    if (!state->commits.ConfirmFrontEnqueued())
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Could not confirm queued frame commit") != nullptr;
  }

  for (auto &[generation, value] : state->pools) {
    if (!value->retireReadyPending)
      continue;
    StateError queued =
        value->producer.QueueRetireReady(state->commits, &state->lifecycle);
    if (queued == StateError::None)
      value->retireReadyPending = false;
    else if (queued != StateError::QueueFull)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    StateErrorName(queued)) != nullptr;
    (void)generation;
  }

  for (auto &[generation, value] : state->rejectedPools) {
    if (!value->retireReadyPending)
      continue;
    StateError queued =
        value->producer.QueueRetireReady(state->commits, &state->lifecycle);
    if (queued == StateError::None)
      value->retireReadyPending = false;
    else if (queued != StateError::QueueFull)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    StateErrorName(queued)) != nullptr;
    (void)generation;
  }

  for (auto &[generation, value] : state->pools) {
    if (!value->surfaceReleasedPending)
      continue;
    StateError queued =
        value->producer.QueueSurfaceReleasedAfterUnmap(&state->lifecycle);
    if (queued == StateError::None)
      value->surfaceReleasedPending = false;
    else if (queued != StateError::QueueFull)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    StateErrorName(queued)) != nullptr;
    (void)generation;
  }

  for (auto &[generation, value] : state->rejectedPools) {
    if (!value->surfaceReleasedPending)
      continue;
    StateError queued =
        value->producer.QueueSurfaceReleasedAfterUnmap(&state->lifecycle);
    if (queued == StateError::None)
      value->surfaceReleasedPending = false;
    else if (queued != StateError::QueueFull)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    StateErrorName(queued)) != nullptr;
    (void)generation;
  }

  while (const ProducerLifecycle *lifecycle = state->lifecycle.Front()) {
    uint64_t generation = 0;
    uint16_t kind = 0;
    CodecError codec = CodecError::None;
    std::vector<uint8_t> payload;
    try {
      if (const auto *ready = std::get_if<RetireValue>(lifecycle)) {
        generation = ready->surfaceGeneration;
        kind = static_cast<uint16_t>(MessageKind::RetireReady);
        payload = EncodeRetireValue(*ready, &codec);
      } else {
        const auto &released = std::get<SurfaceReleasedValue>(*lifecycle);
        generation = released.generation;
        kind = static_cast<uint16_t>(MessageKind::SurfaceReleased);
        payload = EncodeGeneration(generation, &codec);
      }
    } catch (const std::bad_alloc &) {
      codec = CodecError::CapacityExceeded;
    }
    if (codec != CodecError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_CODEC",
                    CodecErrorName(codec)) != nullptr;
    wire::Error queued = TryEnqueue(state, kind, payload);
    if (queued == wire::Error::QueueLimit)
      break;
    if (queued == wire::Error::PeerClosed) {
      state->writeClosed = true;
      Throw(env, "ERR_NATIVE_PATTERN_WRITE_CLOSED",
            "Native pattern write side closed before read EOF");
      return false;
    }
    if (queued != wire::Error::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    wire::ErrorName(queued)) != nullptr;
    auto found = state->pools.find(generation);
    auto rejected = state->rejectedPools.find(generation);
    ProducerGeneration *producer =
        found != state->pools.end()
            ? &found->second->producer
            : (rejected != state->rejectedPools.end()
                   ? &rejected->second->producer
                   : nullptr);
    if (!producer ||
        producer->ConfirmLifecycleEnqueued(&state->lifecycle) !=
            StateError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Could not confirm queued lifecycle value") != nullptr;
    if (found != state->pools.end() && producer->released())
      state->pools.erase(found);
    else if (rejected != state->rejectedPools.end() && producer->released())
      state->rejectedPools.erase(rejected);
  }
  return FlushOrPoison(env, state);
}

bool AppendEvent(napi_env env, napi_value events, uint32_t *index,
                 const char *type, napi_value *event) {
  if (!Check(env, napi_create_object(env, event), "Could not allocate event") ||
      !SetString(env, *event, "type", type))
    return false;
  return Check(env, napi_set_element(env, events, (*index)++, *event),
               "Could not append event");
}

bool EmitGeometry(napi_env env, napi_value value,
                  const input::GeometryIdentity &geometry) {
  return SetBigInt(env, value, "revision", geometry.revision) &&
         SetBigInt(env, value, "surfaceGeneration",
                   geometry.surfaceGeneration) &&
         SetNumber(env, value, "logicalWidth", geometry.logicalWidth) &&
         SetNumber(env, value, "logicalHeight", geometry.logicalHeight) &&
         SetNumber(env, value, "scale", geometry.scale) &&
         SetNumber(env, value, "pixelWidth", geometry.pixelWidth) &&
         SetNumber(env, value, "pixelHeight", geometry.pixelHeight);
}

bool EmitInputValue(napi_env env, napi_value value,
                    const input::InputEvent &event) {
  if (!SetNumber(env, value, "kind", static_cast<uint16_t>(event.kind)) ||
      !SetBigInt(env, value, "epoch", event.epoch) ||
      !SetBigInt(env, value, "firstSequence", event.firstSequence) ||
      !SetBigInt(env, value, "lastSequence", event.lastSequence) ||
      !SetBigInt(env, value, "timestampNanoseconds",
                 event.timestampNanoseconds))
    return false;
  switch (event.kind) {
  case input::EventKind::GeometryObserved:
  case input::EventKind::GeometryActivated:
    return EmitGeometry(env, value, event.geometry);
  case input::EventKind::Pointer:
    return SetBigInt(env, value, "pointerId", event.pointer.pointerId) &&
           SetNumber(env, value, "phase",
                     static_cast<uint16_t>(event.pointer.phase)) &&
           SetNumber(env, value, "pointerType",
                     static_cast<uint16_t>(event.pointer.pointerType)) &&
           SetNumber(env, value, "button", event.pointer.button) &&
           SetNumber(env, value, "capture",
                     static_cast<uint16_t>(event.pointer.capture)) &&
           SetNumber(env, value, "buttons", event.pointer.buttons) &&
           SetNumber(env, value, "modifiers", event.pointer.modifiers) &&
           SetNumber(env, value, "x", event.pointer.x) &&
           SetNumber(env, value, "y", event.pointer.y) &&
           SetNumber(env, value, "deltaX", event.pointer.deltaX) &&
           SetNumber(env, value, "deltaY", event.pointer.deltaY) &&
           SetNumber(env, value, "pressure", event.pointer.pressure) &&
           SetBool(env, value, "primary", event.pointer.primary) &&
           SetNumber(env, value, "sampleCount", event.pointer.sampleCount);
  case input::EventKind::Wheel:
    return SetNumber(env, value, "x", event.wheel.x) &&
           SetNumber(env, value, "y", event.wheel.y) &&
           SetNumber(env, value, "deltaX", event.wheel.deltaX) &&
           SetNumber(env, value, "deltaY", event.wheel.deltaY) &&
           SetNumber(env, value, "unit",
                     static_cast<uint16_t>(event.wheel.unit)) &&
           SetNumber(env, value, "modifiers", event.wheel.modifiers) &&
           SetNumber(env, value, "sampleCount", event.wheel.sampleCount) &&
           SetBool(env, value, "pinch", event.wheel.pinch);
  case input::EventKind::Key:
    return SetNumber(env, value, "phase",
                     static_cast<uint16_t>(event.key.phase)) &&
           SetNumber(env, value, "location",
                     static_cast<uint16_t>(event.key.location)) &&
           SetNumber(env, value, "scancode", event.key.scancode) &&
           SetNumber(env, value, "keycode", event.key.keycode) &&
           SetNumber(env, value, "raw", event.key.raw) &&
           SetNumber(env, value, "modifiers", event.key.modifiers) &&
           SetBool(env, value, "repeat", event.key.repeat);
  case input::EventKind::Focus:
    return SetBool(env, value, "focused", event.focus.focused);
  case input::EventKind::PointerCapture:
    return SetBigInt(env, value, "pointerId", event.capture.pointerId) &&
           SetNumber(env, value, "capture",
                     static_cast<uint16_t>(event.capture.state));
  case input::EventKind::InputLoss:
    return SetNumber(env, value, "reason",
                     static_cast<uint16_t>(event.loss.reason)) &&
           SetBigInt(env, value, "previousEpoch", event.loss.previousEpoch);
  case input::EventKind::ResyncSnapshot:
    return SetBigInt(env, value, "token", event.resync.token) &&
           SetBool(env, value, "focused", event.resync.focused) &&
           SetBool(env, value, "keyboardReleased",
                   event.resync.keyboardReleased) &&
           SetNumber(env, value, "pointerButtons",
                     event.resync.pointerButtons) &&
           SetNumber(env, value, "pressedStatePolicy",
                     static_cast<uint16_t>(event.resync.policy)) &&
           EmitGeometry(env, value, event.geometry);
  case input::EventKind::ResyncComplete:
    return SetBigInt(env, value, "token", event.resync.token) &&
           EmitGeometry(env, value, event.geometry);
  }
  return false;
}

bool BuildInputBatchEvent(napi_env env, const input::InputBatch &batch,
                          napi_value *event) {
  napi_value observations;
  if (!Check(env, napi_create_object(env, event),
             "Could not allocate native input event") ||
      !SetString(env, *event, "type", "native-input-batch") ||
      !SetBigInt(env, *event, "session", batch.session) ||
      !Check(env, napi_create_array_with_length(env, batch.count,
                                                &observations),
             "Could not allocate native input observations"))
    return false;
  for (uint32_t index = 0; index < batch.count; index++) {
    napi_value observation;
    if (!Check(env, napi_create_object(env, &observation),
               "Could not allocate native input observation") ||
        !EmitInputValue(env, observation, batch.events[index]) ||
        !Check(env, napi_set_element(env, observations, index, observation),
               "Could not append native input observation"))
      return false;
  }
  return Check(env,
               napi_set_named_property(env, *event, "observations",
                                       observations),
               "Could not attach native input observations");
}

bool EmitOffer(napi_env env, napi_value event, const SurfaceOffer &offer) {
  return SetBigInt(env, event, "generation", offer.surfaceGeneration) &&
         SetBigInt(env, event, "geometryRevision", offer.geometryRevision) &&
         SetNumber(env, event, "width", offer.layout.width) &&
         SetNumber(env, event, "height", offer.layout.height) &&
         SetNumber(env, event, "rowBytes", offer.layout.rowBytes) &&
         SetBigInt(env, event, "mappingBytes", offer.layout.mappingBytes) &&
         SetNumber(env, event, "scale", std::bit_cast<double>(offer.scaleBits));
}

bool QueueReject(napi_env env, PatternTransportState *state,
                 uint64_t generation, SurfaceRejectReason reason) {
  CodecError codec = CodecError::None;
  std::vector<uint8_t> payload;
  try {
    payload = EncodeSurfaceReject({generation, reason}, &codec);
  } catch (const std::bad_alloc &) {
    codec = CodecError::CapacityExceeded;
  }
  if (codec != CodecError::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_CODEC",
                  CodecErrorName(codec)) != nullptr;
  wire::Error queued = TryEnqueue(
      state, static_cast<uint16_t>(MessageKind::SurfaceReject), payload);
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_BACKPRESSURE",
                  wire::ErrorName(queued)) != nullptr;
  return true;
}

bool RetainRejectedProducer(napi_env env, PatternTransportState *state,
                            uint64_t generation) {
  try {
    auto value = std::make_unique<RejectedProducer>(generation);
    if (!state->rejectedPools.emplace(generation, std::move(value)).second)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Duplicate rejected surface generation") != nullptr;
  } catch (const std::bad_alloc &) {
    return Poison(env, state, "ERR_NATIVE_PATTERN_CAPACITY",
                  "Could not retain rejected surface lifecycle") != nullptr;
  }
  return true;
}

bool HandleEnvelope(napi_env env, PatternTransportState *state,
                    wire::InboundEnvelope inbound, napi_value events,
                    uint32_t *eventIndex) {
  const wire::Header &header = inbound.envelope.header;
  if (!state->helloReceived) {
    if (header.kind != kHello || header.sequence != 1 ||
        inbound.envelope.payload.size() != 24 ||
        wire::LoadU32(inbound.envelope.payload, 16) !=
            static_cast<uint32_t>(getppid()) ||
        wire::LoadU32(inbound.envelope.payload, 20) !=
            static_cast<uint32_t>(getpid()) ||
        !inbound.descriptors.empty())
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    "Invalid initial helper hello") != nullptr;
    std::unique_ptr<input::BunInputCoordinator> inputCoordinator(
        new (std::nothrow) input::BunInputCoordinator(header.session));
    if (!inputCoordinator || inputCoordinator->terminal())
      return Poison(env, state, "ERR_NATIVE_PATTERN_CAPACITY",
                    "Could not create native input coordinator") != nullptr;
    state->session = header.session;
    state->transportGeneration = header.generation;
    state->lastInboundSequence = header.sequence;
    state->helperPid = wire::LoadU32(inbound.envelope.payload, 16);
    std::copy_n(inbound.envelope.payload.begin(), state->nonce.size(),
                state->nonce.begin());
    state->inputCoordinator = std::move(inputCoordinator);
    state->helloReceived = true;
    napi_value event;
    return AppendEvent(env, events, eventIndex, "hello", &event) &&
           SetBigInt(env, event, "session", state->session) &&
           SetNumber(env, event, "helperPid",
                     static_cast<double>(state->helperPid));
  }
  if (!ValidateInbound(state, header))
    return Poison(env, state, "ERR_NATIVE_PATTERN_STALE",
                  "Stale pattern transport correlation") != nullptr;
  if (!state->helloAckSent)
    return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                  "Helper value arrived before hello acknowledgement") !=
           nullptr;

  napi_value event;
  if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceOffer)) {
    SurfaceOffer offer;
    CodecError decoded = DecodeSurfaceOffer(inbound.envelope.payload, &offer);
    if (decoded != CodecError::None ||
        offer.surfaceGeneration <= state->highestSurfaceGeneration)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    decoded == CodecError::None
                        ? "Nonmonotonic surface offer"
                        : CodecErrorName(decoded)) != nullptr;
    uint64_t poolBytes = offer.layout.mappingBytes * kSlotCount;
    if (state->pools.size() >= 2 ||
        poolBytes > kMaximumMappedBytes - state->mappedBytes) {
      if (!RetainRejectedProducer(env, state, offer.surfaceGeneration))
        return false;
      if (!QueueReject(env, state, offer.surfaceGeneration,
                       SurfaceRejectReason::CapacityExceeded))
        return false;
      if (!AppendEvent(env, events, eventIndex, "surface-rejected", &event) ||
          !SetBigInt(env, event, "generation", offer.surfaceGeneration) ||
          !SetString(env, event, "reason", "capacity-exceeded"))
        return false;
      state->highestSurfaceGeneration = offer.surfaceGeneration;
      return true;
    }
    PatternPool pool;
    std::string ioError;
    CodecError adopted = PatternPool::AdoptTransferred(
        offer, &inbound.descriptors, &pool, &ioError);
    if (adopted != CodecError::None) {
      SurfaceRejectReason reason = adopted == CodecError::AtomicUnsupported
                                       ? SurfaceRejectReason::AtomicUnsupported
                                       : SurfaceRejectReason::MappingFailed;
      if (!RetainRejectedProducer(env, state, offer.surfaceGeneration))
        return false;
      if (!QueueReject(env, state, offer.surfaceGeneration, reason))
        return false;
      if (!AppendEvent(env, events, eventIndex, "surface-rejected", &event) ||
          !SetBigInt(env, event, "generation", offer.surfaceGeneration) ||
          !SetString(env, event, "reason", CodecErrorName(adopted)))
        return false;
      state->highestSurfaceGeneration = offer.surfaceGeneration;
      return true;
    }
    try {
      state->pools.emplace(offer.surfaceGeneration,
                           std::make_unique<ProducerPool>(std::move(pool)));
    } catch (const std::bad_alloc &) {
      return Poison(env, state, "ERR_NATIVE_PATTERN_CAPACITY",
                    "Could not retain mapped surface") != nullptr;
    }
    state->mappedBytes += poolBytes;
    state->highestSurfaceGeneration = offer.surfaceGeneration;
    return AppendEvent(env, events, eventIndex, "surface-offer", &event) &&
           EmitOffer(env, event, offer);
  }
  if (!inbound.descriptors.empty())
    return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                  "Unexpected descriptors on pattern value") != nullptr;

  if (header.kind == input::integration::kInputBatchMessageKind) {
    input::InputBatch batch;
    input::CodecError decoded =
        input::integration::DecodeTransportBatch(inbound.envelope.payload,
                                                 &batch);
    if (decoded != input::CodecError::None || !state->inputCoordinator)
      return Poison(env, state, "ERR_NATIVE_INPUT_CODEC",
                    decoded == input::CodecError::None
                        ? "Native input coordinator is unavailable"
                        : input::CodecErrorName(decoded)) != nullptr;
    napi_value inputEvent = nullptr;
    if (state->inputObservationsEnabled &&
        !BuildInputBatchEvent(env, batch, &inputEvent)) {
      // The frame has already left the socket reader. Fail closed before the
      // coordinator accepts it; replay cannot be made unambiguous.
      CloseState(state);
      return false;
    }
    input::StateError accepted = state->inputCoordinator->AcceptBatch(batch);
    if (accepted != input::StateError::None)
      return Poison(env, state, "ERR_NATIVE_INPUT_STATE",
                    input::StateErrorName(accepted)) != nullptr;
    if (state->inputObservationsEnabled &&
        !Check(env, napi_set_element(env, events, (*eventIndex)++, inputEvent),
               "Could not append accepted native input batch")) {
      // Acceptance advanced the coordinator. Closing prevents JavaScript
      // from retrying or continuing with an observation it did not receive.
      CloseState(state);
      return false;
    }
    return true;
  }

  if (header.kind == static_cast<uint16_t>(MessageKind::FrameRelease)) {
    FrameRelease release;
    CodecError decoded = DecodeFrameRelease(inbound.envelope.payload, &release);
    auto found = state->pools.find(release.surfaceGeneration);
    if (decoded != CodecError::None || found == state->pools.end() ||
        found->second->pool.ResetReleased(
            release.slot, release.frameSequence) != CodecError::None ||
        found->second->producer.ReceiveRelease(release) != StateError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    decoded == CodecError::None
                        ? "Invalid frame release"
                        : CodecErrorName(decoded)) != nullptr;
    return AppendEvent(env, events, eventIndex, "frame-release", &event) &&
           SetBigInt(env, event, "generation", release.surfaceGeneration) &&
           SetBigInt(env, event, "sequence", release.frameSequence) &&
           SetNumber(env, event, "slot", release.slot) &&
           SetNumber(env, event, "disposition",
                     static_cast<uint16_t>(release.disposition));
  }
  if (header.kind == static_cast<uint16_t>(MessageKind::FixtureControl)) {
    FixtureControlValue control;
    CodecError decoded =
        DecodeFixtureControl(inbound.envelope.payload, &control);
    auto found = state->pools.find(control.surfaceGeneration);
    if (decoded != CodecError::None || found == state->pools.end() ||
        !found->second->accepted)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    decoded == CodecError::None
                        ? "Fixture control for unavailable surface"
                        : CodecErrorName(decoded)) != nullptr;
    const char *eventType = nullptr;
    if (control.action == FixtureControlAction::BeginLiveIdle &&
        !state->fixtureIdleBegun) {
      state->fixtureIdleBegun = true;
      state->fixtureIdleGeneration = control.surfaceGeneration;
      eventType = "fixture-idle-begin";
    } else if (control.action == FixtureControlAction::Invalidate &&
               state->fixtureIdleBegun &&
               !state->fixtureInvalidationDelivered &&
               state->fixtureIdleGeneration == control.surfaceGeneration) {
      state->fixtureInvalidationDelivered = true;
      eventType = "fixture-invalidate";
    } else {
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Invalid fixture control ordering") != nullptr;
    }
    return AppendEvent(env, events, eventIndex, eventType, &event) &&
           SetBigInt(env, event, "generation", control.surfaceGeneration);
  }
  if (header.kind == static_cast<uint16_t>(MessageKind::RetireRequest)) {
    RetireRequestValue request;
    CodecError decoded =
        DecodeRetireRequest(inbound.envelope.payload, &request);
    auto found = state->pools.find(request.surfaceGeneration);
    auto rejected = state->rejectedPools.find(request.surfaceGeneration);
    ProducerGeneration *producer =
        found != state->pools.end()
            ? &found->second->producer
            : (rejected != state->rejectedPools.end()
                   ? &rejected->second->producer
                   : nullptr);
    if (decoded != CodecError::None || !producer ||
        producer->RequestRetire(request.reason) != StateError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    decoded == CodecError::None
                        ? "Invalid retire request"
                        : CodecErrorName(decoded)) != nullptr;
    if (found != state->pools.end())
      found->second->retireReadyPending = true;
    else
      rejected->second->retireReadyPending = true;
    return AppendEvent(env, events, eventIndex, "retire-request", &event) &&
           SetBigInt(env, event, "generation", request.surfaceGeneration) &&
           SetNumber(env, event, "reason",
                     static_cast<uint16_t>(request.reason));
  }
  if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceRetire)) {
    RetireValue retire;
    CodecError decoded = DecodeRetireValue(inbound.envelope.payload, &retire);
    auto found = state->pools.find(retire.surfaceGeneration);
    auto rejected = state->rejectedPools.find(retire.surfaceGeneration);
    ProducerGeneration *producer =
        found != state->pools.end()
            ? &found->second->producer
            : (rejected != state->rejectedPools.end()
                   ? &rejected->second->producer
                   : nullptr);
    if (decoded != CodecError::None || !producer ||
        producer->ReceiveSurfaceRetire(retire) != StateError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    decoded == CodecError::None
                        ? "Invalid surface retire"
                        : CodecErrorName(decoded)) != nullptr;
    if (found != state->pools.end()) {
      if (state->catalogFixtureMode) {
        const acceptance::CatalogFixtureCheckpointError retired =
            state->checkpointOutbox.RetireTarget(
                {retire.surfaceGeneration,
                 found->second->pool.offer().geometryRevision});
        if (retired != acceptance::CatalogFixtureCheckpointError::None &&
            retired != acceptance::CatalogFixtureCheckpointError::Stale)
          return Poison(env, state, "ERR_NATIVE_CATALOG_CHECKPOINT_STATE",
                        acceptance::CatalogFixtureCheckpointErrorName(
                            retired)) != nullptr;
      }
      uint64_t releasedBytes = found->second->pool.mappedBytes();
      found->second->pool.Reset();
      state->mappedBytes -= releasedBytes;
      found->second->surfaceReleasedPending = true;
    } else {
      rejected->second->surfaceReleasedPending = true;
    }
    if (rejected != state->rejectedPools.end())
      return true;
    return AppendEvent(env, events, eventIndex, "surface-retire", &event) &&
           SetBigInt(env, event, "generation", retire.surfaceGeneration);
  }
  if (header.kind == kShutdownRequest) {
    if (!state->pools.empty())
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Shutdown requested while mappings remain") != nullptr;
    return AppendEvent(env, events, eventIndex, "shutdown-request", &event) &&
           SetNumber(env, event, "reason",
                     wire::LoadU32(inbound.envelope.payload, 0));
  }
  return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                "Unexpected helper message kind") != nullptr;
}

bool DecodeAvailable(napi_env env, PatternTransportState *state,
                     napi_value events, uint32_t *eventIndex) {
  while (*eventIndex < 64) {
    wire::InboundEnvelope inbound;
    bool available = false;
    wire::Error next = state->reader.Next(&inbound, &available);
    if (next != wire::Error::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    wire::ErrorName(next)) != nullptr;
    if (!available)
      return true;
    if (!HandleEnvelope(env, state, std::move(inbound), events, eventIndex))
      return false;
  }
  return true;
}

napi_value Poll(napi_env env, napi_callback_info info) {
  PatternTransportState *state = Unwrap(env, info);
  if (!state)
    return nullptr;
  napi_value events;
  if (!Check(env, napi_create_array(env, &events),
             "Could not allocate event list"))
    return nullptr;
  uint32_t eventIndex = 0;
  if (state->eof)
    return events;
  // Inbound terminal state has precedence over outbound retries. Reading
  // first prevents an already-closed peer from turning a pending local frame
  // into another write-side exception before EOF can be observed.
  if (!DecodeAvailable(env, state, events, &eventIndex))
    return nullptr;
  for (size_t attempt = 0; attempt < 32 && eventIndex < 64; attempt++) {
    wire::ReceiveResult received = state->reader.Receive(state->descriptor);
    if (received == wire::ReceiveResult::Error)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                    wire::ErrorName(state->reader.terminalError()));
    if (!DecodeAvailable(env, state, events, &eventIndex))
      return nullptr;
    if (received == wire::ReceiveResult::WouldBlock)
      break;
    if (received == wire::ReceiveResult::CleanEof) {
      state->eof = true;
      state->pools.clear();
      state->rejectedPools.clear();
      state->mappedBytes = 0;
      close(state->descriptor);
      state->descriptor = -1;
      // EOF invalidates any surface/control events decoded earlier in this
      // same poll call. Returning those values before EOF would let JS invoke
      // operations against mappings that were just unmapped. Return a fresh
      // terminal-only list instead.
      napi_value terminalEvents;
      napi_value event;
      uint32_t terminalIndex = 0;
      if (!Check(env, napi_create_array(env, &terminalEvents),
                 "Could not allocate terminal event list") ||
          !AppendEvent(env, terminalEvents, &terminalIndex, "eof", &event))
        return nullptr;
      state->eofReported = true;
      return terminalEvents;
    }
  }
  if (!state->eof && !state->writeClosed && !DrainPending(env, state))
    return nullptr;
  return events;
}

napi_value SendHelloAck(napi_env env, napi_callback_info info) {
  PatternTransportState *state = Unwrap(env, info);
  if (!state)
    return nullptr;
  if (!state->helloReceived || state->helloAckSent) {
    Throw(env, "ERR_NATIVE_PATTERN_STATE", "Invalid hello acknowledgement");
    return nullptr;
  }
  wire::Error queued = TryEnqueue(state, kHelloAck, state->nonce);
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_BACKPRESSURE",
                  wire::ErrorName(queued));
  state->helloAckSent = true;
  return FlushOrPoison(env, state) ? Undefined(env) : nullptr;
}

napi_value SendHeartbeat(napi_env env, napi_callback_info info) {
  napi_value arguments[2];
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 2, arguments, &count);
  if (!state)
    return nullptr;
  uint64_t counter = 0;
  uint64_t monotonic = 0;
  if (!state->helloAckSent || count != 2 ||
      !ReadBigInt(env, arguments[0], &counter) ||
      !ReadBigInt(env, arguments[1], &monotonic) || counter == 0) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT", "Invalid heartbeat");
    return nullptr;
  }
  std::array<uint8_t, 16> payload{};
  wire::StoreU64(payload, 0, counter);
  wire::StoreU64(payload, 8, monotonic);
  wire::Error queued = TryEnqueue(state, kHeartbeat, payload);
  if (queued == wire::Error::PeerClosed) {
    // The read side still owns terminal classification. A heartbeat racing a
    // helper crash must not dispose the reader before Poll observes EOF.
    state->writeClosed = true;
    return Undefined(env);
  }
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_BACKPRESSURE",
                  wire::ErrorName(queued));
  return FlushOrPoison(env, state) ? Undefined(env) : nullptr;
}

napi_value AcceptSurface(napi_env env, napi_callback_info info) {
  napi_value argument;
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 1, &argument, &count);
  if (!state)
    return nullptr;
  uint64_t generation = 0;
  auto found = state->pools.end();
  if (count != 1 || !ReadBigInt(env, argument, &generation) ||
      (found = state->pools.find(generation)) == state->pools.end() ||
      found->second->accepted) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT", "Invalid surface acceptance");
    return nullptr;
  }
  CodecError codec = CodecError::None;
  std::vector<uint8_t> payload;
  try {
    payload = EncodeGeneration(generation, &codec);
  } catch (const std::bad_alloc &) {
    codec = CodecError::CapacityExceeded;
  }
  if (codec != CodecError::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_CODEC",
                  CodecErrorName(codec));
  wire::Error queued = TryEnqueue(
      state, static_cast<uint16_t>(MessageKind::SurfaceAccept), payload);
  if (queued == wire::Error::QueueLimit) {
    napi_value result;
    if (!Check(env, napi_create_object(env, &result),
               "Could not allocate acceptance result") ||
        !SetBool(env, result, "accepted", false) ||
        !SetString(env, result, "reason", "backpressured"))
      return nullptr;
    return result;
  }
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                  wire::ErrorName(queued));
  found->second->accepted = true;
  if (!FlushOrPoison(env, state))
    return nullptr;
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate acceptance result") ||
      !SetBool(env, result, "accepted", true))
    return nullptr;
  return result;
}

napi_value RejectSurface(napi_env env, napi_callback_info info) {
  napi_value argument;
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 1, &argument, &count);
  if (!state)
    return nullptr;
  uint64_t generation = 0;
  auto found = state->pools.end();
  if (count != 1 || !ReadBigInt(env, argument, &generation) ||
      (found = state->pools.find(generation)) == state->pools.end() ||
      found->second->accepted) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT", "Invalid surface rejection");
    return nullptr;
  }
  CodecError codec = CodecError::None;
  std::vector<uint8_t> payload;
  try {
    payload = EncodeSurfaceReject(
        {generation, SurfaceRejectReason::CapacityExceeded}, &codec);
  } catch (const std::bad_alloc &) {
    codec = CodecError::CapacityExceeded;
  }
  if (codec != CodecError::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_CODEC",
                  CodecErrorName(codec));
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate rejection result"))
    return nullptr;
  if (!RetainRejectedProducer(env, state, generation))
    return nullptr;
  wire::Error queued = TryEnqueue(
      state, static_cast<uint16_t>(MessageKind::SurfaceReject), payload);
  if (queued == wire::Error::QueueLimit) {
    state->rejectedPools.erase(generation);
    if (!SetBool(env, result, "rejected", false) ||
        !SetString(env, result, "reason", "backpressured"))
      return nullptr;
    return result;
  }
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_PROTOCOL",
                  wire::ErrorName(queued));
  auto rejected = state->rejectedPools.find(generation);
  if (rejected == state->rejectedPools.end())
    return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                  "Rejected surface lifecycle disappeared");
  rejected->second->producer = std::move(found->second->producer);
  rejected->second->retireReadyPending = found->second->retireReadyPending;
  rejected->second->surfaceReleasedPending =
      found->second->surfaceReleasedPending;
  state->mappedBytes -= found->second->pool.mappedBytes();
  state->pools.erase(found);
  if (!FlushOrPoison(env, state))
    return nullptr;
  if (!SetBool(env, result, "rejected", true)) {
    CloseState(state);
    return nullptr;
  }
  return result;
}

napi_value CommitBgraFrame(napi_env env, napi_callback_info info) {
  napi_value arguments[6];
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 6, arguments, &count);
  if (!state)
    return nullptr;
  uint64_t generation = 0;
  uint64_t sequence = 0;
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t rowBytes = 0;
  if (count != 6 || !ReadBigInt(env, arguments[0], &generation) ||
      !ReadBigInt(env, arguments[1], &sequence) || sequence == 0 ||
      !ReadUint32(env, arguments[3], &width) || width == 0 ||
      !ReadUint32(env, arguments[4], &height) || height == 0 ||
      !ReadUint32(env, arguments[5], &rowBytes)) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT", "Invalid BGRA frame commit");
    return nullptr;
  }
  auto found = state->pools.find(generation);
  if (found == state->pools.end() || !found->second->accepted) {
    Throw(env, "ERR_NATIVE_PATTERN_STATE", "Surface is not accepted");
    return nullptr;
  }
  const SlotLayout &layout = found->second->pool.offer().layout;
  const uint64_t activeRowBytes = static_cast<uint64_t>(width) * 4;
  const uint64_t expectedBytes = static_cast<uint64_t>(rowBytes) * height;
  if (width != layout.width || height != layout.height ||
      rowBytes != layout.rowBytes || activeRowBytes > rowBytes ||
      expectedBytes != layout.pixelBytes || expectedBytes > SIZE_MAX) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT",
          "BGRA frame layout does not match the accepted surface");
    return nullptr;
  }
  if (state->commitFault == CommitFaultMode::ResultAllocationBeforeLease &&
      !state->commitFaultConsumed) {
    state->commitFaultConsumed = true;
    Throw(env, "ERR_NATIVE_PATTERN_INJECTED_RESULT",
          "Injected commit result allocation failure before slot lease");
    return nullptr;
  }
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate commit result"))
    return nullptr;
  const uint8_t *frameData = nullptr;
  size_t frameLength = 0;
  if (!ReadExclusiveUint8Array(env, arguments[2], &frameData, &frameLength) ||
      frameLength != static_cast<size_t>(expectedBytes)) {
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT",
          "BGRA frame must be an exclusive, attached Uint8Array of the exact "
          "surface byte length");
    return nullptr;
  }
  // From this point until CopyBgraAndPublish returns, no N-API operation is
  // permitted: frameData is a borrowed pointer into the validated ArrayBuffer.
  std::optional<CopyLease> lease = found->second->producer.BeginCopy();
  if (!lease) {
    if (!SetBool(env, result, "accepted", false) ||
        !SetString(env, result, "reason", "backpressured"))
      return nullptr;
    return result;
  }
  uint64_t checksum = 0;
  const auto copyStarted = Clock::now();
  CodecError copied = found->second->pool.CopyBgraAndPublish(
      lease->slot, sequence, std::span<const uint8_t>(frameData, frameLength),
      width, height, rowBytes, &checksum);
  const uint64_t copyNanoseconds = static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now() -
                                                           copyStarted)
          .count());
  if (copied != CodecError::None) {
    if (found->second->producer.AbortCopy(*lease) != StateError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                    "Could not abort rejected BGRA copy lease");
    Throw(env, "ERR_NATIVE_PATTERN_ARGUMENT",
          copied == CodecError::InvalidValue
              ? "BGRA pixels must be opaque and match the accepted surface"
              : CodecErrorName(copied));
    return nullptr;
  }
  bool accepted = false;
  StateError published = found->second->producer.Publish(
      *lease, sequence, &state->commits, &accepted);
  if (published != StateError::None || !accepted) {
    CodecError reset = found->second->pool.ResetReleased(lease->slot, sequence);
    if (reset != CodecError::None)
      return Poison(env, state, "ERR_NATIVE_PATTERN_PUBLICATION",
                    CodecErrorName(reset));
    if (published == StateError::QueueFull) {
      if (!SetBool(env, result, "accepted", false) ||
          !SetString(env, result, "reason", "backpressured"))
        return nullptr;
      return result;
    }
    return Poison(env, state, "ERR_NATIVE_PATTERN_STATE",
                  StateErrorName(published));
  }
  found->second->lastAcceptedFrameSequence = sequence;
  if (!DrainPending(env, state))
    return nullptr;
  if (state->commitFault == CommitFaultMode::ResponsePropertyAfterPublish &&
      !state->commitFaultConsumed) {
    state->commitFaultConsumed = true;
    CloseState(state);
    Throw(env, "ERR_NATIVE_PATTERN_INJECTED_RESPONSE",
          "Injected commit response property failure after publication");
    return nullptr;
  }
  if (!SetBool(env, result, "accepted", true) ||
      !SetNumber(env, result, "slot", lease->slot) ||
      !SetBigInt(env, result, "checksum", checksum) ||
      !SetBigInt(env, result, "copyNanoseconds", copyNanoseconds)) {
    // Publication has already been accepted. A response-construction failure
    // poisons the session so JavaScript cannot retry an ambiguously owned
    // frame and create a duplicate commit.
    CloseState(state);
    return nullptr;
  }
  return result;
}

napi_value SendShutdownAck(napi_env env, napi_callback_info info) {
  napi_value argument;
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 1, &argument, &count);
  if (!state)
    return nullptr;
  uint64_t heartbeat = 0;
  if (count != 1 || !ReadBigInt(env, argument, &heartbeat) ||
      !state->pools.empty()) {
    Throw(env, "ERR_NATIVE_PATTERN_STATE", "Invalid shutdown acknowledgement");
    return nullptr;
  }
  std::array<uint8_t, 8> payload{};
  wire::StoreU64(payload, 0, heartbeat);
  wire::Error queued = TryEnqueue(state, kShutdownAck, payload);
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_PATTERN_BACKPRESSURE",
                  wire::ErrorName(queued));
  return FlushOrPoison(env, state) ? Undefined(env) : nullptr;
}

napi_value EnableNativeInputObservations(napi_env env,
                                         napi_callback_info info) {
  PatternTransportState *state = Unwrap(env, info);
  if (!state)
    return nullptr;
  if (state->helloReceived || state->inputObservationsEnabled) {
    Throw(env, "ERR_NATIVE_INPUT_STATE",
          "Native input observations must be enabled once before polling");
    return nullptr;
  }
  state->inputObservationsEnabled = true;
  return Undefined(env);
}

napi_value ActivateInputGeometry(napi_env env, napi_callback_info info) {
  napi_value arguments[2];
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 2, arguments, &count);
  if (!state)
    return nullptr;
  uint64_t expectedRevision = 0;
  uint64_t surfaceGeneration = 0;
  auto pool = state->pools.end();
  if (count != 2 || !ReadBigInt(env, arguments[0], &expectedRevision) ||
      !ReadBigInt(env, arguments[1], &surfaceGeneration) ||
      (pool = state->pools.find(surfaceGeneration)) == state->pools.end() ||
      !state->inputCoordinator ||
      !state->inputCoordinator->latestObservedGeometry() ||
      !input::integration::CanActivateGeometry(
          {expectedRevision,
           state->inputCoordinator->latestObservedGeometry()->revision,
           pool->second->pool.offer().geometryRevision,
           surfaceGeneration,
           state->highestSurfaceGeneration,
           state->inputObservationsEnabled,
           pool->second->accepted,
           pool->second->producer.acceptsCopies()})) {
    Throw(env, "ERR_NATIVE_INPUT_ARGUMENT",
          "Input geometry must match the delivered, accepted, active current "
          "surface offer");
    return nullptr;
  }
  // Allocate the response before changing coordinator ownership. Once the
  // command enters the bounded write queue, a response failure poisons the
  // session rather than making an ambiguous retry possible.
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate input activation result"))
    return nullptr;
  input::CoordinatorCommand command;
  input::StateError acknowledged =
      state->inputCoordinator->AcknowledgeGeometryPublished(
          expectedRevision, surfaceGeneration, &command);
  if (acknowledged != input::StateError::None) {
    Throw(env, "ERR_NATIVE_INPUT_STATE", input::StateErrorName(acknowledged));
    return nullptr;
  }
  std::vector<uint8_t> payload;
  input::CodecError encoded = input::CodecError::AllocationFailed;
  try {
    encoded = input::EncodeCoordinatorCommand(command, &payload);
  } catch (const std::bad_alloc &) {
    encoded = input::CodecError::AllocationFailed;
  }
  if (encoded != input::CodecError::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_CODEC",
                  input::CodecErrorName(encoded));
  wire::Error queued = TryEnqueue(
      state, input::integration::kInputCommandMessageKind, payload);
  if (queued == wire::Error::QueueLimit) {
    if (!SetBool(env, result, "accepted", false) ||
        !SetString(env, result, "reason", "backpressured"))
      return nullptr;
    return result;
  }
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_TRANSPORT",
                  wire::ErrorName(queued));
  input::StateError confirmed =
      state->inputCoordinator->ConfirmCommandQueued(command);
  if (confirmed != input::StateError::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_STATE",
                  input::StateErrorName(confirmed));
  if (state->catalogFixtureMode) {
    const acceptance::CatalogFixtureCheckpointError bound =
        state->checkpointOutbox.BindTarget(
            {surfaceGeneration, expectedRevision});
    if (bound != acceptance::CatalogFixtureCheckpointError::None)
      return Poison(env, state, "ERR_NATIVE_CATALOG_CHECKPOINT_STATE",
                    acceptance::CatalogFixtureCheckpointErrorName(bound));
  }
  if (!FlushOrPoison(env, state))
    return nullptr;
  if (!SetBool(env, result, "accepted", true)) {
    CloseState(state);
    return nullptr;
  }
  return result;
}

napi_value CommitCatalogFixtureCheckpoint(napi_env env,
                                          napi_callback_info info) {
  napi_value arguments[5];
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 5, arguments, &count);
  if (!state)
    return nullptr;
  uint32_t stage = 0;
  uint32_t semanticState = 0;
  uint64_t generation = 0;
  uint64_t revision = 0;
  uint64_t sequence = 0;
  auto pool = state->pools.end();
  if (!state->catalogFixtureMode || count != 5 ||
      !ReadUint32(env, arguments[0], &stage) ||
      !ReadUint32(env, arguments[1], &semanticState) ||
      !ReadBigInt(env, arguments[2], &generation) ||
      !ReadBigInt(env, arguments[3], &revision) ||
      !ReadBigInt(env, arguments[4], &sequence) ||
      (pool = state->pools.find(generation)) == state->pools.end() ||
      !pool->second->accepted ||
      pool->second->pool.offer().geometryRevision != revision ||
      pool->second->lastAcceptedFrameSequence != sequence) {
    Throw(env, "ERR_NATIVE_CATALOG_CHECKPOINT_ARGUMENT",
          "Catalog checkpoint requires explicit fixture mode and the exact "
          "latest accepted frame commit");
    return nullptr;
  }
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate catalog checkpoint result"))
    return nullptr;
  const acceptance::CatalogFixtureCheckpoint checkpoint{
      static_cast<acceptance::CatalogFixtureCheckpointStage>(stage),
      static_cast<acceptance::CatalogFixtureSemanticState>(semanticState),
      {generation, revision, sequence}};
  acceptance::CatalogFixtureCheckpointError offered =
      state->checkpointOutbox.Offer(checkpoint);
  if (offered != acceptance::CatalogFixtureCheckpointError::None) {
    Throw(env, "ERR_NATIVE_CATALOG_CHECKPOINT_STATE",
          acceptance::CatalogFixtureCheckpointErrorName(offered));
    return nullptr;
  }
  const acceptance::CatalogFixtureCheckpoint *pending =
      state->checkpointOutbox.Peek();
  if (pending) {
    std::array<uint8_t, acceptance::kCatalogFixtureCheckpointBytes> payload{};
    const acceptance::CatalogFixtureCheckpointError encoded =
        acceptance::EncodeCatalogFixtureCheckpoint(*pending, &payload);
    if (encoded != acceptance::CatalogFixtureCheckpointError::None)
      return Poison(env, state, "ERR_NATIVE_CATALOG_CHECKPOINT_CODEC",
                    acceptance::CatalogFixtureCheckpointErrorName(encoded));
    const wire::Error queued = TryEnqueue(
        state, acceptance::kCatalogFixtureCheckpointMessageKind, payload);
    if (queued == wire::Error::QueueLimit) {
      if (!SetBool(env, result, "accepted", false) ||
          !SetString(env, result, "reason", "backpressured"))
        return nullptr;
      return result;
    }
    if (queued != wire::Error::None)
      return Poison(env, state, "ERR_NATIVE_CATALOG_CHECKPOINT_TRANSPORT",
                    wire::ErrorName(queued));
    const acceptance::CatalogFixtureCheckpointError confirmed =
        state->checkpointOutbox.ConfirmEnqueued(*pending);
    if (confirmed != acceptance::CatalogFixtureCheckpointError::None)
      return Poison(env, state, "ERR_NATIVE_CATALOG_CHECKPOINT_STATE",
                    acceptance::CatalogFixtureCheckpointErrorName(confirmed));
  }
  if (!FlushOrPoison(env, state))
    return nullptr;
  if (!SetBool(env, result, "accepted", true)) {
    CloseState(state);
    return nullptr;
  }
  return result;
}

napi_value AcknowledgeInputResync(napi_env env, napi_callback_info info) {
  napi_value argument;
  size_t count = 0;
  PatternTransportState *state = Unwrap(env, info, 1, &argument, &count);
  if (!state)
    return nullptr;
  uint64_t expectedToken = 0;
  if (count != 1 || !ReadBigInt(env, argument, &expectedToken) ||
      expectedToken == 0 || !state->inputObservationsEnabled ||
      !state->inputCoordinator ||
      state->inputCoordinator->latestSnapshotToken() != expectedToken) {
    Throw(env, "ERR_NATIVE_INPUT_ARGUMENT",
          "Resync acknowledgement must match the delivered current token");
    return nullptr;
  }
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate input resync result"))
    return nullptr;
  // Calling this private operation is the consumer's assertion that it has
  // applied cancellation for the delivered snapshot. The shared renderer
  // cancellation seam is intentionally not implemented by this slice.
  state->inputCoordinator->ConfirmGlobalCancellationApplied();
  input::CoordinatorCommand command;
  input::StateError acknowledged =
      state->inputCoordinator->AcknowledgeResyncApplied(expectedToken,
                                                        &command);
  if (acknowledged != input::StateError::None) {
    Throw(env, "ERR_NATIVE_INPUT_STATE", input::StateErrorName(acknowledged));
    return nullptr;
  }
  std::vector<uint8_t> payload;
  input::CodecError encoded = input::CodecError::AllocationFailed;
  try {
    encoded = input::EncodeCoordinatorCommand(command, &payload);
  } catch (const std::bad_alloc &) {
    encoded = input::CodecError::AllocationFailed;
  }
  if (encoded != input::CodecError::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_CODEC",
                  input::CodecErrorName(encoded));
  wire::Error queued = TryEnqueue(
      state, input::integration::kInputCommandMessageKind, payload);
  if (queued == wire::Error::QueueLimit) {
    if (!SetBool(env, result, "accepted", false) ||
        !SetString(env, result, "reason", "backpressured"))
      return nullptr;
    return result;
  }
  if (queued != wire::Error::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_TRANSPORT",
                  wire::ErrorName(queued));
  input::StateError confirmed =
      state->inputCoordinator->ConfirmCommandQueued(command);
  if (confirmed != input::StateError::None)
    return Poison(env, state, "ERR_NATIVE_INPUT_STATE",
                  input::StateErrorName(confirmed));
  if (!FlushOrPoison(env, state))
    return nullptr;
  if (!SetBool(env, result, "accepted", true)) {
    CloseState(state);
    return nullptr;
  }
  return result;
}

napi_value Status(napi_env env, napi_callback_info info) {
  PatternTransportState *state = Unwrap(env, info);
  if (!state)
    return nullptr;
  napi_value result;
  if (!Check(env, napi_create_object(env, &result),
             "Could not allocate status") ||
      !SetNumber(env, result, "mappedGenerations", state->pools.size()) ||
      !SetBigInt(env, result, "mappedBytes", state->mappedBytes) ||
      !SetNumber(env, result, "queuedFrames", state->writes.queuedFrames()) ||
      !SetNumber(env, result, "pendingCommits", state->commits.size()) ||
      !SetNumber(env, result, "pendingLifecycle", state->lifecycle.size()) ||
      !SetBool(env, result, "inputRecovering",
               state->inputCoordinator &&
                   state->inputCoordinator->recovering()) ||
      !SetBool(env, result, "inputLive",
               state->inputCoordinator && state->inputCoordinator->live()) ||
      !SetBool(env, result, "eof", state->eof))
    return nullptr;
  return result;
}

napi_value Dispose(napi_env env, napi_callback_info info) {
  size_t count = 0;
  napi_value receiver;
  if (!Check(env,
             napi_get_cb_info(env, info, &count, nullptr, &receiver, nullptr),
             "Could not read dispose call"))
    return nullptr;
  PatternTransportState *state = nullptr;
  if (!Check(env, napi_unwrap(env, receiver, reinterpret_cast<void **>(&state)),
             "Could not unwrap pattern transport"))
    return nullptr;
  CloseState(state);
  return Undefined(env);
}

bool ValidateInheritedSocket(std::string *error) {
  int type = 0;
  socklen_t typeLength = sizeof(type);
  if (getsockopt(phase1::kInheritedTransportFd, SOL_SOCKET, SO_TYPE, &type,
                 &typeLength) != 0 ||
      type != SOCK_STREAM) {
    *error = "Inherited descriptor is not a stream socket";
    return false;
  }
  sockaddr_storage peer{};
  socklen_t peerLength = sizeof(peer);
  if (getpeername(phase1::kInheritedTransportFd,
                  reinterpret_cast<sockaddr *>(&peer), &peerLength) != 0 ||
      peer.ss_family != AF_UNIX) {
    *error = "Inherited descriptor is not a connected local socket";
    return false;
  }
  return true;
}

} // namespace

napi_value OpenPatternTransport(napi_env env, napi_callback_info,
                                std::atomic<bool> *processClaimed) {
  if (!pthread_main_np()) {
    Throw(env, "ERR_NATIVE_PATTERN_THREAD",
          "Pattern transport must open on the process main thread");
    return nullptr;
  }
  const char *marker = std::getenv("YORE_NATIVE_HELPER_PHASE2_PATTERN");
  const char *inputMarker = std::getenv("YORE_NATIVE_HELPER_PHASE2_INPUT");
  const char *catalogFixtureMarker =
      std::getenv("YORE_NATIVE_HELPER_PHASE2_DESKTOP_INPUT");
  const bool catalogFixtureMode =
      catalogFixtureMarker && std::strcmp(catalogFixtureMarker, "1") == 0;
  if ((!marker || std::strcmp(marker, "1") != 0) &&
      (!inputMarker || std::strcmp(inputMarker, "1") != 0) &&
      !catalogFixtureMode) {
    Throw(env, "ERR_NATIVE_PATTERN_LAUNCH",
          "Pattern helper launch marker is unavailable");
    return nullptr;
  }
  bool expected = false;
  if (!processClaimed ||
      !processClaimed->compare_exchange_strong(expected, true)) {
    Throw(env, "ERR_NATIVE_HELPER_CLAIMED",
          "Native helper transport was already claimed in this process");
    return nullptr;
  }
  std::string validationError;
  if (!ValidateInheritedSocket(&validationError)) {
    Throw(env, "ERR_NATIVE_PATTERN_FD", validationError);
    return nullptr;
  }
  int descriptor = fcntl(phase1::kInheritedTransportFd, F_DUPFD_CLOEXEC, 4);
  if (descriptor < 0) {
    Throw(env, "ERR_NATIVE_PATTERN_FD",
          "Could not duplicate pattern transport close-on-exec");
    return nullptr;
  }
  close(phase1::kInheritedTransportFd);
  std::string setupError;
  if (!wire::SetNonBlockingSocket(descriptor, &setupError)) {
    close(descriptor);
    Throw(env, "ERR_NATIVE_PATTERN_FD", setupError);
    return nullptr;
  }

  auto *state =
      new (std::nothrow) PatternTransportState(catalogFixtureMode);
  if (!state) {
    close(descriptor);
    Throw(env, "ERR_NATIVE_PATTERN_CAPACITY",
          "Could not allocate pattern transport state");
    return nullptr;
  }
  state->descriptor = descriptor;
  const char *commitFault = std::getenv("YORE_NATIVE_PATTERN_COMMIT_FAULT");
  if (commitFault && std::strcmp(commitFault, "result-allocation-once") == 0) {
    state->commitFault = CommitFaultMode::ResultAllocationBeforeLease;
  } else if (commitFault &&
             std::strcmp(commitFault, "response-property-once") == 0) {
    state->commitFault = CommitFaultMode::ResponsePropertyAfterPublish;
  } else if (commitFault && commitFault[0] != '\0') {
    CloseState(state);
    delete state;
    Throw(env, "ERR_NATIVE_PATTERN_FAULT",
          "Unknown private pattern commit fault mode");
    return nullptr;
  }
  napi_value object;
  if (!Check(env, napi_create_object(env, &object),
             "Could not allocate pattern transport object")) {
    CloseState(state);
    delete state;
    return nullptr;
  }
  napi_property_descriptor methods[] = {
      {"poll", nullptr, Poll, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sendHelloAck", nullptr, SendHelloAck, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"sendHeartbeat", nullptr, SendHeartbeat, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"acceptSurface", nullptr, AcceptSurface, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"rejectSurface", nullptr, RejectSurface, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"commitBgraFrame", nullptr, CommitBgraFrame, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"commitCatalogFixtureCheckpoint", nullptr,
       CommitCatalogFixtureCheckpoint, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"enableNativeInputObservations", nullptr,
       EnableNativeInputObservations, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"activateInputGeometry", nullptr, ActivateInputGeometry, nullptr,
       nullptr, nullptr, napi_default, nullptr},
      {"acknowledgeInputResync", nullptr, AcknowledgeInputResync, nullptr,
       nullptr, nullptr, napi_default, nullptr},
      {"sendShutdownAck", nullptr, SendShutdownAck, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"status", nullptr, Status, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"dispose", nullptr, Dispose, nullptr, nullptr, nullptr, napi_default,
       nullptr},
  };
  if (!Check(env,
             napi_define_properties(
                 env, object, sizeof(methods) / sizeof(methods[0]), methods),
             "Could not define finite pattern operations") ||
      !Check(env, napi_add_env_cleanup_hook(env, EnvironmentCleanup, state),
             "Could not register pattern cleanup")) {
    CloseState(state);
    delete state;
    return nullptr;
  }
  state->cleanupRegistered = true;
  if (!Check(env,
             napi_wrap(env, object, state, FinalizeTransport, nullptr, nullptr),
             "Could not attach pattern transport state")) {
    napi_remove_env_cleanup_hook(env, EnvironmentCleanup, state);
    CloseState(state);
    delete state;
    return nullptr;
  }
  return object;
}

} // namespace yore::native::phase2::addon
