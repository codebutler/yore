#include "phase2-pattern-helper.h"

#include "helper-process.h"
#include "phase2-presentation.h"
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
#include <deque>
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

struct HelperPool {
  std::shared_ptr<PatternPool> pool;
  bool offerQueued = false;
  bool accepted = false;
  uint64_t verifiedFrames = 0;
  uint64_t installedFrames = 0;
  std::deque<FrameCommit> ready;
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

SurfaceOffer MakeOffer(uint64_t generation, const SurfaceGeometry &geometry) {
  SlotLayout layout;
  CodecError computed = ComputeSlotLayout(
      geometry.pixelWidth, geometry.pixelHeight,
      static_cast<uint32_t>(getpagesize()), &layout);
  if (computed != CodecError::None)
    return {};
  return {generation,
          std::bit_cast<uint64_t>(geometry.logicalWidth),
          std::bit_cast<uint64_t>(geometry.logicalHeight),
          std::bit_cast<uint64_t>(geometry.scale),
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

const char *StopReasonName(PresentationStopReason reason) {
  switch (reason) {
  case PresentationStopReason::WindowClose:
    return "sdl-window-close";
  case PresentationStopReason::Quit:
    return "sdl-quit";
  case PresentationStopReason::AppQuit:
    return "sdl-app-quit";
  case PresentationStopReason::None:
    return "none";
  }
  return "unknown";
}

} // namespace

BgraSurfaceSessionResult
RunBgraSurfaceSession(const BgraSurfaceSessionOptions &options,
                      const std::string &bunPath,
                      const std::string &scriptPath,
                      const std::string &addonPath) {
  const auto startedAt = Clock::now();
  BgraSurfaceSessionResult result;
  if (!options.presentation) {
    result.detail = "BGRA presentation bridge is unavailable";
    return result;
  }
  if (options.fixture.framesPerGeneration == 0 ||
      !options.fixture.resizeAfterFirstGeneration ||
      options.fixture.resizedLogicalWidth == 0 ||
      options.fixture.resizedLogicalHeight == 0 ||
      !options.fixture.captureAfterSecondGeneration ||
      !options.fixture.shutdownAfterCapture ||
      (options.fixture.invalidateAfterLiveIdle !=
       (options.fixture.liveIdleObservationMilliseconds > 0))) {
    result.detail = "Incomplete bounded BGRA session fixture";
    return result;
  }
  result.occludedNoDraw = options.occludedNoDraw;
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
  std::optional<FrameCommit> presentationInFlight;
  uint64_t presentationToken = 0;
  uint64_t nextPresentationToken = 1;
  bool resizeRequested = false;
  bool resizedGeometryReceived = false;
  bool resizeFailureInjected = false;
  bool installationFailureInjected = false;
  bool inFlightInstallationFailure = false;
  bool captureRequested = false;
  bool clearRequested = false;
  bool secondRetireRequested = false;
  bool replacementRejected = false;
  bool rejectedCapturePending = false;
  bool liveIdleBeginQueued = false;
  bool liveIdleInvalidationQueued = false;
  uint64_t liveIdlePresentedFramesStart = 0;
  uint64_t liveIdleVerifiedFramesStart = 0;
  std::optional<Clock::time_point> liveIdleStartedAt;
  std::optional<SurfaceGeometry> initialGeometry;
  std::optional<SurfaceGeometry> resizedGeometry;
  const std::string viewPngPath =
      options.viewPngPath.empty() ? options.childEvidence + ".native-view.png"
                                  : options.viewPngPath;
  result.viewPngPath = viewPngPath;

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

  auto createPool = [&](uint64_t generation,
                        const SurfaceGeometry &geometry) {
    if (pools.contains(generation) || pools.size() >= 2)
      return false;
    SurfaceOffer offer = MakeOffer(generation, geometry);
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

    std::shared_ptr<PatternPool> pool;
    try {
      pool = std::make_shared<PatternPool>();
    } catch (const std::bad_alloc &) {
      fail("mapping-cap", "Could not allocate staged surface pool");
      return false;
    }
    std::string ioError;
    CodecError created =
        PatternPool::CreateHelperOwned(offer, pool.get(), &ioError);
    if (created != CodecError::None) {
      fail("mapping-error",
           ioError.empty() ? CodecErrorName(created) : ioError);
      return false;
    }
    if (pool->mappedBytes() != poolBytes) {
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
        payload = EncodeSurfaceOffer(value->pool->offer(), &codec);
      } catch (const std::bad_alloc &) {
        codec = CodecError::CapacityExceeded;
      }
      std::string ioError;
      if (codec == CodecError::None)
        codec = value->pool->DuplicateDescriptors(&descriptors, &ioError);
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
        const char *outboundKind =
            std::holds_alternative<FrameRelease>(*outbound)
                ? "frame-release"
                : (std::holds_alternative<RetireRequestValue>(*outbound)
                       ? "retire-request"
                       : "surface-retire");
        fail("state-error", std::string("confirm-") + outboundKind + ":" +
                                StateErrorName(confirmed));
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
        fail("state-error", std::string("queue-retire:") +
                                StateErrorName(queued));
        return;
      }
    }
    for (uint64_t generation : completed)
      retireReady.erase(generation);
  };

