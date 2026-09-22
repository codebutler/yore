#include "protocol.h"
#include "phase2-pattern-addon.h"

#include <node_api.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include <fcntl.h>
#include <pthread.h>
#include <sys/socket.h>
#include <unistd.h>

namespace phase1 = yore::native::phase1;

namespace {

std::atomic<bool> processTransportClaimed = false;

struct TransportState {
  int descriptor = -1;
  bool disposed = false;
  bool eof = false;
  bool eofReported = false;
  bool helloReceived = false;
  bool helloAckSent = false;
  bool cleanupRegistered = false;
  bool cleanupRan = false;
  uint64_t session = 0;
  uint64_t generation = 0;
  uint64_t nextSequence = 1;
  uint64_t helperPid = 0;
  std::array<uint8_t, 16> nonce{};
  phase1::StreamDecoder decoder;
  phase1::BoundedWriteQueue writes;
  std::unique_ptr<phase1::PeerValidator> peer;
};

void Throw(napi_env env, const char *code, const std::string &message) {
  napi_throw_error(env, code, message.c_str());
}

bool Check(napi_env env, napi_status status, const char *message) {
  if (status == napi_ok) return true;
  Throw(env, "ERR_NATIVE_HELPER_NAPI", message);
  return false;
}

napi_value Undefined(napi_env env) {
  napi_value value;
  if (!Check(env, napi_get_undefined(env, &value), "Could not allocate undefined")) return nullptr;
  return value;
}

bool SetString(napi_env env, napi_value object, const char *name, const char *value) {
  napi_value text;
  return Check(env, napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &text),
               "Could not allocate string value") &&
         Check(env, napi_set_named_property(env, object, name, text),
               "Could not set string value");
}

bool SetBool(napi_env env, napi_value object, const char *name, bool value) {
  napi_value boolean;
  return Check(env, napi_get_boolean(env, value, &boolean), "Could not allocate boolean value") &&
         Check(env, napi_set_named_property(env, object, name, boolean),
               "Could not set boolean value");
}

bool SetNumber(napi_env env, napi_value object, const char *name, double value) {
  napi_value number;
  return Check(env, napi_create_double(env, value, &number), "Could not allocate number value") &&
         Check(env, napi_set_named_property(env, object, name, number),
               "Could not set number value");
}

bool SetBigInt(napi_env env, napi_value object, const char *name, uint64_t value) {
  napi_value integer;
  return Check(env, napi_create_bigint_uint64(env, value, &integer),
               "Could not allocate bigint value") &&
         Check(env, napi_set_named_property(env, object, name, integer),
               "Could not set bigint value");
}

TransportState *Unwrap(napi_env env,
                       napi_callback_info info,
                       size_t capacity = 0,
                       napi_value *arguments = nullptr,
                       size_t *count = nullptr) {
  size_t argumentCount = capacity;
  napi_value receiver;
  if (!Check(env, napi_get_cb_info(env, info, &argumentCount, arguments, &receiver, nullptr),
             "Could not read transport call"))
    return nullptr;
  TransportState *state = nullptr;
  if (!Check(env, napi_unwrap(env, receiver, reinterpret_cast<void **>(&state)),
             "Could not unwrap transport state"))
    return nullptr;
  if (count) *count = argumentCount;
  if (state->disposed) {
    Throw(env, "ERR_NATIVE_HELPER_DISPOSED", "Transport is disposed");
    return nullptr;
  }
  return state;
}

bool ReadBigInt(napi_env env, napi_value value, uint64_t *result) {
  bool lossless = false;
  return napi_get_value_bigint_uint64(env, value, result, &lossless) == napi_ok && lossless;
}

void CloseDescriptor(TransportState *state) {
  if (state && state->descriptor >= 0) close(state->descriptor);
  if (state) state->descriptor = -1;
}

void CloseState(TransportState *state) {
  if (!state || state->disposed) return;
  state->disposed = true;
  CloseDescriptor(state);
}

void EnvironmentCleanup(void *data) {
  auto *state = static_cast<TransportState *>(data);
  state->cleanupRan = true;
  CloseState(state);
}

