#include "phase2-pattern-helper.h"

#include "helper-process.h"
#include "phase2-pattern.h"
#include "phase2-state.h"
#include "transport-core.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <new>
#include <poll.h>
#include <set>
#include <string>
#include <thread>
#include <variant>
#include <vector>

#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

namespace yore::native::phase2::helper {

namespace wire = yore::native::transport;
namespace process = yore::native::helper;

namespace {

using Clock = std::chrono::steady_clock;

constexpr uint16_t kHello = 1;
constexpr uint16_t kHelloAck = 2;
constexpr uint16_t kHeartbeat = 3;
constexpr uint16_t kShutdownRequest = 4;
constexpr uint16_t kShutdownAck = 5;
constexpr uint64_t kFirstGeneration = 1;
constexpr uint64_t kSecondGeneration = 2;
constexpr uint64_t kExpectedFramesPerGeneration = 4;

struct HelperPool {
  PatternPool pool;
  bool offerQueued = false;
  bool accepted = false;
  uint64_t verifiedFrames = 0;
  std::vector<FrameCommit> ready;
};

uint64_t RandomNonzeroU64() {
  uint64_t value = 0;
  while (value == 0)
    arc4random_buf(&value, sizeof(value));
  return value;
}

std::array<uint8_t, 16> RandomNonce() {
  std::array<uint8_t, 16> value{};
  arc4random_buf(value.data(), value.size());
  return value;
}

std::string JsonEscape(const std::string &value) {
  std::string output;
  output.reserve(value.size() + 8);
  for (unsigned char byte : value) {
    if (byte == '\\')
      output += "\\\\";
    else if (byte == '"')
      output += "\\\"";
    else if (byte == '\n')
      output += "\\n";
    else if (byte >= 0x20)
      output.push_back(static_cast<char>(byte));
  }
  return output;
}

SurfaceOffer MakeOffer(uint64_t generation) {
  uint32_t width = generation == kFirstGeneration ? 64 : 96;
  uint32_t height = generation == kFirstGeneration ? 48 : 64;
  double scale = generation == kFirstGeneration ? 1.0 : 2.0;
  SlotLayout layout;
  CodecError computed = ComputeSlotLayout(
      width, height, static_cast<uint32_t>(getpagesize()), &layout);
  if (computed != CodecError::None)
    return {};
  return {generation,
          std::bit_cast<uint64_t>(static_cast<double>(width) / scale),
          std::bit_cast<uint64_t>(static_cast<double>(height) / scale),
          std::bit_cast<uint64_t>(scale),
          layout,
          kSlotCount};
}

wire::Error TryEnqueue(wire::BoundedWriteQueue *writes, uint64_t session,
                       uint64_t transportGeneration, uint64_t *nextSequence,
                       uint16_t kind, std::span<const uint8_t> payload,
                       std::vector<wire::OwnedDescriptor> descriptors = {}) {
  wire::Header header{wire::Phase2PatternPolicy().version(),
                      kind,
                      0,
                      static_cast<uint32_t>(payload.size()),
                      session,
                      transportGeneration,
                      *nextSequence};
  wire::Error error = wire::Error::IoError;
  std::vector<uint8_t> encoded;
  try {
    encoded = wire::EncodeEnvelope(wire::Phase2PatternPolicy(), header, payload,
                                   &error);
  } catch (const std::bad_alloc &) {
    return wire::Error::QueueLimit;
  }
  if (error != wire::Error::None)
    return error;
  wire::OutboundEnvelope outbound{std::move(encoded), std::move(descriptors)};
  error = writes->TryEnqueue(&outbound);
  if (error == wire::Error::None)
    (*nextSequence)++;
  return error;
}

bool ValidateInbound(const wire::Header &header, uint64_t session,
                     uint64_t transportGeneration,
                     uint64_t *lastInboundSequence) {
  if (header.session != session || header.generation != transportGeneration ||
      header.sequence <= *lastInboundSequence)
    return false;
  *lastInboundSequence = header.sequence;
  return true;
}

} // namespace

PatternResult RunPatternSupervisor(const PatternOptions &options,
                                   const std::string &bunPath,
                                   const std::string &scriptPath,
                                   const std::string &addonPath) {
  const auto startedAt = Clock::now();
  PatternResult result;
  process::ChildProcess child;
  if (!process::LaunchChild(
          bunPath, scriptPath, addonPath, options.childEvidence,
          options.childTerminalHoldMilliseconds,
          "YORE_NATIVE_HELPER_PHASE2_PATTERN", &child, &result.detail))
    return result;
  result.childPid = child.pid;

  const uint64_t session = RandomNonzeroU64();
  const uint64_t transportGeneration = RandomNonzeroU64();
  const std::array<uint8_t, 16> nonce = RandomNonce();
  uint64_t nextSequence = 1;
  uint64_t lastInboundSequence = 0;
  wire::BoundedWriteQueue writes(wire::Phase2PatternPolicy());
  wire::ExactSocketReader reader(wire::Phase2PatternPolicy());
  HelperSurfaceState surfaces;
  std::map<uint64_t, std::unique_ptr<HelperPool>> pools;
  std::set<uint64_t> retireReady;
  uint64_t mappedBytes = 0;
  uint64_t stagingMappedBytes = 0;
  bool fatal = false;
  bool childReaped = false;
  bool eof = false;

  auto fail = [&](const std::string &classification,
                  const std::string &detail) {
    if (!fatal) {
      result.classification = classification;
      result.detail = detail;
    }
    fatal = true;
  };

  auto queueControl = [&](uint16_t kind, std::span<const uint8_t> payload) {
    wire::Error queued = TryEnqueue(&writes, session, transportGeneration,
                                    &nextSequence, kind, payload);
    if (queued != wire::Error::None) {
      fail("protocol-error", wire::ErrorName(queued));
      return false;
    }
    return true;
  };

  std::array<uint8_t, 24> hello{};
  std::copy(nonce.begin(), nonce.end(), hello.begin());
  wire::StoreU32(hello, 16, static_cast<uint32_t>(getpid()));
  wire::StoreU32(hello, 20, static_cast<uint32_t>(child.pid));
  queueControl(kHello, hello);
  std::printf("PHASE2_READY {\"schema\":1,\"helperPid\":%d,\"childPid\":%d,"
              "\"session\":\"%llu\",\"generation\":\"%llu\"}\n",
              getpid(), child.pid, static_cast<unsigned long long>(session),
              static_cast<unsigned long long>(transportGeneration));
  std::fflush(stdout);

  auto createPool = [&](uint64_t generation) {
    if (pools.contains(generation) || pools.size() >= 2)
      return false;
    SurfaceOffer offer = MakeOffer(generation);
    CodecError validOffer = ValidateSurfaceOffer(offer);
    if (validOffer != CodecError::None) {
      fail("mapping-error", CodecErrorName(validOffer));
      return false;
    }
    if (offer.layout.mappingBytes > kMaximumMappedBytes / kSlotCount) {
      fail("mapping-cap", "Surface pool arithmetic exceeds mapped byte cap");
      return false;
    }
    uint64_t poolBytes = offer.layout.mappingBytes * kSlotCount;
    if (mappedBytes > kMaximumMappedBytes ||
        stagingMappedBytes > kMaximumMappedBytes - mappedBytes ||
        poolBytes > kMaximumMappedBytes - mappedBytes - stagingMappedBytes) {
      fail("mapping-cap", "Mapped byte cap exceeded before allocation");
      return false;
    }
    stagingMappedBytes += poolBytes;
    struct StagingReservation {
      uint64_t *bytes;
      uint64_t reserved;
      ~StagingReservation() { *bytes -= reserved; }
    } reservation{&stagingMappedBytes, poolBytes};

    PatternPool pool;
    std::string ioError;
    CodecError created = PatternPool::CreateHelperOwned(offer, &pool, &ioError);
    if (created != CodecError::None) {
      fail("mapping-error",
           ioError.empty() ? CodecErrorName(created) : ioError);
      return false;
    }
    if (pool.mappedBytes() != poolBytes) {
      fail("mapping-cap", "Created pool differs from reserved byte count");
      return false;
    }
    StateError offered = surfaces.Offer(generation);
    if (offered != StateError::None) {
      fail("state-error", StateErrorName(offered));
      return false;
    }
    try {
      auto value = std::make_unique<HelperPool>();
      value->pool = std::move(pool);
      pools.emplace(generation, std::move(value));
    } catch (const std::bad_alloc &) {
      fail("mapping-cap", "Could not retain helper pool");
      return false;
    }
    mappedBytes += poolBytes;
    result.peakMappedBytes = std::max(result.peakMappedBytes, mappedBytes);
    return true;
  };

  auto queueOffers = [&]() {
    for (auto &[generation, value] : pools) {
      if (value->offerQueued)
        continue;
      CodecError codec = CodecError::None;
      std::vector<uint8_t> payload;
      std::vector<wire::OwnedDescriptor> descriptors;
      try {
        payload = EncodeSurfaceOffer(value->pool.offer(), &codec);
      } catch (const std::bad_alloc &) {
        codec = CodecError::CapacityExceeded;
      }
      std::string ioError;
      if (codec == CodecError::None)
        codec = value->pool.DuplicateDescriptors(&descriptors, &ioError);
      if (codec != CodecError::None) {
        fail("mapping-error",
             ioError.empty() ? CodecErrorName(codec) : ioError);
        return;
      }
      wire::Error queued =
          TryEnqueue(&writes, session, transportGeneration, &nextSequence,
                     static_cast<uint16_t>(MessageKind::SurfaceOffer), payload,
                     std::move(descriptors));
      if (queued == wire::Error::QueueLimit)
        return;
      if (queued != wire::Error::None) {
        fail("protocol-error", wire::ErrorName(queued));
        return;
      }
      value->offerQueued = true;
      result.surfaceOffers++;
      (void)generation;
    }
  };

  auto drainSurfaceOutbound = [&]() {
    while (const HelperOutbound *outbound = surfaces.NextOutbound()) {
      uint16_t kind = 0;
      CodecError codec = CodecError::None;
      std::vector<uint8_t> payload;
      try {
        if (const auto *release = std::get_if<FrameRelease>(outbound)) {
          kind = static_cast<uint16_t>(MessageKind::FrameRelease);
          payload = EncodeFrameRelease(*release, &codec);
        } else if (const auto *request =
                       std::get_if<RetireRequestValue>(outbound)) {
          kind = static_cast<uint16_t>(MessageKind::RetireRequest);
          payload = EncodeRetireRequest(*request, &codec);
        } else {
          kind = static_cast<uint16_t>(MessageKind::SurfaceRetire);
          payload = EncodeRetireValue(std::get<RetireValue>(*outbound), &codec);
        }
      } catch (const std::bad_alloc &) {
        codec = CodecError::CapacityExceeded;
      }
      if (codec != CodecError::None) {
        fail("codec-error", CodecErrorName(codec));
        return;
      }
      wire::Error queued = TryEnqueue(&writes, session, transportGeneration,
                                      &nextSequence, kind, payload);
      if (queued == wire::Error::QueueLimit)
        return;
      if (queued != wire::Error::None) {
        fail("protocol-error", wire::ErrorName(queued));
        return;
      }
      if (std::holds_alternative<FrameRelease>(*outbound))
        result.frameReleases++;
      else if (std::holds_alternative<RetireValue>(*outbound))
        result.surfaceRetirements++;
      StateError confirmed = surfaces.ConfirmOutboundEnqueued();
      if (confirmed != StateError::None) {
        fail("state-error", StateErrorName(confirmed));
        return;
      }
    }
  };

  auto queueReadyRetires = [&]() {
    std::vector<uint64_t> completed;
    for (uint64_t generation : retireReady) {
      StateError queued = surfaces.QueueSurfaceRetire(generation);
      if (queued == StateError::None)
        completed.push_back(generation);
      else if (queued != StateError::ReleasesRemain &&
               queued != StateError::ConsumersRemain &&
               queued != StateError::QueueFull) {
        fail("state-error", StateErrorName(queued));
        return;
      }
    }
    for (uint64_t generation : completed)
      retireReady.erase(generation);
  };

  auto requestRetire = [&](uint64_t generation, RetireReason reason) {
    StateError requested = surfaces.RequestRetire(generation, reason);
    if (requested != StateError::None) {
      fail("state-error", StateErrorName(requested));
      return false;
    }
    return true;
  };

  auto processCommit = [&](const FrameCommit &commit) {
    auto found = pools.find(commit.surfaceGeneration);
    if (found == pools.end() || !found->second->accepted) {
      fail("state-error", "Commit for unavailable surface");
      return;
    }
    uint64_t actual = 0;
    uint64_t expected = 0;
    CodecError verified = found->second->pool.VerifyPublishedPattern(
        commit.slot, commit.frameSequence, &actual, &expected);
    if (verified != CodecError::None) {
      result.checksumMismatches++;
      fail("checksum-error", CodecErrorName(verified));
      return;
    }
    StateError received = surfaces.ReceiveCommit(commit);
    if (received != StateError::None) {
      fail("state-error", StateErrorName(received));
      return;
    }
    found->second->verifiedFrames++;
    result.verifiedFrames++;
    found->second->ready.push_back(commit);

    if (commit.surfaceGeneration == kFirstGeneration &&
        found->second->verifiedFrames == 3) {
      StateError first = surfaces.SupersedeReady(found->second->ready[0]);
      StateError second = surfaces.SupersedeReady(found->second->ready[1]);
      StateError retained = surfaces.RetainConsumer(commit);
      StateError installed = surfaces.InstallCurrent(commit);
      StateError dropped = surfaces.DropConsumer(commit);
      if (first != StateError::None || second != StateError::None ||
          retained != StateError::None || installed != StateError::None ||
          dropped != StateError::None) {
        if (!fatal)
          fail("state-error", "Could not display first pattern generation");
      }
    } else if (commit.surfaceGeneration == kFirstGeneration &&
               found->second->verifiedFrames == kExpectedFramesPerGeneration) {
      StateError retained = surfaces.RetainConsumer(commit);
      StateError installed = surfaces.InstallCurrent(commit);
      StateError dropped = surfaces.DropConsumer(commit);
      if (retained != StateError::None || installed != StateError::None ||
          dropped != StateError::None || !createPool(kSecondGeneration) ||
          !requestRetire(kFirstGeneration, RetireReason::Replaced)) {
        if (!fatal)
          fail("state-error", "Could not replace first pattern generation");
      }
    } else if (commit.surfaceGeneration == kSecondGeneration) {
      if (found->second->verifiedFrames == 1) {
        StateError retained = surfaces.RetainConsumer(commit);
        StateError installed = surfaces.InstallCurrent(commit);
        StateError dropped = surfaces.DropConsumer(commit);
        if (retained != StateError::None || installed != StateError::None ||
            dropped != StateError::None)
          fail("state-error", "Could not install replacement pattern frame");
      } else if (found->second->verifiedFrames == 3) {
        StateError superseded =
            surfaces.SupersedeReady(found->second->ready[1]);
        StateError retained = surfaces.RetainConsumer(commit);
        StateError installed = surfaces.InstallCurrent(commit);
        StateError dropped = surfaces.DropConsumer(commit);
        if (superseded != StateError::None || retained != StateError::None ||
            installed != StateError::None || dropped != StateError::None) {
          if (!fatal)
            fail("state-error", "Could not display second pattern generation");
        }
      } else if (found->second->verifiedFrames ==
                 kExpectedFramesPerGeneration) {
        StateError retained = surfaces.RetainConsumer(commit);
        StateError installed = surfaces.InstallCurrent(commit);
        StateError dropped = surfaces.DropConsumer(commit);
        if (retained != StateError::None || installed != StateError::None ||
            dropped != StateError::None ||
            !requestRetire(kSecondGeneration, RetireReason::Shutdown)) {
          if (!fatal)
            fail("state-error", "Could not retire second pattern generation");
          return;
        }
        StateError teardown =
            surfaces.ConfirmConsumersDroppedForTeardown(kSecondGeneration);
        if (teardown != StateError::None && teardown != StateError::QueueFull)
          fail("state-error", StateErrorName(teardown));
      }
    }
  };

  auto handleInbound = [&](wire::InboundEnvelope inbound) {
    const wire::Header &header = inbound.envelope.header;
    if (!ValidateInbound(header, session, transportGeneration,
                         &lastInboundSequence)) {
      fail("stale-peer-value", "Invalid pattern correlation");
      return;
    }
    if (!inbound.descriptors.empty()) {
      fail("protocol-error", "Unexpected child descriptors");
      return;
    }
    if (!result.helloAck) {
      if (header.kind != kHelloAck || inbound.envelope.payload.size() != 16 ||
          !std::equal(inbound.envelope.payload.begin(),
                      inbound.envelope.payload.end(), nonce.begin())) {
        fail("protocol-error", "Invalid hello acknowledgement");
        return;
      }
      result.helloAck = true;
      createPool(kFirstGeneration);
      return;
    }
    if (header.kind == kHeartbeat) {
      uint64_t counter = wire::LoadU64(inbound.envelope.payload, 0);
      if (counter <= result.lastHeartbeat) {
        fail("protocol-error", "Non-increasing heartbeat");
        return;
      }
      result.lastHeartbeat = counter;
      result.heartbeats++;
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceAccept)) {
      uint64_t generation = 0;
      CodecError decoded =
          DecodeGeneration(inbound.envelope.payload, &generation);
      auto found = pools.find(generation);
      if (decoded != CodecError::None || found == pools.end() ||
          found->second->accepted ||
          surfaces.AcceptOffer(generation) != StateError::None) {
        fail("state-error", "Invalid surface acceptance");
        return;
      }
      std::string unlinkError;
      CodecError transferred =
          found->second->pool.MarkTransferred(&unlinkError);
      if (transferred != CodecError::None) {
        fail("mapping-error",
             unlinkError.empty() ? CodecErrorName(transferred) : unlinkError);
        return;
      }
      found->second->accepted = true;
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceReject)) {
      SurfaceRejectValue rejected;
      CodecError decoded =
          DecodeSurfaceReject(inbound.envelope.payload, &rejected);
      fail("surface-rejected", decoded == CodecError::None
                                   ? std::to_string(rejected.surfaceGeneration)
                                   : CodecErrorName(decoded));
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::FrameCommit)) {
      FrameCommit commit;
      CodecError decoded = DecodeFrameCommit(inbound.envelope.payload, &commit);
      if (decoded != CodecError::None) {
        fail("codec-error", CodecErrorName(decoded));
        return;
      }
      processCommit(commit);
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::RetireReady)) {
      RetireValue ready;
      CodecError decoded = DecodeRetireValue(inbound.envelope.payload, &ready);
      StateError accepted = decoded == CodecError::None
                                ? surfaces.ReceiveRetireReady(ready)
                                : StateError::InvalidTransition;
      if (accepted != StateError::None) {
        fail("state-error", decoded == CodecError::None
                                ? StateErrorName(accepted)
                                : CodecErrorName(decoded));
        return;
      }
      retireReady.insert(ready.surfaceGeneration);
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceReleased)) {
      uint64_t generation = 0;
      CodecError decoded =
          DecodeGeneration(inbound.envelope.payload, &generation);
      auto found = pools.find(generation);
      if (decoded != CodecError::None || found == pools.end() ||
          surfaces.ReceiveSurfaceReleased(generation) != StateError::None) {
        fail("state-error", "Invalid surface released acknowledgement");
        return;
      }
      mappedBytes -= found->second->pool.mappedBytes();
      pools.erase(found);
      if (generation == kSecondGeneration && pools.empty() &&
          result.verifiedFrames == 2 * kExpectedFramesPerGeneration) {
        std::array<uint8_t, 4> payload{};
        wire::StoreU32(payload, 0, 1);
        if (queueControl(kShutdownRequest, payload))
          result.shutdownRequested = true;
      }
      return;
    }
    if (header.kind == kShutdownAck && result.shutdownRequested) {
      uint64_t heartbeat = wire::LoadU64(inbound.envelope.payload, 0);
      if (heartbeat != result.lastHeartbeat) {
        fail("protocol-error", "Shutdown heartbeat mismatch");
        return;
      }
      result.shutdownAck = true;
      return;
    }
    fail("protocol-error", "Unexpected child message kind");
  };

  const auto deadline =
      startedAt + std::chrono::milliseconds(options.deadlineMilliseconds);
  while (!fatal && Clock::now() < deadline && !(eof && childReaped)) {
    queueOffers();
    drainSurfaceOutbound();
    queueReadyRetires();
    drainSurfaceOutbound();
    if (fatal)
      break;

    wire::FlushResult flushed = writes.Flush(child.socket);
    if (flushed == wire::FlushResult::Error) {
      fail("transport-error", "Write failed");
      break;
    }
    short requested = POLLIN;
    if (writes.queuedBytes() != 0)
      requested |= POLLOUT;
    pollfd descriptor{child.socket, requested, 0};
    int polled = -1;
    for (size_t interrupted = 0; interrupted < 16 && Clock::now() < deadline;
         interrupted++) {
      polled = poll(&descriptor, 1, 10);
      if (polled >= 0 || errno != EINTR)
        break;
    }
    if (polled < 0) {
      fail("transport-error", std::strerror(errno));
      break;
    }

    for (size_t attempts = 0; attempts < 64 && !fatal && !eof; attempts++) {
      wire::InboundEnvelope inbound;
      bool available = false;
      wire::Error next = reader.Next(&inbound, &available);
      if (next != wire::Error::None) {
        fail("protocol-error", wire::ErrorName(next));
        break;
      }
      if (available) {
        handleInbound(std::move(inbound));
        continue;
      }
      wire::ReceiveResult received = reader.Receive(child.socket);
      if (received == wire::ReceiveResult::Error) {
        fail("protocol-error", wire::ErrorName(reader.terminalError()));
        break;
      }
      if (received == wire::ReceiveResult::WouldBlock)
        break;
      if (received == wire::ReceiveResult::CleanEof) {
        eof = true;
        result.cleanEof = true;
        break;
      }
    }

    if (!childReaped) {
      int status = -1;
      pid_t waited = waitpid(child.pid, &status, WNOHANG);
      if (waited == child.pid) {
        childReaped = true;
        result.childStatus = status;
      } else if (waited < 0 && errno != EINTR) {
        fail("wait-error", std::strerror(errno));
      }
    }
    if (eof && !childReaped)
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }

  if (!fatal && Clock::now() >= deadline)
    fail("deadline", "Pattern supervisor deadline expired");
  close(child.socket);
  if (!childReaped)
    process::ReapOrTerminate(child.pid, &result.childStatus);
  pools.clear();
  mappedBytes = 0;
  result.elapsedMilliseconds = static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() -
                                                            startedAt)
          .count());
  bool exitedNormally =
      WIFEXITED(result.childStatus) && WEXITSTATUS(result.childStatus) == 0;
  if (!fatal && result.helloAck && result.verifiedFrames == 8 &&
      result.checksumMismatches == 0 && result.frameReleases == 8 &&
      result.surfaceOffers == 2 && result.surfaceRetirements == 2 &&
      result.shutdownRequested && result.shutdownAck && result.cleanEof &&
      exitedNormally) {
    result.classification = "graceful-pattern-shutdown";
    result.detail.clear();
  } else if (!fatal) {
    result.classification = "child-crash-or-eof";
    result.detail = "Pattern child exited before complete terminal state";
  }
  return result;
}