  auto requestRetire = [&](uint64_t generation, RetireReason reason) {
    StateError requested = surfaces.RequestRetire(generation, reason);
    if (requested != StateError::None) {
      fail("state-error", std::string("request-retire:") +
                              StateErrorName(requested));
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
    CodecError verified = found->second->pool->VerifyPublishedFrame(
        commit.slot, commit.frameSequence, &actual);
    const uint64_t expected =
        options.fixture.verifyDeterministicPattern
            ? PatternChecksum(commit.surfaceGeneration, commit.frameSequence,
                              found->second->pool->offer().layout)
            : actual;
    if (verified != CodecError::None || actual != expected) {
      result.checksumMismatches++;
      fail("checksum-error", CodecErrorName(verified));
      return;
    }
    StateError received = surfaces.ReceiveCommit(commit);
    if (received != StateError::None) {
      fail("state-error", std::string("receive-commit:") +
                              StateErrorName(received));
      return;
    }
    found->second->verifiedFrames++;
    result.verifiedFrames++;
    found->second->ready.push_back(commit);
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
      if (initialGeometry)
        createPool(kFirstGeneration, *initialGeometry);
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
          found->second->pool->MarkTransferred(&unlinkError);
      if (transferred != CodecError::None) {
        fail("mapping-error",
             unlinkError.empty() ? CodecErrorName(transferred) : unlinkError);
        return;
      }
      found->second->accepted = true;
      if (generation == kSecondGeneration &&
          surfaces.mappedGenerations() == 2 &&
          !requestRetire(kFirstGeneration, RetireReason::Replaced))
        return;
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceReject)) {
      SurfaceRejectValue rejected;
      CodecError decoded =
          DecodeSurfaceReject(inbound.envelope.payload, &rejected);
      auto found = pools.find(rejected.surfaceGeneration);
      if (decoded != CodecError::None || found == pools.end() ||
          found->second->accepted ||
          surfaces.RejectOffer(rejected.surfaceGeneration) !=
              StateError::None) {
        fail("surface-rejected", decoded == CodecError::None
                                     ? "Invalid offered surface rejection"
                                     : CodecErrorName(decoded));
        return;
      }
      mappedBytes -= found->second->pool->mappedBytes();
      pools.erase(found);
      result.surfaceRejections++;
      if (rejected.surfaceGeneration == kFirstGeneration)
        fail("surface-rejected", "Initial surface allocation was rejected");
      else {
        replacementRejected = true;
        rejectedCapturePending = true;
      }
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
        fail("state-error",
             std::string("receive-retire-ready:") +
                 (decoded == CodecError::None ? StateErrorName(accepted)
                                              : CodecErrorName(decoded)));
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
      mappedBytes -= found->second->pool->mappedBytes();
      pools.erase(found);
      const uint64_t shutdownGeneration =
          replacementRejected ? kFirstGeneration : kSecondGeneration;
      const uint64_t expectedFrames = replacementRejected
                                          ? options.fixture.framesPerGeneration
                                          : 2 * options.fixture.framesPerGeneration +
                                                (options.fixture
                                                         .invalidateAfterLiveIdle
                                                     ? 1
                                                     : 0);
      if (generation == shutdownGeneration && pools.empty() &&
          options.fixture.shutdownAfterCapture &&
          result.verifiedFrames == expectedFrames) {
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

  auto queueMain = [&](MainCommand command, const char *detail) {
    if (options.presentation->QueueMain(std::move(command)))
      return true;
    fail("presentation-queue", detail);
    return false;
  };

  auto schedulePresentation = [&]() {
    if (presentationInFlight || fatal)
      return;
    for (auto &[generation, value] : pools) {
      if (!value->accepted || value->ready.empty())
        continue;
      FrameCommit commit = value->ready.front();
      value->ready.pop_front();
      StateError retained = surfaces.RetainConsumer(commit);
      if (retained != StateError::None) {
        fail("state-error", std::string("retain-consumer:") +
                                StateErrorName(retained));
        return;
      }
      MainCommand command;
      command.kind = MainCommandKind::PrepareFrame;
      command.token = nextPresentationToken++;
      command.commit = commit;
      command.pool = value->pool;
      command.injectPreparationFailure =
          generation == kSecondGeneration &&
          options.injectResizePreparationFailure && !resizeFailureInjected;
      if (command.injectPreparationFailure)
        resizeFailureInjected = true;
      inFlightInstallationFailure =
          generation == kSecondGeneration &&
          options.injectInstallationFailure && !installationFailureInjected;
      if (inFlightInstallationFailure)
        installationFailureInjected = true;
      presentationToken = command.token;
      presentationInFlight = commit;
      if (!queueMain(std::move(command), "Could not queue frame preparation")) {
        surfaces.DropConsumer(commit);
        presentationInFlight.reset();
      }
      return;
    }
  };

  auto dropConsumer = [&](const FrameCommit &commit) {
    StateError dropped = surfaces.DropConsumer(commit);
    if (dropped == StateError::QueueFull) {
      dropped = surfaces.QueuePendingReleases(commit.surfaceGeneration);
      if (dropped == StateError::QueueFull)
        return;
    }
    if (dropped != StateError::None)
      fail("state-error", std::string("drop-consumer:") +
                              StateErrorName(dropped));
  };

  auto handleSurfaceEvent = [&](SurfaceEvent event) {
    result.displayTicks = std::max(result.displayTicks, event.displayTicks);
    if (event.kind == SurfaceEventKind::Geometry) {
      result.geometryChanges++;
      if (!initialGeometry) {
        initialGeometry = event.geometry;
        result.initialScale = event.geometry.scale;
        result.initialLogicalWidth = event.geometry.logicalWidth;
        if (result.helloAck && pools.empty())
          createPool(kFirstGeneration, event.geometry);
      } else if (resizeRequested && !resizedGeometry) {
        resizedGeometry = event.geometry;
        resizedGeometryReceived = true;
        result.resizedScale = event.geometry.scale;
        result.resizedLogicalWidth = event.geometry.logicalWidth;
        if (!createPool(kSecondGeneration, event.geometry)) {
          if (!fatal)
            fail("presentation-state",
                 "Could not create resized generation");
        }
      }
      return;
    }
    if (event.kind == SurfaceEventKind::ConsumerReleased) {
      if (options.presentationOwnership ==
          PresentationOwnership::CopiedBeforePrepared) {
        fail("presentation-state",
             "Copied presentation unexpectedly retained a shared consumer");
        return;
      }
      result.providerReleases++;
      dropConsumer(event.commit);
      return;
    }
    if (event.kind == SurfaceEventKind::FramePreparationFailed) {
      if (!presentationInFlight || event.token != presentationToken ||
          event.commit.surfaceGeneration !=
              presentationInFlight->surfaceGeneration ||
          event.commit.frameSequence != presentationInFlight->frameSequence) {
        fail("presentation-state", "Mismatched failed frame preparation");
        return;
      }
      result.preparationFailures++;
      if (event.commit.surfaceGeneration == kSecondGeneration)
        result.oldImageRetainedAfterResizeFailure =
            event.previousImageRetained;
      dropConsumer(event.commit);
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      return;
    }
    if (event.kind == SurfaceEventKind::FramePrepared) {
      if (!presentationInFlight || event.token != presentationToken ||
          event.commit.surfaceGeneration !=
              presentationInFlight->surfaceGeneration ||
          event.commit.frameSequence != presentationInFlight->frameSequence) {
        fail("presentation-state", "Mismatched prepared frame");
        return;
      }
      if (options.presentationOwnership ==
          PresentationOwnership::CopiedBeforePrepared) {
        if (!event.sharedReadComplete) {
          fail("presentation-state",
               "Copied presentation prepared before shared reads completed");
          return;
        }
        dropConsumer(event.commit);
        if (fatal)
          return;
        result.sharedReadCompletions++;
      } else {
        StateError installed = surfaces.InstallCurrent(event.commit);
        if (installed == StateError::QueueFull) {
          for (const auto &[generation, value] : pools) {
            (void)value;
            StateError retried = surfaces.QueuePendingReleases(generation);
            if (retried != StateError::None &&
                retried != StateError::QueueFull) {
              fail("state-error", std::string("install-retry-release:") +
                                      StateErrorName(retried));
              return;
            }
          }
        } else if (installed != StateError::None) {
          MainCommand discard;
          discard.kind = MainCommandKind::DiscardPrepared;
          discard.token = event.token;
          queueMain(std::move(discard), "Could not discard rejected image");
          fail("state-error", std::string("install-current:") +
                                  StateErrorName(installed));
          return;
        }
      }
      MainCommand install;
      install.kind = MainCommandKind::InstallPrepared;
      install.token = event.token;
      install.injectInstallationFailure = inFlightInstallationFailure;
      if (!queueMain(std::move(install), "Could not queue prepared image install"))
        return;
      return;
    }
    if (event.kind == SurfaceEventKind::FrameInstallationFailed) {
      if (!presentationInFlight || event.token != presentationToken ||
          event.commit.surfaceGeneration !=
              presentationInFlight->surfaceGeneration ||
          event.commit.frameSequence != presentationInFlight->frameSequence) {
        fail("presentation-state", "Mismatched failed frame installation");
        return;
      }
      result.installationFailures++;
      result.maximumPresentationNanoseconds =
          std::max(result.maximumPresentationNanoseconds,
                   event.presentationNanoseconds);
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      fail("presentation-update-failure", event.detail);
      return;
    }
    if (event.kind == SurfaceEventKind::FrameInstalled) {
      if (!presentationInFlight || event.token != presentationToken) {
        fail("presentation-state", "Mismatched installed frame");
        return;
      }
      auto found = pools.find(event.commit.surfaceGeneration);
      if (found == pools.end()) {
        fail("presentation-state", "Installed frame generation disappeared");
        return;
      }
      found->second->installedFrames++;
      result.framesPresented++;
      result.maximumPresentationNanoseconds =
          std::max(result.maximumPresentationNanoseconds,
                   event.presentationNanoseconds);
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      if (event.commit.surfaceGeneration == kFirstGeneration &&
          found->second->installedFrames ==
              options.fixture.framesPerGeneration &&
          found->second->verifiedFrames ==
              options.fixture.framesPerGeneration &&
          options.fixture.resizeAfterFirstGeneration && !resizeRequested) {
        MainCommand resize;
        resize.kind = MainCommandKind::ResizeWindow;
        resize.width = options.fixture.resizedLogicalWidth;
        resize.height = options.fixture.resizedLogicalHeight;
        if (queueMain(std::move(resize), "Could not queue native resize"))
          resizeRequested = true;
      }
      if (event.commit.surfaceGeneration == kSecondGeneration &&
          options.fixture.captureAfterSecondGeneration && !captureRequested) {
        if (options.fixture.invalidateAfterLiveIdle &&
            found->second->installedFrames ==
                options.fixture.framesPerGeneration &&
            found->second->verifiedFrames ==
                options.fixture.framesPerGeneration &&
            found->second->ready.empty() && !liveIdleBeginQueued) {
          CodecError codec = CodecError::None;
          std::vector<uint8_t> payload;
          try {
            payload = EncodeFixtureControl(
                {kSecondGeneration, FixtureControlAction::BeginLiveIdle},
                &codec);
          } catch (const std::bad_alloc &) {
            codec = CodecError::CapacityExceeded;
          }
          if (codec != CodecError::None ||
              !queueControl(
                  static_cast<uint16_t>(MessageKind::FixtureControl), payload)) {
            if (codec != CodecError::None)
              fail("codec-error", CodecErrorName(codec));
            return;
          }
          liveIdleBeginQueued = true;
          liveIdleStartedAt = Clock::now();
          liveIdlePresentedFramesStart = result.framesPresented;
          liveIdleVerifiedFramesStart = result.verifiedFrames;
        } else {
          const uint64_t expectedSecondGenerationFrames =
              options.fixture.framesPerGeneration +
              (options.fixture.invalidateAfterLiveIdle ? 1 : 0);
          if (found->second->installedFrames ==
                  expectedSecondGenerationFrames &&
              found->second->verifiedFrames ==
                  expectedSecondGenerationFrames &&
              found->second->ready.empty() &&
              (!options.fixture.invalidateAfterLiveIdle ||
               liveIdleInvalidationQueued)) {
            if (options.fixture.invalidateAfterLiveIdle)
              result.postIdlePresentations++;
            MainCommand capture;
            capture.kind = MainCommandKind::CaptureView;
            capture.path = viewPngPath;
            if (queueMain(std::move(capture),
                          "Could not queue native view capture"))
              captureRequested = true;
          }
        }
      }
      return;
    }
    if (event.kind == SurfaceEventKind::ViewCaptured) {
      if (!event.detail.empty()) {
        fail("presentation-capture", event.detail);
        return;
      }
      result.capturedView = true;
      result.bitmapWidth = event.bitmapWidth;
      result.bitmapHeight = event.bitmapHeight;
      result.topLeftRgba = event.topLeftRgba;
      result.bottomLeftRgba = event.bottomLeftRgba;
      if (replacementRejected)
        result.oldImageRetainedAfterOfferRejection =
            event.topLeftRgba[3] == 255 && event.bottomLeftRgba[3] == 255;
      if (options.occludedNoDraw) {
        MainCommand occlude;
        occlude.kind = MainCommandKind::SetOccluded;
        if (!queueMain(std::move(occlude), "Could not queue window occlusion"))
          return;
      }
      MainCommand clear;
      clear.kind = MainCommandKind::ClearImages;
      if (queueMain(std::move(clear), "Could not queue image teardown"))
        clearRequested = true;
      const uint64_t shutdownGeneration =
          replacementRejected ? kFirstGeneration : kSecondGeneration;
      if (options.fixture.shutdownAfterCapture && !secondRetireRequested &&
          requestRetire(shutdownGeneration, RetireReason::Shutdown))
        secondRetireRequested = true;
      return;
    }
    if (event.kind == SurfaceEventKind::ImagesCleared) {
      result.imagesCleared = true;
      if (secondRetireRequested &&
          options.presentationOwnership ==
              PresentationOwnership::RetainedSharedMapping) {
        StateError begun =
            surfaces.BeginConsumerTeardown(kSecondGeneration);
        if (begun != StateError::None && begun != StateError::QueueFull)
          fail("teardown-state", StateErrorName(begun));
      }
      return;
    }
    if (event.kind == SurfaceEventKind::Fatal)
      fail("presentation-error", event.detail);
  };

  const auto deadline =
      startedAt + std::chrono::milliseconds(options.deadlineMilliseconds);
  while (!fatal && Clock::now() < deadline && !(eof && childReaped)) {
    PresentationStopReason stopReason = PresentationStopReason::None;
    if (options.presentation->StopRequested(&stopReason)) {
      result.stopRequested = true;
      result.stopReason = StopReasonName(stopReason);
      fail("presentation-closed", result.stopReason);
      break;
    }
    SurfaceEvent surfaceEvent;
    for (size_t count = 0;
         count < PatternPresentationBridge::kCapacity &&
         options.presentation->TakeSupervisor(&surfaceEvent);
         count++) {
      handleSurfaceEvent(std::move(surfaceEvent));
      surfaceEvent = {};
    }
    if (options.presentation->overflowed())
      fail("presentation-queue", "Native presentation queue overflowed");
    if (rejectedCapturePending && !captureRequested) {
      MainCommand capture;
      capture.kind = MainCommandKind::CaptureView;
      capture.path = viewPngPath;
      if (queueMain(std::move(capture),
                    "Could not capture retained frame after offer rejection")) {
        captureRequested = true;
        rejectedCapturePending = false;
      }
    }
    if (liveIdleStartedAt && !liveIdleInvalidationQueued &&
        Clock::now() - *liveIdleStartedAt >=
            std::chrono::milliseconds(
                options.fixture.liveIdleObservationMilliseconds)) {
      result.liveIdleWindowMilliseconds = static_cast<uint64_t>(
          std::chrono::duration_cast<std::chrono::milliseconds>(
              Clock::now() - *liveIdleStartedAt)
              .count());
      result.liveIdleCommitGrowth =
          result.verifiedFrames - liveIdleVerifiedFramesStart;
      result.liveIdlePresentationGrowth =
          result.framesPresented - liveIdlePresentedFramesStart;
      if (result.liveIdleCommitGrowth != 0 ||
          result.liveIdlePresentationGrowth != 0) {
        fail("live-idle-growth",
             "Frame commit or presentation occurred during live idle");
      } else {
        CodecError codec = CodecError::None;
        std::vector<uint8_t> payload;
        try {
          payload = EncodeFixtureControl(
              {kSecondGeneration, FixtureControlAction::Invalidate}, &codec);
        } catch (const std::bad_alloc &) {
          codec = CodecError::CapacityExceeded;
        }
        if (codec != CodecError::None)
          fail("codec-error", CodecErrorName(codec));
        else if (queueControl(
                     static_cast<uint16_t>(MessageKind::FixtureControl),
                     payload)) {
          liveIdleInvalidationQueued = true;
          result.fixtureInvalidationsSent++;
        }
      }
    }
    schedulePresentation();
    for (const auto &[generation, value] : pools) {
      (void)value;
      StateError pending = surfaces.QueuePendingReleases(generation);
      if (pending != StateError::None && pending != StateError::QueueFull &&
          pending != StateError::InvalidTransition)
        fail("state-error", StateErrorName(pending));
    }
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
    fail("deadline", "BGRA surface session deadline expired");

  if (!result.imagesCleared) {
    MainCommand clear;
    clear.kind = MainCommandKind::ClearImages;
    options.presentation->QueueMain(std::move(clear));
    const auto clearDeadline = Clock::now() + std::chrono::milliseconds(750);
    while (!result.imagesCleared && Clock::now() < clearDeadline) {
      SurfaceEvent event;
      bool received = false;
      while (options.presentation->TakeSupervisor(&event)) {
        received = true;
        handleSurfaceEvent(std::move(event));
        event = {};
      }
      if (!received)
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
  }
  if (result.imagesCleared) {
    if (options.presentationOwnership ==
        PresentationOwnership::RetainedSharedMapping) {
      for (const auto &[generation, value] : pools) {
        (void)value;
        StateError begun = surfaces.BeginConsumerTeardown(generation);
        if (begun != StateError::None && begun != StateError::QueueFull &&
            !fatal)
          fail("teardown-state", StateErrorName(begun));
      }
    }
  } else if (!pools.empty() && !fatal) {
    fail("teardown-timeout", "Native presentation consumers did not clear");
  }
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
  const uint64_t expectedFrames =
      (replacementRejected ? 1 : 2) * options.fixture.framesPerGeneration +
      (!replacementRejected && options.fixture.invalidateAfterLiveIdle ? 1
                                                                       : 0);
  const uint64_t expectedPresentedFrames =
      expectedFrames - (options.injectResizePreparationFailure ? 1 : 0);
  bool expectedPreparationEvidence =
      options.injectResizePreparationFailure
          ? result.preparationFailures == 1 &&
                result.oldImageRetainedAfterResizeFailure &&
                result.framesPresented == expectedPresentedFrames
          : result.preparationFailures == 0 &&
                result.framesPresented == expectedPresentedFrames;
  uint64_t expectedProviderReleases =
      options.presentationOwnership ==
              PresentationOwnership::RetainedSharedMapping
          ? expectedPresentedFrames
          : 0;
  uint64_t expectedSharedReadCompletions =
      options.presentationOwnership ==
              PresentationOwnership::CopiedBeforePrepared
          ? expectedPresentedFrames
          : 0;
  bool expectedLiveIdleEvidence =
      replacementRejected || !options.fixture.invalidateAfterLiveIdle ||
      (liveIdleBeginQueued && liveIdleInvalidationQueued &&
       result.liveIdleWindowMilliseconds >=
           options.fixture.liveIdleObservationMilliseconds &&
       result.liveIdleCommitGrowth == 0 &&
       result.liveIdlePresentationGrowth == 0 &&
       result.fixtureInvalidationsSent == 1 &&
       result.postIdlePresentations == 1);
  if (!fatal && result.helloAck &&
      result.verifiedFrames == expectedFrames &&
      result.checksumMismatches == 0 &&
      result.frameReleases == expectedFrames &&
      result.surfaceOffers == 2 &&
      result.surfaceRejections == (replacementRejected ? 1u : 0u) &&
      result.surfaceRetirements == (replacementRejected ? 1u : 2u) &&
      expectedPreparationEvidence &&
      result.providerReleases == expectedProviderReleases &&
      result.sharedReadCompletions == expectedSharedReadCompletions &&
      result.installationFailures == 0 &&
      expectedLiveIdleEvidence &&
      result.displayTicks > 0 && result.geometryChanges >= 2 &&
      result.initialScale > 0 && result.resizedScale > 0 &&
      result.initialLogicalWidth != result.resizedLogicalWidth &&
      resizedGeometryReceived && result.capturedView && result.imagesCleared &&
      (!replacementRejected || result.oldImageRetainedAfterOfferRejection) &&
      result.bitmapWidth > 0 && result.bitmapHeight > 0 &&
      result.shutdownRequested && result.shutdownAck && result.cleanEof &&
      exitedNormally) {
    result.classification = replacementRejected
                                ? "graceful-bgra-resize-rejected-shutdown"
                                : "graceful-bgra-session-shutdown";
    result.detail.clear();
  } else if (!fatal) {
    result.classification = "child-crash-or-eof";
    result.detail = "BGRA child exited before complete terminal state";
  }
  return result;
}

PatternResult RunPatternSupervisor(const PatternOptions &options,
                                   const std::string &bunPath,
                                   const std::string &scriptPath,
                                   const std::string &addonPath) {
  BgraSurfaceSessionOptions session = options;
  session.fixture.verifyDeterministicPattern = true;
  session.fixture.framesPerGeneration = 4;
  session.fixture.resizeAfterFirstGeneration = true;
  session.fixture.resizedLogicalWidth = 400;
  session.fixture.resizedLogicalHeight = 240;
  session.fixture.captureAfterSecondGeneration = true;
  session.fixture.shutdownAfterCapture = true;
  PatternResult result =
      RunBgraSurfaceSession(session, bunPath, scriptPath, addonPath);
  if (result.classification == "graceful-bgra-session-shutdown")
    result.classification = "graceful-pattern-shutdown";
  return result;
}

void PrintPatternResult(const PatternResult &result) {
  std::printf("PHASE2_RESULT {\"schema\":1,\"classification\":\"%s\","
              "\"detail\":\"%s\",\"helperPid\":%d,\"childPid\":%d,"
              "\"verifiedFrames\":%llu,\"checksumMismatches\":%llu,"
              "\"frameReleases\":%llu,\"surfaceOffers\":%llu,"
              "\"surfaceRejections\":%llu,"
              "\"surfaceRetirements\":%llu,\"heartbeats\":%llu,"
              "\"lastHeartbeat\":%llu,\"peakMappedBytes\":%llu,"
              "\"framesPresented\":%llu,\"providerReleases\":%llu,"
              "\"displayTicks\":%llu,\"geometryChanges\":%llu,"
              "\"preparationFailures\":%llu,"
              "\"installationFailures\":%llu,"
              "\"sharedReadCompletions\":%llu,"
              "\"liveIdleWindowMilliseconds\":%llu,"
              "\"liveIdleCommitGrowth\":%llu,"
              "\"liveIdlePresentationGrowth\":%llu,"
              "\"fixtureInvalidationsSent\":%llu,"
              "\"postIdlePresentations\":%llu,"
              "\"maximumPresentationNanoseconds\":%llu,"
              "\"adapterOwnedBytes\":%llu,"
              "\"peakAdapterOwnedBytes\":%llu,"
              "\"adapterOwnedLimitBytes\":%llu,"
              "\"bitmapWidth\":%llu,\"bitmapHeight\":%llu,"
              "\"initialScale\":%.6f,"
              "\"resizedScale\":%.6f,\"initialLogicalWidth\":%.6f,"
              "\"resizedLogicalWidth\":%.6f,"
              "\"oldImageRetainedAfterResizeFailure\":%s,"
              "\"oldImageRetainedAfterOfferRejection\":%s,"
              "\"capturedView\":%s,\"imagesCleared\":%s,"
              "\"occludedNoDraw\":%s,"
              "\"topLeftRgba\":[%u,%u,%u,%u],"
              "\"bottomLeftRgba\":[%u,%u,%u,%u],\"viewPngPath\":\"%s\","
              "\"elapsedMilliseconds\":%llu,\"helloAck\":%s,"
              "\"shutdownRequested\":%s,\"shutdownAck\":%s,"
              "\"cleanEof\":%s,\"childStatus\":%d,"
              "\"lockRequiredCopyExercised\":%s,"
              "\"stopEventInjected\":%s,\"stopRequested\":%s,"
              "\"stopReason\":\"%s\"}\n",
              JsonEscape(result.classification).c_str(),
              JsonEscape(result.detail).c_str(), getpid(), result.childPid,
              static_cast<unsigned long long>(result.verifiedFrames),
              static_cast<unsigned long long>(result.checksumMismatches),
              static_cast<unsigned long long>(result.frameReleases),
              static_cast<unsigned long long>(result.surfaceOffers),
              static_cast<unsigned long long>(result.surfaceRejections),
              static_cast<unsigned long long>(result.surfaceRetirements),
              static_cast<unsigned long long>(result.heartbeats),
              static_cast<unsigned long long>(result.lastHeartbeat),
              static_cast<unsigned long long>(result.peakMappedBytes),
              static_cast<unsigned long long>(result.framesPresented),
              static_cast<unsigned long long>(result.providerReleases),
              static_cast<unsigned long long>(result.displayTicks),
              static_cast<unsigned long long>(result.geometryChanges),
              static_cast<unsigned long long>(result.preparationFailures),
              static_cast<unsigned long long>(result.installationFailures),
              static_cast<unsigned long long>(result.sharedReadCompletions),
              static_cast<unsigned long long>(
                  result.liveIdleWindowMilliseconds),
              static_cast<unsigned long long>(result.liveIdleCommitGrowth),
              static_cast<unsigned long long>(
                  result.liveIdlePresentationGrowth),
              static_cast<unsigned long long>(
                  result.fixtureInvalidationsSent),
              static_cast<unsigned long long>(result.postIdlePresentations),
              static_cast<unsigned long long>(
                  result.maximumPresentationNanoseconds),
              static_cast<unsigned long long>(result.adapterOwnedBytes),
              static_cast<unsigned long long>(result.peakAdapterOwnedBytes),
              static_cast<unsigned long long>(result.adapterOwnedLimitBytes),
              static_cast<unsigned long long>(result.bitmapWidth),
              static_cast<unsigned long long>(result.bitmapHeight),
              result.initialScale, result.resizedScale,
              result.initialLogicalWidth, result.resizedLogicalWidth,
              result.oldImageRetainedAfterResizeFailure ? "true" : "false",
              result.oldImageRetainedAfterOfferRejection ? "true" : "false",
              result.capturedView ? "true" : "false",
              result.imagesCleared ? "true" : "false",
              result.occludedNoDraw ? "true" : "false",
              result.topLeftRgba[0], result.topLeftRgba[1],
              result.topLeftRgba[2], result.topLeftRgba[3],
              result.bottomLeftRgba[0], result.bottomLeftRgba[1],
              result.bottomLeftRgba[2], result.bottomLeftRgba[3],
              JsonEscape(result.viewPngPath).c_str(),
              static_cast<unsigned long long>(result.elapsedMilliseconds),
              result.helloAck ? "true" : "false",
              result.shutdownRequested ? "true" : "false",
              result.shutdownAck ? "true" : "false",
              result.cleanEof ? "true" : "false", result.childStatus,
              result.lockRequiredCopyExercised ? "true" : "false",
              result.stopEventInjected ? "true" : "false",
              result.stopRequested ? "true" : "false",
              JsonEscape(result.stopReason).c_str());
  std::fflush(stdout);
}

} // namespace yore::native::phase2::helper