void FinalizeTransport(napi_env env, void *data, void *) {
  auto *state = static_cast<TransportState *>(data);
  CloseState(state);
  if (state->cleanupRegistered && !state->cleanupRan)
    napi_remove_env_cleanup_hook(env, EnvironmentCleanup, state);
  delete state;
}

napi_value Poison(napi_env env,
                  TransportState *state,
                  const char *code,
                  const std::string &message) {
  CloseState(state);
  Throw(env, code, message);
  return nullptr;
}

bool FlushOrPoison(napi_env env, TransportState *state) {
  if (state->descriptor < 0) {
    Throw(env, "ERR_NATIVE_HELPER_EOF", "Native helper transport reached EOF");
    return false;
  }
  phase1::FlushResult result = state->writes.Flush(state->descriptor);
  if (result == phase1::FlushResult::Drained || result == phase1::FlushResult::WouldBlock)
    return true;
  state->eof = result == phase1::FlushResult::PeerClosed;
  Poison(env, state, state->eof ? "ERR_NATIVE_HELPER_EOF" : "ERR_NATIVE_HELPER_IO",
         state->eof ? "Native helper closed the transport"
                    : "Could not flush native transport");
  return false;
}

bool Enqueue(napi_env env,
             TransportState *state,
             phase1::MessageKind kind,
             std::span<const uint8_t> payload) {
  if (!state->helloReceived) {
    Throw(env, "ERR_NATIVE_HELPER_STATE", "Hello must be received before sending values");
    return false;
  }
  phase1::Header header;
  header.kind = kind;
  header.session = state->session;
  header.generation = state->generation;
  header.sequence = state->nextSequence++;
  phase1::ProtocolError error;
  std::vector<uint8_t> frame = phase1::EncodeFrame(header, payload, &error);
  if (error != phase1::ProtocolError::None) {
    Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", phase1::ProtocolErrorName(error));
    return false;
  }
  error = state->writes.Enqueue(std::move(frame));
  if (error != phase1::ProtocolError::None) {
    Poison(env, state, "ERR_NATIVE_HELPER_BACKPRESSURE", phase1::ProtocolErrorName(error));
    return false;
  }
  return FlushOrPoison(env, state);
}

bool AppendEvent(napi_env env,
                 napi_value events,
                 uint32_t *eventIndex,
                 const char *type,
                 napi_value *event) {
  if (!Check(env, napi_create_object(env, event), "Could not allocate transport event"))
    return false;
  if (!SetString(env, *event, "type", type)) return false;
  return Check(env, napi_set_element(env, events, (*eventIndex)++, *event),
               "Could not append transport event");
}

bool DecodeAvailable(napi_env env,
                     TransportState *state,
                     napi_value events,
                     uint32_t *eventIndex) {
  while (*eventIndex < 64) {
    phase1::Frame frame;
    bool available = false;
    phase1::ProtocolError error = state->decoder.Next(&frame, &available);
    if (error != phase1::ProtocolError::None) {
      Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", phase1::ProtocolErrorName(error));
      return false;
    }
    if (!available) return true;

    if (!state->helloReceived) {
      if (frame.header.kind != phase1::MessageKind::Hello || frame.header.sequence != 1 ||
          phase1::LoadU32(frame.payload, 16) != static_cast<uint32_t>(getppid()) ||
          phase1::LoadU32(frame.payload, 20) != static_cast<uint32_t>(getpid())) {
        Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", "Invalid initial helper hello");
        return false;
      }
      state->session = frame.header.session;
      state->generation = frame.header.generation;
      state->helperPid = phase1::LoadU32(frame.payload, 16);
      state->peer = std::make_unique<phase1::PeerValidator>(state->session, state->generation);
      if (state->peer->Accept(frame.header) != phase1::ProtocolError::None) {
        Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", "Invalid initial helper correlation");
        return false;
      }
      state->helloReceived = true;
      std::copy(frame.payload.begin(), frame.payload.begin() + 16, state->nonce.begin());
      napi_value event;
      if (!AppendEvent(env, events, eventIndex, "hello", &event) ||
          !SetBigInt(env, event, "session", state->session) ||
          !SetBigInt(env, event, "generation", state->generation) ||
          !SetNumber(env, event, "helperPid", static_cast<double>(state->helperPid)))
        return false;
      continue;
    }

    error = state->peer->Accept(frame.header);
    if (error != phase1::ProtocolError::None) {
      Poison(env, state, "ERR_NATIVE_HELPER_STALE", phase1::ProtocolErrorName(error));
      return false;
    }
    napi_value event;
    if (frame.header.kind == phase1::MessageKind::ShutdownRequest) {
      if (!state->helloAckSent) {
        Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL",
               "Shutdown request arrived before hello acknowledgement");
        return false;
      }
      if (!AppendEvent(env, events, eventIndex, "shutdown-request", &event) ||
          !SetNumber(env, event, "reason", phase1::LoadU32(frame.payload, 0)))
        return false;
    } else if (frame.header.kind == phase1::MessageKind::ProtocolError) {
      if (!AppendEvent(env, events, eventIndex, "protocol-error", &event) ||
          !SetNumber(env, event, "code", phase1::LoadU32(frame.payload, 0)))
        return false;
    } else {
      Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", "Unexpected helper message kind");
      return false;
    }
  }
  return true;
}