void PrintPatternResult(const PatternResult &result) {
  std::printf("PHASE2_RESULT {\"schema\":1,\"classification\":\"%s\","
              "\"detail\":\"%s\",\"helperPid\":%d,\"childPid\":%d,"
              "\"verifiedFrames\":%llu,\"checksumMismatches\":%llu,"
              "\"frameReleases\":%llu,\"surfaceOffers\":%llu,"
              "\"surfaceRetirements\":%llu,\"heartbeats\":%llu,"
              "\"lastHeartbeat\":%llu,\"peakMappedBytes\":%llu,"
              "\"elapsedMilliseconds\":%llu,\"helloAck\":%s,"
              "\"shutdownRequested\":%s,\"shutdownAck\":%s,"
              "\"cleanEof\":%s,\"childStatus\":%d}\n",
              JsonEscape(result.classification).c_str(),
              JsonEscape(result.detail).c_str(), getpid(), result.childPid,
              static_cast<unsigned long long>(result.verifiedFrames),
              static_cast<unsigned long long>(result.checksumMismatches),
              static_cast<unsigned long long>(result.frameReleases),
              static_cast<unsigned long long>(result.surfaceOffers),
              static_cast<unsigned long long>(result.surfaceRetirements),
              static_cast<unsigned long long>(result.heartbeats),
              static_cast<unsigned long long>(result.lastHeartbeat),
              static_cast<unsigned long long>(result.peakMappedBytes),
              static_cast<unsigned long long>(result.elapsedMilliseconds),
              result.helloAck ? "true" : "false",
              result.shutdownRequested ? "true" : "false",
              result.shutdownAck ? "true" : "false",
              result.cleanEof ? "true" : "false", result.childStatus);
  std::fflush(stdout);
}

} // namespace yore::native::phase2::helper