napi_value Poll(napi_env env, napi_callback_info info) {
  TransportState *state = Unwrap(env, info);
  if (!state) return nullptr;
  napi_value events;
  if (!Check(env, napi_create_array(env, &events), "Could not allocate transport event list"))
    return nullptr;
  uint32_t eventIndex = 0;
  if (state->eof) return events;
  if (!FlushOrPoison(env, state)) return nullptr;
  if (!DecodeAvailable(env, state, events, &eventIndex)) return nullptr;

  bool sawEof = false;
  std::array<uint8_t, 2048> bytes{};
  for (size_t attempt = 0; attempt < 32 && eventIndex < 64; attempt++) {
    size_t remaining = phase1::kMaximumBufferedReadBytes - state->decoder.bufferedBytes();
    if (remaining == 0)
      return Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", "read buffer limit reached");
    size_t capacity = std::min(bytes.size(), remaining);
    ssize_t count = read(state->descriptor, bytes.data(), capacity);
    if (count > 0) {
      phase1::ProtocolError error =
          state->decoder.Append(std::span(bytes.data(), static_cast<size_t>(count)));
      if (error != phase1::ProtocolError::None)
        return Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL",
                      phase1::ProtocolErrorName(error));
      if (!DecodeAvailable(env, state, events, &eventIndex)) return nullptr;
      continue;
    }
    if (count == 0) {
      sawEof = true;
      break;
    }
    if (errno == EINTR) continue;
    if (errno == EAGAIN || errno == EWOULDBLOCK) break;
    if (errno == ECONNRESET) {
      sawEof = true;
      break;
    }
    return Poison(env, state, "ERR_NATIVE_HELPER_IO", std::strerror(errno));
  }

  if (sawEof) {
    if (state->decoder.bufferedBytes() != 0)
      return Poison(env, state, "ERR_NATIVE_HELPER_PROTOCOL", "truncated frame at EOF");
    state->eof = true;
    CloseDescriptor(state);
    if (!state->eofReported) {
      napi_value event;
      if (!AppendEvent(env, events, &eventIndex, "eof", &event)) return nullptr;
      state->eofReported = true;
    }
  }
  return events;
}

napi_value SendHelloAck(napi_env env, napi_callback_info info) {
  TransportState *state = Unwrap(env, info);
  if (!state) return nullptr;
  if (state->helloAckSent) {
    Throw(env, "ERR_NATIVE_HELPER_STATE", "Hello acknowledgement was already sent");
    return nullptr;
  }
  if (!Enqueue(env, state, phase1::MessageKind::HelloAck, state->nonce)) return nullptr;
  state->helloAckSent = true;
  return Undefined(env);
}

napi_value SendHeartbeat(napi_env env, napi_callback_info info) {
  napi_value arguments[2];
  size_t count = 0;
  TransportState *state = Unwrap(env, info, 2, arguments, &count);
  if (!state) return nullptr;
  if (!state->helloAckSent) {
    Throw(env, "ERR_NATIVE_HELPER_STATE", "Heartbeat cannot precede hello acknowledgement");
    return nullptr;
  }
  uint64_t counter = 0;
  uint64_t monotonicNanoseconds = 0;
  if (count != 2 || !ReadBigInt(env, arguments[0], &counter) ||
      !ReadBigInt(env, arguments[1], &monotonicNanoseconds) || counter == 0) {
    Throw(env, "ERR_NATIVE_HELPER_ARGUMENT",
          "sendHeartbeat(counter, monotonicNanoseconds) requires two lossless bigint values and a nonzero counter");
    return nullptr;
  }
  std::array<uint8_t, 16> payload{};
  phase1::StoreU64(payload, 0, counter);
  phase1::StoreU64(payload, 8, monotonicNanoseconds);
  if (!Enqueue(env, state, phase1::MessageKind::Heartbeat, payload)) return nullptr;
  return Undefined(env);
}

napi_value SendShutdownAck(napi_env env, napi_callback_info info) {
  napi_value argument;
  size_t count = 0;
  TransportState *state = Unwrap(env, info, 1, &argument, &count);
  if (!state) return nullptr;
  if (!state->helloAckSent) {
    Throw(env, "ERR_NATIVE_HELPER_STATE", "Shutdown acknowledgement cannot precede hello acknowledgement");
    return nullptr;
  }
  uint64_t lastHeartbeat = 0;
  if (count != 1 || !ReadBigInt(env, argument, &lastHeartbeat)) {
    Throw(env, "ERR_NATIVE_HELPER_ARGUMENT", "sendShutdownAck requires one lossless bigint counter");
    return nullptr;
  }
  std::array<uint8_t, 8> payload{};
  phase1::StoreU64(payload, 0, lastHeartbeat);
  if (!Enqueue(env, state, phase1::MessageKind::ShutdownAck, payload)) return nullptr;
  return Undefined(env);
}

napi_value Status(napi_env env, napi_callback_info info) {
  TransportState *state = Unwrap(env, info);
  if (!state) return nullptr;
  napi_value result;
  int descriptorFlags = state->descriptor >= 0 ? fcntl(state->descriptor, F_GETFD) : -1;
  bool closeOnExec = descriptorFlags >= 0 && (descriptorFlags & FD_CLOEXEC) != 0;
  if (!Check(env, napi_create_object(env, &result), "Could not allocate transport status") ||
      !SetBool(env, result, "helloReceived", state->helloReceived) ||
      !SetBool(env, result, "helloAckSent", state->helloAckSent) ||
      !SetBool(env, result, "eof", state->eof) ||
      !SetNumber(env, result, "queuedFrames", state->writes.queuedFrames()) ||
      !SetNumber(env, result, "queuedBytes", state->writes.queuedBytes()) ||
      !SetBool(env, result, "closeOnExec", closeOnExec))
    return nullptr;
  if (state->helloReceived &&
      (!SetBigInt(env, result, "session", state->session) ||
       !SetBigInt(env, result, "generation", state->generation)))
    return nullptr;
  return result;
}

napi_value Dispose(napi_env env, napi_callback_info info) {
  size_t count = 0;
  napi_value receiver;
  if (!Check(env, napi_get_cb_info(env, info, &count, nullptr, &receiver, nullptr),
             "Could not read dispose call"))
    return nullptr;
  TransportState *state = nullptr;
  if (!Check(env, napi_unwrap(env, receiver, reinterpret_cast<void **>(&state)),
             "Could not unwrap transport state"))
    return nullptr;
  CloseState(state);
  return Undefined(env);
}

bool ValidateInheritedSocket(std::string *error) {
  int type = 0;
  socklen_t typeLength = sizeof(type);
  if (getsockopt(phase1::kInheritedTransportFd, SOL_SOCKET, SO_TYPE, &type, &typeLength) != 0 ||
      type != SOCK_STREAM) {
    *error = "Inherited descriptor is not a stream socket";
    return false;
  }
  sockaddr_storage peer{};
  socklen_t peerLength = sizeof(peer);
  if (getpeername(phase1::kInheritedTransportFd, reinterpret_cast<sockaddr *>(&peer),
                  &peerLength) != 0 ||
      peer.ss_family != AF_UNIX) {
    *error = "Inherited descriptor is not a connected local socket";
    return false;
  }
  return true;
}

napi_value OpenPhase1Transport(napi_env env, napi_callback_info) {
  if (!pthread_main_np()) {
    Throw(env, "ERR_NATIVE_HELPER_THREAD", "Native helper transport must open on the process main thread");
    return nullptr;
  }
  const char *launchMarker = std::getenv("YORE_NATIVE_HELPER_PHASE1");
  if (!launchMarker || std::strcmp(launchMarker, "1") != 0) {
    Throw(env, "ERR_NATIVE_HELPER_LAUNCH", "Native helper launch marker is unavailable");
    return nullptr;
  }
  bool expected = false;
  if (!processTransportClaimed.compare_exchange_strong(expected, true)) {
    Throw(env, "ERR_NATIVE_HELPER_CLAIMED", "Native helper transport was already claimed in this process");
    return nullptr;
  }
  std::string validationError;
  if (!ValidateInheritedSocket(&validationError)) {
    Throw(env, "ERR_NATIVE_HELPER_FD", validationError);
    return nullptr;
  }
  int descriptor = fcntl(phase1::kInheritedTransportFd, F_DUPFD_CLOEXEC, 4);
  if (descriptor < 0) {
    Throw(env, "ERR_NATIVE_HELPER_FD", "Could not duplicate native helper transport close-on-exec");
    return nullptr;
  }
  close(phase1::kInheritedTransportFd);
  std::string setupError;
  if (!phase1::SetNonBlockingSocket(descriptor, &setupError)) {
    close(descriptor);
    Throw(env, "ERR_NATIVE_HELPER_FD", setupError);
    return nullptr;
  }

  auto *state = new TransportState();
  state->descriptor = descriptor;
  napi_value object;
  if (!Check(env, napi_create_object(env, &object), "Could not allocate transport object")) {
    CloseState(state);
    delete state;
    return nullptr;
  }
  napi_property_descriptor methods[] = {
      {"poll", nullptr, Poll, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sendHelloAck", nullptr, SendHelloAck, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sendHeartbeat", nullptr, SendHeartbeat, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"sendShutdownAck", nullptr, SendShutdownAck, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"status", nullptr, Status, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"dispose", nullptr, Dispose, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (!Check(env,
             napi_define_properties(env, object, sizeof(methods) / sizeof(methods[0]), methods),
             "Could not define finite transport operations")) {
    CloseState(state);
    delete state;
    return nullptr;
  }
  if (!Check(env, napi_add_env_cleanup_hook(env, EnvironmentCleanup, state),
             "Could not register transport environment cleanup")) {
    CloseState(state);
    delete state;
    return nullptr;
  }
  state->cleanupRegistered = true;
  if (!Check(env, napi_wrap(env, object, state, FinalizeTransport, nullptr, nullptr),
             "Could not attach transport state")) {
    napi_remove_env_cleanup_hook(env, EnvironmentCleanup, state);
    CloseState(state);
    delete state;
    return nullptr;
  }
  return object;
}

napi_value OpenPhase2PatternTransport(napi_env env, napi_callback_info info) {
  return yore::native::phase2::addon::OpenPatternTransport(
      env, info, &processTransportClaimed);
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor descriptors[] = {
      {"openPhase1Transport", nullptr, OpenPhase1Transport, nullptr, nullptr,
       nullptr, napi_default, nullptr},
      {"openPhase2PatternTransport", nullptr, OpenPhase2PatternTransport,
       nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(env, exports,
                             sizeof(descriptors) / sizeof(descriptors[0]),
                             descriptors) != napi_ok) {
    Throw(env, "ERR_NATIVE_HELPER_NAPI", "Could not define transport module operation");
    return nullptr;
  }
  return exports;
}
