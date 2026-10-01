#include "phase2-pattern-helper.h"

#include "desktop-catalog-checkpoint.h"
#include "desktop-catalog-input-fixture.h"
#include "helper-process.h"
#include "native-input-integration.h"
#include "native-input-state.h"
#include "phase2-pattern.h"
#include "phase2-presentation.h"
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

uint64_t MonotonicNanoseconds() {
  return static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::nanoseconds>(
          Clock::now().time_since_epoch())
          .count());
}

constexpr uint16_t kHello = 1;
constexpr uint16_t kHelloAck = 2;
constexpr uint16_t kHeartbeat = 3;
constexpr uint16_t kShutdownRequest = 4;
constexpr uint16_t kShutdownAck = 5;

using CheckpointStage = acceptance::CatalogFixtureCheckpointStage;
using CheckpointBarrier = acceptance::CatalogFixtureCheckpointBarrier;

std::optional<CheckpointStage>
CheckpointStageForInputStage(acceptance::CatalogInputStage stage) {
  switch (stage) {
  case acceptance::CatalogInputStage::ClickThenFocusLoss:
    return CheckpointStage::FirstClick;
  case acceptance::CatalogInputStage::RecoveredClickWheelAndHold:
    return CheckpointStage::RecoveredClick;
  case acceptance::CatalogInputStage::FreshClickAfterGeometryRecovery:
    return CheckpointStage::FreshClickAfterRecovery;
  case acceptance::CatalogInputStage::ReleaseAfterGeometryLoss:
    return std::nullopt;
  }
  return std::nullopt;
}

size_t CheckpointIndex(CheckpointStage stage) {
  switch (stage) {
  case CheckpointStage::FirstClick:
    return 0;
  case CheckpointStage::RecoveredClick:
    return 1;
  case CheckpointStage::FreshClickAfterRecovery:
    return 2;
  }
  return 3;
}

struct HelperPool {
  std::shared_ptr<PatternPool> pool;
  SurfaceGeometry geometry;
  bool offerQueued = false;
  bool accepted = false;
  bool retireIntent = false;
  bool retireRequested = false;
  RetireReason retireReason = RetireReason::Replaced;
  uint64_t verifiedFrames = 0;
  uint64_t installedFrames = 0;
  std::deque<FrameCommit> ready;
};

struct InFlightPresentation {
  uint64_t token = 0;
  FrameCommit commit;
  SurfaceIdentity identity;
  bool consumerHeld = true;
  bool prepared = false;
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
  CodecError computed =
      ComputeSlotLayout(geometry.pixelWidth, geometry.pixelHeight,
                        static_cast<uint32_t>(getpagesize()), &layout);
  if (computed != CodecError::None)
    return {};
  return {generation,
          geometry.revision,
          std::bit_cast<uint64_t>(geometry.logicalWidth),
          std::bit_cast<uint64_t>(geometry.logicalHeight),
          std::bit_cast<uint64_t>(geometry.scale),
          layout,
          kSlotCount};
}

wire::Error TryEnqueue(const wire::Policy &policy,
                       wire::BoundedWriteQueue *writes, uint64_t session,
                       uint64_t transportGeneration, uint64_t *nextSequence,
                       uint16_t kind, std::span<const uint8_t> payload,
                       std::vector<wire::OwnedDescriptor> descriptors = {}) {
  wire::Header header{policy.version(),
                      kind,
                      0,
                      static_cast<uint32_t>(payload.size()),
                      session,
                      transportGeneration,
                      *nextSequence};
  wire::Error error = wire::Error::IoError;
  std::vector<uint8_t> encoded;
  try {
    encoded = wire::EncodeEnvelope(policy, header, payload, &error);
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
                      const std::string &bunPath, const std::string &scriptPath,
                      const std::string &addonPath) {
  const auto startedAt = Clock::now();
  BgraSurfaceSessionResult result;
  if (!options.presentation) {
    result.detail = "BGRA presentation bridge is unavailable";
    return result;
  }
  if (options.nativeInputFixture && options.desktopCatalogInputFixture) {
    result.detail = "Native input fixture modes are mutually exclusive";
    return result;
  }
  const bool completeBoundedFixture =
      options.fixture.framesPerGeneration != 0 &&
      options.fixture.resizeAfterFirstGeneration &&
      options.fixture.resizedLogicalWidth != 0 &&
      options.fixture.resizedLogicalHeight != 0 &&
      options.fixture.resizeTargetRetryLimit <= 4 &&
      options.fixture.captureAfterSecondGeneration &&
      options.fixture.shutdownAfterCapture &&
      (options.fixture.invalidateAfterLiveIdle ==
       (options.fixture.liveIdleObservationMilliseconds > 0));
  if ((!options.interactiveUntilStop && !completeBoundedFixture) ||
      (options.interactiveUntilStop &&
       (options.fixture.framesPerGeneration != 0 ||
        options.fixture.resizeAfterFirstGeneration ||
        options.fixture.captureAfterSecondGeneration ||
        options.fixture.shutdownAfterCapture ||
        options.shutdownDeadlineMilliseconds < 500 ||
        options.shutdownDeadlineMilliseconds > 30000))) {
    result.detail = "Incomplete bounded BGRA session fixture";
    return result;
  }
  result.occludedNoDraw = options.occludedNoDraw;
  process::ChildProcess child;
  if (!process::LaunchChild(
          bunPath, scriptPath, addonPath, options.childEvidence,
          options.childTerminalHoldMilliseconds,
          options.desktopCatalogInputFixture
              ? "YORE_NATIVE_HELPER_PHASE2_DESKTOP_INPUT"
              : (options.nativeInputFixture
                     ? "YORE_NATIVE_HELPER_PHASE2_INPUT"
                     : "YORE_NATIVE_HELPER_PHASE2_PATTERN"),
          &child, &result.detail))
    return result;
  result.childPid = child.pid;

  const uint64_t session = RandomNonzeroU64();
  const uint64_t transportGeneration = RandomNonzeroU64();
  const std::array<uint8_t, 16> nonce = RandomNonce();
  uint64_t nextSequence = 1;
  uint64_t lastInboundSequence = 0;
  const wire::Policy &transportPolicy =
      options.desktopCatalogInputFixture
          ? wire::Phase2CatalogFixturePolicy()
          : wire::Phase2PatternPolicy();
  wire::BoundedWriteQueue writes(transportPolicy);
  wire::ExactSocketReader reader(transportPolicy);
  input::HostInputCoordinator hostInput(session);
  acceptance::DesktopCatalogInputFixture catalogInputFixture;
  std::array<std::optional<CheckpointBarrier>, 3> checkpointBarriers;
  std::optional<acceptance::CatalogFixtureFrameIdentity>
      currentInstalledCheckpointFrame;
  HelperSurfaceState surfaces;
  std::map<uint64_t, std::unique_ptr<HelperPool>> pools;
  MonotonicGenerationSource generationSource;
  LatestRevisionQueue geometryRevisions;
  std::optional<SurfaceGeometry> pendingGeometry;
  std::optional<SurfaceGeometry> latestGeometry;
  std::optional<uint64_t> initialGeneration;
  std::optional<uint64_t> fixtureGeneration;
  std::optional<uint64_t> presentedGeneration;
  std::set<uint64_t> retireReady;
  uint64_t mappedBytes = 0;
  uint64_t stagingMappedBytes = 0;
  bool fatal = false;
  bool childReaped = false;
  bool eof = false;
  std::optional<InFlightPresentation> presentationInFlight;
  uint64_t nextPresentationToken = 1;
  uint64_t nextResizeRequestToken = 1;
  std::optional<uint64_t> activeResizeRequestToken;
  bool resizeTargetReached = false;
  bool resizeRetryCancelled = false;
  bool resizeRetryNeeded = false;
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
  bool inputFixtureRequested = false;
  bool inputFixtureFinished = false;
  bool hostFocused = false;
  bool interactiveStartupComplete = false;
  bool interactiveStoppedBeforeStartup = false;
  bool interactiveShutdownStarted = false;
  std::optional<Clock::time_point> interactiveShutdownDeadline;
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
    wire::Error queued =
        TryEnqueue(transportPolicy, &writes, session, transportGeneration,
                   &nextSequence, kind, payload);
    if (queued != wire::Error::None) {
      fail("protocol-error", wire::ErrorName(queued));
      return false;
    }
    return true;
  };

  auto acceptRawInput = [&](const input::integration::RawValue &raw) {
    input::StateError accepted = input::StateError::InvalidValue;
    switch (raw.kind) {
    case input::integration::RawKind::Geometry:
      accepted =
          hostInput.ObserveGeometry(raw.geometry, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Pointer:
      accepted =
          hostInput.ObservePointer(raw.pointer, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Wheel:
      accepted = hostInput.ObserveWheel(raw.wheel, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Key:
      accepted = hostInput.ObserveKey(raw.key, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Focus:
      accepted = hostInput.ObserveFocus(raw.focused, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Capture:
      accepted = hostInput.ObserveCapture(
          raw.capture.pointerId, raw.capture.state, raw.timestampNanoseconds);
      break;
    case input::integration::RawKind::Loss:
      accepted = hostInput.ForceLoss(raw.loss, raw.timestampNanoseconds);
      break;
    }
    if (accepted == input::StateError::None ||
        accepted == input::StateError::Suppressed ||
        accepted == input::StateError::QueueFull ||
        accepted == input::StateError::PressedStateChanged) {
      if (raw.kind == input::integration::RawKind::Focus)
        hostFocused = raw.focused;
      return true;
    }
    fail("native-input-state", input::StateErrorName(accepted));
    return false;
  };

  auto queueInputBatch = [&]() {
    if (!result.helloAck)
      return;
    input::InputBatch batch;
    input::StateError peeked = hostInput.PeekBatch(
        &batch, input::kMaximumInputBatchEntries,
        input::integration::kMaximumEncodedBatchBytes);
    if (peeked == input::StateError::Suppressed)
      return;
    if (peeked != input::StateError::None) {
      fail("native-input-state", input::StateErrorName(peeked));
      return;
    }
    std::array<uint8_t, input::integration::kTransportBatchPayloadBytes>
        payload{};
    input::CodecError encoded =
        input::integration::EncodeTransportBatch(batch, &payload);
    if (encoded != input::CodecError::None) {
      fail("native-input-codec", input::CodecErrorName(encoded));
      return;
    }
    wire::Error queued = TryEnqueue(
        transportPolicy, &writes, session, transportGeneration, &nextSequence,
        input::integration::kInputBatchMessageKind, payload);
    if (queued == wire::Error::QueueLimit)
      return;
    if (queued != wire::Error::None) {
      fail("native-input-transport", wire::ErrorName(queued));
      return;
    }
    input::StateError confirmed = hostInput.ConfirmBatchSent(batch.count);
    if (confirmed != input::StateError::None)
      fail("native-input-state", input::StateErrorName(confirmed));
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

  auto createPool = [&](const SurfaceGeometry &geometry)
      -> std::optional<uint64_t> {
    if (pools.size() >= 2)
      return std::nullopt;
    std::optional<uint64_t> generationValue = generationSource.Take();
    if (!generationValue) {
      fail("generation-exhausted", "Surface generation counter exhausted");
      return std::nullopt;
    }
    const uint64_t generation = *generationValue;
    SurfaceOffer offer = MakeOffer(generation, geometry);
    CodecError validOffer = ValidateSurfaceOffer(offer);
    if (validOffer != CodecError::None) {
      fail("mapping-error", CodecErrorName(validOffer));
      return std::nullopt;
    }
    if (offer.layout.mappingBytes > kMaximumMappedBytes / kSlotCount) {
      fail("mapping-cap", "Surface pool arithmetic exceeds mapped byte cap");
      return std::nullopt;
    }
    uint64_t poolBytes = offer.layout.mappingBytes * kSlotCount;
    if (mappedBytes > kMaximumMappedBytes ||
        stagingMappedBytes > kMaximumMappedBytes - mappedBytes ||
        poolBytes > kMaximumMappedBytes - mappedBytes - stagingMappedBytes) {
      fail("mapping-cap", "Mapped byte cap exceeded before allocation");
      return std::nullopt;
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
      return std::nullopt;
    }
    std::string ioError;
    CodecError created =
        PatternPool::CreateHelperOwned(offer, pool.get(), &ioError);
    if (created != CodecError::None) {
      fail("mapping-error",
           ioError.empty() ? CodecErrorName(created) : ioError);
      return std::nullopt;
    }
    if (pool->mappedBytes() != poolBytes) {
      fail("mapping-cap", "Created pool differs from reserved byte count");
      return std::nullopt;
    }
    StateError offered = surfaces.Offer(generation);
    if (offered != StateError::None) {
      fail("state-error", StateErrorName(offered));
      return std::nullopt;
    }
    try {
      auto value = std::make_unique<HelperPool>();
      value->pool = std::move(pool);
      value->geometry = geometry;
      pools.emplace(generation, std::move(value));
    } catch (const std::bad_alloc &) {
      fail("mapping-cap", "Could not retain helper pool");
      return std::nullopt;
    }
    mappedBytes += poolBytes;
    result.peakMappedBytes = std::max(result.peakMappedBytes, mappedBytes);
    StateError confirmed = geometryRevisions.Confirm(geometry.revision);
    if (confirmed != StateError::None) {
      fail("geometry-state", StateErrorName(confirmed));
      return std::nullopt;
    }
    if (pendingGeometry && pendingGeometry->revision == geometry.revision)
      pendingGeometry.reset();
    return generation;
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
          TryEnqueue(transportPolicy, &writes, session, transportGeneration,
                     &nextSequence,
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
      wire::Error queued =
          TryEnqueue(transportPolicy, &writes, session, transportGeneration,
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
        fail("state-error",
             std::string("queue-retire:") + StateErrorName(queued));
        return;
      }
    }
    for (uint64_t generation : completed)
      retireReady.erase(generation);
  };

  auto requestRetire = [&](uint64_t generation, RetireReason reason) {
    auto found = pools.find(generation);
    if (found == pools.end()) {
      fail("state-error", "request-retire:unknown-generation");
      return false;
    }
    if (found->second->retireRequested)
      return true;
    found->second->retireIntent = true;
    found->second->retireReason = reason;
    StateError requested = surfaces.RequestRetire(generation, reason);
    if (requested == StateError::QueueFull)
      return true;
    if (requested != StateError::None) {
      fail("state-error",
           std::string("request-retire:") + StateErrorName(requested));
      return false;
    }
    found->second->retireIntent = false;
    found->second->retireRequested = true;
    return true;
  };

  auto retryRetireIntents = [&]() {
    for (auto &[generation, value] : pools) {
      if (!value->retireIntent || value->retireRequested)
        continue;
      StateError requested =
          surfaces.RequestRetire(generation, value->retireReason);
      if (requested == StateError::QueueFull)
        return;
      if (requested != StateError::None) {
        fail("state-error", std::string("retry-retire:") +
                                StateErrorName(requested));
        return;
      }
      value->retireIntent = false;
      value->retireRequested = true;
    }
  };

  auto ensureLatestPool = [&]() {
    if (!pendingGeometry || fatal || resizeRetryCancelled ||
        interactiveShutdownStarted)
      return;
    const uint64_t revision = pendingGeometry->revision;
    for (const auto &[generation, value] : pools) {
      (void)generation;
      if (value->geometry.revision == revision && !value->retireIntent &&
          !value->retireRequested)
        return;
    }

    for (auto iterator = pools.begin(); iterator != pools.end();) {
      HelperPool &value = *iterator->second;
      if (value.geometry.revision == revision || value.offerQueued) {
        ++iterator;
        continue;
      }
      const uint64_t bytes = value.pool->mappedBytes();
      StateError cancelled = surfaces.RejectOffer(iterator->first);
      if (cancelled != StateError::None) {
        fail("state-error", std::string("cancel-unpublished-offer:") +
                                StateErrorName(cancelled));
        return;
      }
      mappedBytes -= bytes;
      iterator = pools.erase(iterator);
    }

    if (pools.size() >= 2) {
      for (auto &[generation, value] : pools) {
        if (value->geometry.revision == revision || value->retireRequested ||
            value->retireIntent)
          continue;
        if (presentedGeneration && *presentedGeneration == generation)
          continue;
        requestRetire(generation, RetireReason::PendingCancelled);
      }
      return;
    }

    std::optional<uint64_t> created = createPool(*pendingGeometry);
    if (!created || fatal)
      return;
    if (!initialGeneration)
      initialGeneration = *created;
    else
      fixtureGeneration = *created;
  };

  auto supersedeStaleReady = [&]() {
    if (!latestGeometry)
      return;
    for (auto &[generation, value] : pools) {
      (void)generation;
      if (value->geometry.revision == latestGeometry->revision)
        continue;
      while (!value->ready.empty()) {
        FrameCommit commit = value->ready.front();
        StateError superseded = surfaces.SupersedeReady(commit);
        if (superseded != StateError::None &&
            superseded != StateError::QueueFull) {
          fail("state-error", std::string("supersede-ready:") +
                                  StateErrorName(superseded));
          return;
        }
        result.supersededFrames++;
        value->ready.pop_front();
      }
    }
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
    // Once RequestRetire has been admitted, ReceiveCommit owns the complete
    // crossing-frame transaction: it accepts the sequence and queues exactly
    // one stale release. A local retire intent has not crossed that ownership
    // boundary, so its crossing commit still arrives Ready and must take the
    // explicit supersede path below.
    const bool retirementOwnsCrossingRelease = found->second->retireRequested;
    StateError received = surfaces.ReceiveCommit(commit);
    if (received != StateError::None) {
      fail("state-error",
           std::string("receive-commit:") + StateErrorName(received));
      return;
    }
    found->second->verifiedFrames++;
    result.verifiedFrames++;
    if (options.desktopCatalogInputFixture) {
      const acceptance::CatalogFixtureFrameIdentity identity{
          commit.surfaceGeneration, found->second->geometry.revision,
          commit.frameSequence};
      for (auto &barrier : checkpointBarriers) {
        if (!barrier || barrier->stale() || barrier->captureCompleted() ||
            barrier->target() != acceptance::CatalogFixtureGeometryIdentity{
                                     identity.generation, identity.revision})
          continue;
        const acceptance::CatalogFixtureCheckpointError observed =
            barrier->ObserveCommitAccepted(identity);
        if (observed != acceptance::CatalogFixtureCheckpointError::None) {
          fail("catalog-checkpoint-state",
               acceptance::CatalogFixtureCheckpointErrorName(observed));
          return;
        }
      }
    }
    if (found->second->retireRequested || found->second->retireIntent ||
        !latestGeometry || found->second->geometry.revision !=
                               latestGeometry->revision) {
      if (retirementOwnsCrossingRelease) {
        result.supersededFrames++;
        return;
      }
      StateError superseded = surfaces.SupersedeReady(commit);
      if (superseded != StateError::None &&
          superseded != StateError::QueueFull) {
        fail("state-error", std::string("supersede-commit:") +
                                StateErrorName(superseded));
      } else {
        result.supersededFrames++;
      }
      return;
    }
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
      ensureLatestPool();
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
    if (header.kind == input::integration::kInputCommandMessageKind) {
      input::CoordinatorCommand command;
      input::CodecError decoded =
          input::DecodeCoordinatorCommand(inbound.envelope.payload, &command);
      input::StateError accepted =
          decoded == input::CodecError::None
              ? hostInput.ReceiveCommand(command, MonotonicNanoseconds())
              : input::StateError::InvalidValue;
      if (accepted != input::StateError::None)
        fail("native-input-command",
             decoded == input::CodecError::None
                 ? input::StateErrorName(accepted)
                 : input::CodecErrorName(decoded));
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceAccept)) {
      uint64_t generation = 0;
      CodecError decoded =
          DecodeGeneration(inbound.envelope.payload, &generation);
      auto found = pools.find(generation);
      StateError accepted =
          decoded == CodecError::None && found != pools.end() &&
                  !found->second->accepted
              ? surfaces.AcceptOffer(generation)
              : StateError::InvalidTransition;
      if (accepted != StateError::None && accepted != StateError::StaleFrame) {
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
      if (accepted == StateError::None && latestGeometry &&
          found->second->geometry.revision == latestGeometry->revision) {
        for (auto &[olderGeneration, older] : pools) {
          if (olderGeneration == generation || older->retireRequested ||
              older->retireIntent)
            continue;
          requestRetire(olderGeneration, RetireReason::Replaced);
        }
      }
      return;
    }
    if (header.kind == static_cast<uint16_t>(MessageKind::SurfaceReject)) {
      SurfaceRejectValue rejected;
      CodecError decoded =
          DecodeSurfaceReject(inbound.envelope.payload, &rejected);
      auto found = pools.find(rejected.surfaceGeneration);
      if (decoded != CodecError::None || found == pools.end() ||
          found->second->accepted) {
        fail("surface-rejected", decoded == CodecError::None
                                     ? "Invalid offered surface rejection"
                                     : CodecErrorName(decoded));
        return;
      }
      result.surfaceRejections++;
      if (found->second->retireRequested || found->second->retireIntent) {
        found->second->accepted = true;
        return;
      }
      if (surfaces.RejectOffer(rejected.surfaceGeneration) !=
          StateError::None) {
        fail("surface-rejected", "Invalid offered surface rejection state");
        return;
      }
      mappedBytes -= found->second->pool->mappedBytes();
      const bool rejectedInitial =
          initialGeneration && rejected.surfaceGeneration == *initialGeneration;
      pools.erase(found);
      if (rejectedInitial)
        fail("surface-rejected", "Initial surface allocation was rejected");
      else {
        resizeRetryCancelled = true;
        resizeRetryNeeded = false;
        resizeTargetReached = false;
        pendingGeometry.reset();
        for (auto &[generation, value] : pools) {
          if ((presentedGeneration && generation == *presentedGeneration) ||
              value->retireRequested || value->retireIntent)
            continue;
          requestRetire(generation, RetireReason::PendingCancelled);
        }
        result.resizeCoordinationClearedAfterOfferRejection =
            !activeResizeRequestToken && !pendingGeometry;
        replacementRejected = true;
        rejectedCapturePending =
            result.resizeCoordinationClearedAfterOfferRejection;
      }
      return;
    }
    if (header.kind ==
        acceptance::kCatalogFixtureCheckpointMessageKind) {
      acceptance::CatalogFixtureCheckpoint checkpoint;
      const acceptance::CatalogFixtureCheckpointError decoded =
          acceptance::DecodeCatalogFixtureCheckpoint(
              inbound.envelope.payload, options.desktopCatalogInputFixture,
              &checkpoint);
      const size_t index = CheckpointIndex(checkpoint.stage);
      if (decoded != acceptance::CatalogFixtureCheckpointError::None ||
          index >= checkpointBarriers.size() || !checkpointBarriers[index]) {
        fail("catalog-checkpoint-codec",
             decoded == acceptance::CatalogFixtureCheckpointError::None
                 ? "checkpoint-stage-not-active"
                 : acceptance::CatalogFixtureCheckpointErrorName(decoded));
        return;
      }
      const acceptance::CatalogFixtureCheckpointError observed =
          checkpointBarriers[index]->ObserveCheckpoint(checkpoint);
      if (observed != acceptance::CatalogFixtureCheckpointError::None) {
        fail("catalog-checkpoint-state",
             acceptance::CatalogFixtureCheckpointErrorName(observed));
        return;
      }
      result.catalogCheckpointsReceived++;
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
      ensureLatestPool();
      if (pools.empty() && options.fixture.shutdownAfterCapture &&
          result.capturedView && secondRetireRequested &&
          !result.shutdownRequested) {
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

  auto scheduleCatalogCheckpointCapture = [&]() {
    if (!options.desktopCatalogInputFixture || fatal)
      return;
    for (size_t index = 0; index < checkpointBarriers.size(); index++) {
      auto &barrier = checkpointBarriers[index];
      if (!barrier)
        continue;
      const std::optional<acceptance::CatalogFixtureFrameIdentity> identity =
          barrier->PeekCapture();
      if (!identity)
        continue;
      MainCommand capture;
      capture.kind = MainCommandKind::CaptureCheckpoint;
      capture.token = static_cast<uint64_t>(index + 1);
      capture.commit.surfaceGeneration = identity->generation;
      capture.commit.frameSequence = identity->sequence;
      capture.identity = {identity->generation, identity->revision};
      capture.path = viewPngPath + ".checkpoint-" +
                     std::to_string(index + 1) + ".bmp";
      if (!queueMain(std::move(capture),
                     "Could not queue exact catalog checkpoint capture"))
        return;
      const acceptance::CatalogFixtureCheckpointError confirmed =
          barrier->ConfirmCaptureQueued(*identity);
      if (confirmed != acceptance::CatalogFixtureCheckpointError::None) {
        fail("catalog-checkpoint-state",
             acceptance::CatalogFixtureCheckpointErrorName(confirmed));
        return;
      }
      return;
    }
  };

  auto requestResize = [&]() {
    if (activeResizeRequestToken || resizeTargetReached ||
        resizeRetryCancelled)
      return true;
    const uint64_t maximumAttempts =
        1ULL + options.fixture.resizeTargetRetryLimit;
    if (result.resizeRequestAttempts >= maximumAttempts) {
      fail("resize-target-retries-exhausted",
           "Fixture resize target remained superseded after bounded retries");
      return false;
    }
    if (nextResizeRequestToken == 0) {
      fail("resize-request-exhausted", "Resize request token exhausted");
      return false;
    }
    MainCommand resize;
    resize.kind = MainCommandKind::ResizeWindow;
    resize.token = nextResizeRequestToken++;
    resize.width = options.fixture.resizedLogicalWidth;
    resize.height = options.fixture.resizedLogicalHeight;
    const uint64_t requestToken = resize.token;
    if (!queueMain(std::move(resize), "Could not queue native resize"))
      return false;
    activeResizeRequestToken = requestToken;
    resizeRetryNeeded = false;
    result.resizeRequestAttempts++;
    result.resizeCommandQueued = true;
    return true;
  };

  auto schedulePresentation = [&]() {
    if (presentationInFlight || fatal)
      return;
    for (auto &[generation, value] : pools) {
      if (!value->accepted || value->retireIntent || value->retireRequested ||
          value->ready.empty() || !latestGeometry ||
          value->geometry.revision != latestGeometry->revision)
        continue;
      FrameCommit commit = value->ready.front();
      value->ready.pop_front();
      StateError retained = surfaces.RetainConsumer(commit);
      if (retained != StateError::None) {
        fail("state-error",
             std::string("retain-consumer:") + StateErrorName(retained));
        return;
      }
      MainCommand command;
      command.kind = MainCommandKind::PrepareFrame;
      command.token = nextPresentationToken++;
      command.commit = commit;
      command.identity = {generation, value->geometry.revision};
      command.pool = value->pool;
      const bool replacementTarget =
          initialGeometry &&
          value->geometry.revision != initialGeometry->revision &&
          value->geometry.logicalWidth ==
              options.fixture.resizedLogicalWidth &&
          value->geometry.logicalHeight ==
              options.fixture.resizedLogicalHeight;
      command.injectPreparationFailure =
          replacementTarget &&
          options.injectResizePreparationFailure && !resizeFailureInjected;
      inFlightInstallationFailure = replacementTarget &&
                                    options.injectInstallationFailure &&
                                    !installationFailureInjected;
      command.consumerReleaseRequiredOnDiscard = true;
      presentationInFlight = InFlightPresentation{
          command.token, commit, command.identity, true, false};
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
      fail("state-error",
           std::string("drop-consumer:") + StateErrorName(dropped));
  };

  auto matchesInFlight = [&](const SurfaceEvent &event) {
    return presentationInFlight &&
           event.token == presentationInFlight->token &&
           event.commit.surfaceGeneration ==
               presentationInFlight->commit.surfaceGeneration &&
           event.commit.frameSequence ==
               presentationInFlight->commit.frameSequence &&
           event.identity == presentationInFlight->identity;
  };

  auto dropInFlightConsumer = [&]() {
    if (!presentationInFlight || !presentationInFlight->consumerHeld)
      return;
    dropConsumer(presentationInFlight->commit);
    presentationInFlight->consumerHeld = false;
  };

  auto advanceCatalogInputFixture = [&]() {
    if (!options.desktopCatalogInputFixture || fatal ||
        catalogInputFixture.complete())
      return;
    const auto firstPool = initialGeneration ? pools.find(*initialGeneration)
                                             : pools.end();
    const bool initialPresented =
        firstPool != pools.end() && firstPool->second->installedFrames > 0;
    const bool replacementPresented =
        initialGeneration && presentedGeneration &&
        *presentedGeneration != *initialGeneration &&
        pools.contains(*presentedGeneration) &&
        pools.at(*presentedGeneration)->installedFrames > 0;
    auto checkpointCaptured = [&](CheckpointStage stage) {
      const size_t index = CheckpointIndex(stage);
      return index < checkpointBarriers.size() && checkpointBarriers[index] &&
             checkpointBarriers[index]->captureCompleted();
    };
    const acceptance::CatalogInputFacts facts{
        initialPresented, replacementPresented, hostInput.live(), hostFocused,
        result.resizeGeometryObserved,
        checkpointCaptured(CheckpointStage::FirstClick),
        checkpointCaptured(CheckpointStage::RecoveredClick),
        checkpointCaptured(CheckpointStage::FreshClickAfterRecovery)};
    const std::optional<acceptance::CatalogInputAction> action =
        catalogInputFixture.Peek(facts);
    if (!action)
      return;
    bool admitted = false;
    switch (action->kind) {
    case acceptance::CatalogInputActionKind::InjectStage:
      if (const std::optional<CheckpointStage> checkpointStage =
              CheckpointStageForInputStage(action->stage)) {
        if (!currentInstalledCheckpointFrame) {
          fail("catalog-checkpoint-state",
               "No installed frame is available for catalog input stage");
          return;
        }
        const size_t index = CheckpointIndex(*checkpointStage);
        if (index >= checkpointBarriers.size() || checkpointBarriers[index]) {
          fail("catalog-checkpoint-state",
               "Catalog checkpoint stage was already initialized");
          return;
        }
        const acceptance::CatalogFixtureGeometryIdentity target{
            currentInstalledCheckpointFrame->generation,
            currentInstalledCheckpointFrame->revision};
        checkpointBarriers[index].emplace(*checkpointStage, target);
        const acceptance::CatalogFixtureCheckpointError accepted =
            checkpointBarriers[index]->ObserveCommitAccepted(
                *currentInstalledCheckpointFrame);
        const acceptance::CatalogFixtureCheckpointError installed =
            checkpointBarriers[index]->ObserveInstalled(
                *currentInstalledCheckpointFrame);
        if (accepted != acceptance::CatalogFixtureCheckpointError::None ||
            installed != acceptance::CatalogFixtureCheckpointError::None) {
          fail("catalog-checkpoint-state", "Could not seed installed frame");
          return;
        }
      }
      admitted = options.presentation->RequestInputFixture(
          static_cast<uint64_t>(action->stage));
      if (!admitted)
        fail("presentation-queue",
             "Could not queue catalog synthetic input stage");
      break;
    case acceptance::CatalogInputActionKind::RequestResize:
      admitted = requestResize();
      break;
    case acceptance::CatalogInputActionKind::Complete:
      admitted = true;
      break;
    }
    if (!admitted || fatal)
      return;
    std::string error;
    if (!catalogInputFixture.Confirm(*action, &error)) {
      fail("catalog-input-fixture", error);
      return;
    }
    result.desktopCatalogInputFixtureStages =
        catalogInputFixture.completedStages();
    if (catalogInputFixture.complete())
      result.nativeInputFixtureInjected = true;
  };

  auto handleSurfaceEvent = [&](SurfaceEvent event) {
    result.displayTicks = std::max(result.displayTicks, event.displayTicks);
    result.resizeObservationPolls =
        std::max(result.resizeObservationPolls, event.resizeObservationPolls);
    result.resizeStableObservations = std::max(
        result.resizeStableObservations,
        static_cast<uint64_t>(event.resizeStableObservations));
    if (event.kind == SurfaceEventKind::ResizeCommandAccepted) {
      if (!activeResizeRequestToken ||
          event.token != *activeResizeRequestToken) {
        fail("resize-request-state", "Mismatched resize acceptance identity");
        return;
      }
      result.resizeCommandAccepted = true;
      return;
    }
    if (event.kind == SurfaceEventKind::ResizeGeometryObserved) {
      if (!activeResizeRequestToken ||
          event.token != *activeResizeRequestToken) {
        fail("resize-request-state", "Mismatched resize settlement identity");
        return;
      }
      activeResizeRequestToken.reset();
      result.resizeGeometryObserved = true;
      result.resizeObservationPolls = event.resizeObservationPolls;
      result.resizeStableObservations = event.resizeStableObservations;
      if (resizeRetryCancelled) {
        result.resizeCoordinationClearedAfterOfferRejection =
            !pendingGeometry;
        rejectedCapturePending =
            result.resizeCoordinationClearedAfterOfferRejection;
        return;
      }
      if (event.resizeRequestSuperseded) {
        result.resizeRequestsSuperseded++;
        resizeRetryNeeded = true;
      } else if (event.geometry.logicalWidth ==
                     options.fixture.resizedLogicalWidth &&
                 event.geometry.logicalHeight ==
                     options.fixture.resizedLogicalHeight) {
        resizeTargetReached = true;
      } else {
        fail("resize-request-state",
             "Resize reached acknowledgement did not match its exact target");
      }
      return;
    }
    if (event.kind == SurfaceEventKind::InputFixtureInjected) {
      if (options.desktopCatalogInputFixture) {
        if (event.token == 0 ||
            event.token > static_cast<uint64_t>(
                              acceptance::CatalogInputStage::
                                  FreshClickAfterGeometryRecovery)) {
          fail("catalog-input-fixture",
               "Invalid catalog input stage completion token");
          return;
        }
        std::string error;
        if (!catalogInputFixture.ObserveStageComplete(
                static_cast<acceptance::CatalogInputStage>(event.token),
                result.framesPresented, &error)) {
          fail("catalog-input-fixture", error);
          return;
        }
        const auto completedInputStage =
            static_cast<acceptance::CatalogInputStage>(event.token);
        if (const std::optional<CheckpointStage> checkpointStage =
                CheckpointStageForInputStage(completedInputStage)) {
          const size_t index = CheckpointIndex(*checkpointStage);
          if (index >= checkpointBarriers.size() ||
              !checkpointBarriers[index]) {
            fail("catalog-checkpoint-state",
                 "Catalog checkpoint stage completion has no barrier");
            return;
          }
          const acceptance::CatalogFixtureCheckpointError completed =
              checkpointBarriers[index]->ObserveStageCompletion(
                  *checkpointStage);
          if (completed != acceptance::CatalogFixtureCheckpointError::None) {
            fail("catalog-checkpoint-state",
                 acceptance::CatalogFixtureCheckpointErrorName(completed));
            return;
          }
        }
        result.desktopCatalogInputFixtureStages =
            catalogInputFixture.completedStages();
        result.fixtureCaptureConfirmed =
            result.fixtureCaptureConfirmed || event.fixtureCaptureConfirmed;
        result.fixtureCaptureRefused =
            result.fixtureCaptureRefused || event.fixtureCaptureRefused;
        result.fixtureFinalButtonsReleased =
            event.fixtureFinalButtonsReleased;
        result.fixtureFinalCaptureReleased =
            event.fixtureFinalCaptureReleased;
        return;
      }
      result.nativeInputFixtureInjected = true;
      result.ignoredEmulatedMouseEvents = event.ignoredEmulatedMouseEvents;
      result.ignoredBackgroundActivations =
          event.ignoredBackgroundActivations;
      result.legitimateButtonEvents = event.legitimateButtonEvents;
      result.multiButtonHeld = event.multiButtonHeld;
      result.firstUpPreservedRemainingButton =
          event.firstUpPreservedRemainingButton;
      result.finalUpReachedReleaseBoundary =
          event.finalUpReachedReleaseBoundary;
      result.fixtureCaptureConfirmed = event.fixtureCaptureConfirmed;
      result.fixtureCaptureRefused = event.fixtureCaptureRefused;
      result.fixtureFinalButtonsReleased = event.fixtureFinalButtonsReleased;
      result.fixtureFinalCaptureReleased = event.fixtureFinalCaptureReleased;
      inputFixtureFinished = true;
      return;
    }
    if (event.kind == SurfaceEventKind::Geometry) {
      result.geometryChanges++;
      StateError observed = geometryRevisions.Observe(event.geometry.revision);
      if (observed != StateError::None) {
        fail("geometry-state", StateErrorName(observed));
        return;
      }
      latestGeometry = event.geometry;
      if (!resizeRetryCancelled)
        pendingGeometry = event.geometry;
      if (!resizeRetryCancelled && resizeTargetReached &&
          options.fixture.resizeTargetRetryLimit > 0 &&
          (event.geometry.logicalWidth !=
               options.fixture.resizedLogicalWidth ||
           event.geometry.logicalHeight !=
               options.fixture.resizedLogicalHeight)) {
        resizeTargetReached = false;
        resizeRetryNeeded = true;
      }
      supersedeStaleReady();
      if (fatal)
        return;
      if (!initialGeometry) {
        initialGeometry = event.geometry;
        result.initialScale = event.geometry.scale;
        result.initialLogicalWidth = event.geometry.logicalWidth;
      } else {
        resizedGeometry = event.geometry;
        resizedGeometryReceived = true;
        result.resizedScale = event.geometry.scale;
        result.resizedLogicalWidth = event.geometry.logicalWidth;
      }
      if (result.helloAck)
        ensureLatestPool();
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
      if (!matchesInFlight(event)) {
        fail("presentation-state", "Mismatched failed frame preparation");
        return;
      }
      result.preparationFailures++;
      if (event.detail == "injected-resize-sdl-copy-preparation-failure") {
        resizeFailureInjected = true;
        result.oldImageRetainedAfterResizeFailure = event.previousImageRetained;
      }
      dropInFlightConsumer();
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      return;
    }
    if (event.kind == SurfaceEventKind::FramePrepared) {
      if (!matchesInFlight(event)) {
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
        dropInFlightConsumer();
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
          fail("state-error",
               std::string("install-current:") + StateErrorName(installed));
          return;
        }
      }
      presentationInFlight->prepared = true;
      MainCommand install;
      install.kind = MainCommandKind::InstallPrepared;
      install.token = event.token;
      install.commit = event.commit;
      install.identity = event.identity;
      install.consumerReleaseRequiredOnDiscard =
          presentationInFlight->consumerHeld;
      install.injectInstallationFailure = inFlightInstallationFailure;
      if (!queueMain(std::move(install),
                     "Could not queue prepared image install"))
        return;
      return;
    }
    if (event.kind == SurfaceEventKind::FrameDiscarded) {
      if (!matchesInFlight(event)) {
        fail("presentation-state", "Mismatched stale frame discard");
        return;
      }
      if (event.consumerReleaseRequired) {
        if (!presentationInFlight->consumerHeld) {
          fail("presentation-state", "Stale frame requested duplicate release");
          return;
        }
        dropInFlightConsumer();
      } else if (presentationInFlight->consumerHeld) {
        fail("presentation-state", "Stale frame omitted consumer release");
        return;
      }
      const bool copyMustBeDiscarded =
          event.discardPhase != FrameDiscardPhase::BeforeCopy;
      if (copyMustBeDiscarded != event.ownedCopyDiscarded) {
        fail("presentation-state", "Stale owned-copy discard mismatch");
        return;
      }
      if (event.sharedReadComplete)
        result.sharedReadCompletions++;
      result.staleFrameDiscards++;
      switch (event.discardPhase) {
      case FrameDiscardPhase::BeforeCopy:
        result.staleBeforeCopyDiscards++;
        break;
      case FrameDiscardPhase::AfterCopy:
        result.staleAfterCopyDiscards++;
        break;
      case FrameDiscardPhase::Prepared:
        result.stalePreparedDiscards++;
        break;
      case FrameDiscardPhase::BeforeInstall:
        result.staleBeforeInstallDiscards++;
        break;
      }
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      return;
    }
    if (event.kind == SurfaceEventKind::FrameInstallationFailed) {
      if (!matchesInFlight(event)) {
        fail("presentation-state", "Mismatched failed frame installation");
        return;
      }
      result.installationFailures++;
      if (event.detail == "injected-sdl-update-failure-after-copy")
        installationFailureInjected = true;
      result.maximumPresentationNanoseconds = std::max(
          result.maximumPresentationNanoseconds, event.presentationNanoseconds);
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      fail("presentation-update-failure", event.detail);
      return;
    }
    if (event.kind == SurfaceEventKind::FrameInstalled) {
      if (!matchesInFlight(event)) {
        fail("presentation-state", "Mismatched installed frame");
        return;
      }
      auto found = pools.find(event.commit.surfaceGeneration);
      if (found == pools.end()) {
        fail("presentation-state", "Installed frame generation disappeared");
        return;
      }
      found->second->installedFrames++;
      if (options.interactiveUntilStop)
        interactiveStartupComplete = true;
      currentInstalledCheckpointFrame =
          acceptance::CatalogFixtureFrameIdentity{
              event.commit.surfaceGeneration,
              event.identity.geometryRevision,
              event.commit.frameSequence};
      if (options.desktopCatalogInputFixture) {
        for (auto &barrier : checkpointBarriers) {
          if (!barrier || barrier->stale() || barrier->captureCompleted() ||
              barrier->target() !=
                  acceptance::CatalogFixtureGeometryIdentity{
                      currentInstalledCheckpointFrame->generation,
                      currentInstalledCheckpointFrame->revision})
            continue;
          const acceptance::CatalogFixtureCheckpointError installed =
              barrier->ObserveInstalled(*currentInstalledCheckpointFrame);
          if (installed != acceptance::CatalogFixtureCheckpointError::None) {
            fail("catalog-checkpoint-state",
                 acceptance::CatalogFixtureCheckpointErrorName(installed));
            return;
          }
        }
      }
      result.framesPresented++;
      result.maximumPresentationNanoseconds = std::max(
          result.maximumPresentationNanoseconds, event.presentationNanoseconds);
      presentedGeneration = event.commit.surfaceGeneration;
      presentationInFlight.reset();
      inFlightInstallationFailure = false;
      const bool presentsInitialSize =
          initialGeometry &&
          found->second->geometry.logicalWidth ==
              initialGeometry->logicalWidth &&
          found->second->geometry.logicalHeight ==
              initialGeometry->logicalHeight;
      if (presentsInitialSize &&
          found->second->installedFrames ==
              options.fixture.framesPerGeneration &&
          found->second->verifiedFrames ==
              options.fixture.framesPerGeneration &&
          options.fixture.resizeAfterFirstGeneration &&
          result.resizeRequestAttempts == 0 &&
          !options.nativeInputFixture &&
          !options.desktopCatalogInputFixture)
        requestResize();
      advanceCatalogInputFixture();
      const bool presentsResizedSize =
          resizedGeometryReceived &&
          (options.fixture.captureLatestReplacementGeometry
               ? latestGeometry && found->second->geometry.revision ==
                                       latestGeometry->revision &&
                     (!initialGeometry || found->second->geometry.revision !=
                                              initialGeometry->revision)
               : found->second->geometry.logicalWidth ==
                         options.fixture.resizedLogicalWidth &&
                     found->second->geometry.logicalHeight ==
                         options.fixture.resizedLogicalHeight);
      if (presentsResizedSize && fixtureGeneration &&
          event.commit.surfaceGeneration == *fixtureGeneration &&
          options.fixture.captureAfterSecondGeneration && !captureRequested &&
          (!options.desktopCatalogInputFixture ||
           catalogInputFixture.complete())) {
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
                {*fixtureGeneration, FixtureControlAction::BeginLiveIdle},
                &codec);
          } catch (const std::bad_alloc &) {
            codec = CodecError::CapacityExceeded;
          }
          if (codec != CodecError::None ||
              !queueControl(static_cast<uint16_t>(MessageKind::FixtureControl),
                            payload)) {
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
              found->second->verifiedFrames == expectedSecondGenerationFrames &&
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
    if (event.kind == SurfaceEventKind::CheckpointCaptured) {
      if (event.token == 0 || event.token > checkpointBarriers.size() ||
          !checkpointBarriers[event.token - 1]) {
        fail("catalog-checkpoint-state",
             "Unknown catalog checkpoint capture token");
        return;
      }
      auto &barrier = *checkpointBarriers[event.token - 1];
      const acceptance::CatalogFixtureFrameIdentity identity{
          event.commit.surfaceGeneration, event.identity.geometryRevision,
          event.commit.frameSequence};
      const bool exactPixelsCaptured = event.detail.empty();
      const acceptance::CatalogFixtureCheckpointError completed =
          barrier.ConfirmCaptureResult(identity, exactPixelsCaptured);
      if (completed == acceptance::CatalogFixtureCheckpointError::Stale &&
          event.detail == "stale-installed-identity") {
        result.catalogCheckpointStaleCaptures++;
        return;
      }
      if (completed != acceptance::CatalogFixtureCheckpointError::None ||
          !exactPixelsCaptured) {
        fail("catalog-checkpoint-capture",
             event.detail.empty()
                 ? acceptance::CatalogFixtureCheckpointErrorName(completed)
                 : event.detail);
        return;
      }
      result.catalogCheckpointCaptures++;
      advanceCatalogInputFixture();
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
          presentedGeneration.value_or(fixtureGeneration.value_or(
              initialGeneration.value_or(0)));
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
        const uint64_t teardownGeneration =
            presentedGeneration.value_or(fixtureGeneration.value_or(0));
        StateError begun =
            surfaces.BeginConsumerTeardown(teardownGeneration);
        if (begun != StateError::None && begun != StateError::QueueFull)
          fail("teardown-state", StateErrorName(begun));
      }
      return;
    }
    if (event.kind == SurfaceEventKind::Fatal)
      fail("presentation-error", event.detail);
  };

  const auto startupOrFixtureDeadline =
      startedAt + std::chrono::milliseconds(options.deadlineMilliseconds);
  auto sessionTimedOut = [&]() {
    const auto now = Clock::now();
    if (!options.interactiveUntilStop)
      return now >= startupOrFixtureDeadline;
    if (interactiveShutdownDeadline)
      return now >= *interactiveShutdownDeadline;
    return !interactiveStartupComplete && now >= startupOrFixtureDeadline;
  };
  while (!fatal && !sessionTimedOut() && !(eof && childReaped)) {
    PresentationStopReason stopReason = PresentationStopReason::None;
    if (options.presentation->StopRequested(&stopReason)) {
      if (!options.interactiveUntilStop) {
        result.stopRequested = true;
        result.stopReason = StopReasonName(stopReason);
        fail("presentation-closed", result.stopReason);
        break;
      }
      if (!interactiveShutdownStarted) {
        interactiveStoppedBeforeStartup = !interactiveStartupComplete;
        result.stopRequested = true;
        result.stopReason = StopReasonName(stopReason);
        interactiveShutdownStarted = true;
        interactiveShutdownDeadline =
            Clock::now() + std::chrono::milliseconds(
                               options.shutdownDeadlineMilliseconds);
        pendingGeometry.reset();
        if (!clearRequested) {
          MainCommand clear;
          clear.kind = MainCommandKind::ClearImages;
          if (queueMain(std::move(clear),
                        "Could not queue interactive image teardown"))
            clearRequested = true;
        }
        for (auto &[generation, value] : pools) {
          if (!value->retireRequested && !value->retireIntent)
            requestRetire(generation, RetireReason::Shutdown);
        }
      }
    }
    if (options.presentation->inputOverflowed()) {
      fail("native-input-ingress-overflow",
           "SDL input overflowed before coordinator admission");
      break;
    }
    input::integration::RawValue rawInput;
    for (size_t count = 0;
         count < 64 && options.presentation->TakeInput(&rawInput); count++) {
      if (interactiveShutdownStarted)
        continue;
      if (!acceptRawInput(rawInput))
        break;
      rawInput = {};
    }
    if (fatal)
      break;
    auto firstPool = initialGeneration ? pools.find(*initialGeneration)
                                       : pools.end();
    bool firstGenerationPresented =
        firstPool != pools.end() &&
        firstPool->second->installedFrames ==
            options.fixture.framesPerGeneration &&
        firstPool->second->verifiedFrames ==
            options.fixture.framesPerGeneration;
    if (options.nativeInputFixture && firstGenerationPresented &&
        hostInput.live() && !inputFixtureRequested) {
      if (options.presentation->RequestInputFixture())
        inputFixtureRequested = true;
      else
        fail("presentation-queue",
             "Could not queue synthetic native input fixture");
    }
    SurfaceEvent surfaceEvent;
    for (size_t count = 0; count < PatternPresentationBridge::kCapacity &&
                           options.presentation->TakeSupervisor(&surfaceEvent);
         count++) {
      handleSurfaceEvent(std::move(surfaceEvent));
      surfaceEvent = {};
    }
    if (options.presentation->overflowed())
      fail("presentation-queue", "Native presentation queue overflowed");
    if (!fatal)
      scheduleCatalogCheckpointCapture();
    if (!fatal)
      advanceCatalogInputFixture();
    if (!fatal && options.desktopCatalogInputFixture &&
        catalogInputFixture.complete() && !captureRequested) {
      MainCommand capture;
      capture.kind = MainCommandKind::CaptureView;
      capture.path = viewPngPath;
      if (queueMain(std::move(capture),
                    "Could not queue completed catalog fixture capture"))
        captureRequested = true;
    }
    if (!fatal && options.nativeInputFixture && inputFixtureFinished &&
        hostInput.live() && options.fixture.resizeAfterFirstGeneration &&
        result.resizeRequestAttempts == 0)
      requestResize();
    if (!fatal && !resizeRetryCancelled && !resizeTargetReached &&
        !activeResizeRequestToken && resizeRetryNeeded &&
        result.resizeRequestAttempts <=
            options.fixture.resizeTargetRetryLimit)
      requestResize();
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
              {fixtureGeneration.value_or(0),
               FixtureControlAction::Invalidate},
              &codec);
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
    queueInputBatch();
    retryRetireIntents();
    drainSurfaceOutbound();
    queueReadyRetires();
    drainSurfaceOutbound();
    if (options.interactiveUntilStop && interactiveShutdownStarted &&
        result.imagesCleared && pools.empty() && !result.shutdownRequested) {
      std::array<uint8_t, 4> payload{};
      wire::StoreU32(payload, 0, 1);
      if (queueControl(kShutdownRequest, payload))
        result.shutdownRequested = true;
    }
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
    for (size_t interrupted = 0; interrupted < 16 && !sessionTimedOut();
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

  if (!fatal && sessionTimedOut())
    fail(options.interactiveUntilStop && interactiveShutdownStarted
             ? "shutdown-deadline"
             : "deadline",
         options.interactiveUntilStop && interactiveShutdownStarted
             ? "Interactive desktop shutdown drain expired"
             : "BGRA surface session deadline expired");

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
  bool expectedPreparationEvidence =
      options.injectResizePreparationFailure
          ? result.preparationFailures == 1 &&
                result.oldImageRetainedAfterResizeFailure
          : result.preparationFailures == 0;
  const uint64_t accountedFrames =
      result.framesPresented + result.preparationFailures +
      result.supersededFrames + result.staleFrameDiscards;
  uint64_t expectedProviderReleases =
      options.presentationOwnership ==
              PresentationOwnership::RetainedSharedMapping
          ? result.framesPresented
          : 0;
  uint64_t expectedSharedReadCompletions =
      options.presentationOwnership ==
              PresentationOwnership::CopiedBeforePrepared
          ? result.framesPresented + result.staleAfterCopyDiscards +
                result.stalePreparedDiscards +
                result.staleBeforeInstallDiscards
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
  const bool expectedLifecycleCounts =
      replacementRejected
          ? result.surfaceRetirements + result.surfaceRejections ==
                result.surfaceOffers
          : result.surfaceRetirements == result.surfaceOffers;
  const bool completeInteractiveSession =
      options.interactiveUntilStop && !fatal && result.helloAck &&
      (interactiveStartupComplete || interactiveStoppedBeforeStartup) &&
      result.verifiedFrames == accountedFrames &&
      result.checksumMismatches == 0 &&
      result.frameReleases == result.verifiedFrames &&
      (interactiveStoppedBeforeStartup || result.surfaceOffers >= 1) &&
      expectedLifecycleCounts &&
      result.installationFailures == 0 && result.displayTicks > 0 &&
      result.geometryChanges >= 1 && result.initialScale > 0 &&
      result.imagesCleared && result.stopRequested && result.shutdownRequested &&
      result.shutdownAck && result.cleanEof && exitedNormally;
  if (completeInteractiveSession) {
    result.classification = "graceful-interactive-desktop-shutdown";
    result.detail.clear();
  } else if (!fatal && result.helloAck && result.verifiedFrames == accountedFrames &&
      result.checksumMismatches == 0 &&
      result.frameReleases == result.verifiedFrames &&
      result.surfaceOffers >= 2 && expectedLifecycleCounts &&
      result.surfaceRejections == (replacementRejected ? 1u : 0u) &&
      expectedPreparationEvidence &&
      result.providerReleases == expectedProviderReleases &&
      result.sharedReadCompletions == expectedSharedReadCompletions &&
      result.installationFailures == 0 && expectedLiveIdleEvidence &&
      (!options.nativeInputFixture || result.nativeInputFixtureInjected) &&
      (!options.desktopCatalogInputFixture ||
       (result.nativeInputFixtureInjected &&
        result.desktopCatalogInputFixtureStages == 4)) &&
      result.displayTicks > 0 && result.geometryChanges >= 2 &&
      result.initialScale > 0 && result.resizedScale > 0 &&
      (replacementRejected ||
       result.initialLogicalWidth != result.resizedLogicalWidth) &&
      resizedGeometryReceived && result.capturedView && result.imagesCleared &&
      (!replacementRejected ||
       (result.oldImageRetainedAfterOfferRejection &&
        result.resizeCoordinationClearedAfterOfferRejection)) &&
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
  session.fixture.resizeTargetRetryLimit =
      options.disableResizeTargetRetry ? 0 : 2;
  session.fixture.captureAfterSecondGeneration = true;
  session.fixture.shutdownAfterCapture = true;
  PatternResult result =
      RunBgraSurfaceSession(session, bunPath, scriptPath, addonPath);
  if (result.classification == "graceful-bgra-session-shutdown")
    result.classification = "graceful-pattern-shutdown";
  return result;
}

void PrintPatternResult(const PatternResult &result) {
  std::printf(
      "PHASE2_RESULT {\"schema\":1,\"classification\":\"%s\","
      "\"detail\":\"%s\",\"helperPid\":%d,\"childPid\":%d,"
      "\"verifiedFrames\":%llu,\"checksumMismatches\":%llu,"
      "\"frameReleases\":%llu,\"surfaceOffers\":%llu,"
      "\"surfaceRejections\":%llu,"
      "\"surfaceRetirements\":%llu,\"heartbeats\":%llu,"
      "\"lastHeartbeat\":%llu,\"peakMappedBytes\":%llu,"
      "\"framesPresented\":%llu,\"providerReleases\":%llu,"
      "\"displayTicks\":%llu,\"geometryChanges\":%llu,"
      "\"geometryConsistencyCorrections\":%llu,"
      "\"resizeObservationPolls\":%llu,"
      "\"resizeStableObservations\":%llu,"
      "\"resizeRequestAttempts\":%llu,"
      "\"resizeRequestsSuperseded\":%llu,"
      "\"differingGeometryFixtureChanges\":%llu,"
      "\"preparationFailures\":%llu,"
      "\"installationFailures\":%llu,"
      "\"sharedReadCompletions\":%llu,"
      "\"supersededFrames\":%llu,"
      "\"staleFrameDiscards\":%llu,"
      "\"staleBeforeCopyDiscards\":%llu,"
      "\"staleAfterCopyDiscards\":%llu,"
      "\"stalePreparedDiscards\":%llu,"
      "\"staleBeforeInstallDiscards\":%llu,"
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
      "\"stopEventInjected\":%s,\"nativeInputFixtureInjected\":%s,"
      "\"desktopCatalogInputFixtureStages\":%llu,"
      "\"ignoredEmulatedMouseEvents\":%llu,"
      "\"ignoredBackgroundActivations\":%llu,"
      "\"legitimateButtonEvents\":%llu,"
      "\"multiButtonHeld\":%s,"
      "\"firstUpPreservedRemainingButton\":%s,"
      "\"finalUpReachedReleaseBoundary\":%s,"
      "\"fixtureCaptureConfirmed\":%s,\"fixtureCaptureRefused\":%s,"
      "\"fixtureFinalButtonsReleased\":%s,"
      "\"fixtureFinalCaptureReleased\":%s,"
      "\"resizeCommandQueued\":%s,\"resizeCommandAccepted\":%s,"
      "\"resizeGeometryObserved\":%s,"
      "\"resizeCoordinationClearedAfterOfferRejection\":%s,"
      "\"stopRequested\":%s,"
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
      static_cast<unsigned long long>(result.geometryConsistencyCorrections),
      static_cast<unsigned long long>(result.resizeObservationPolls),
      static_cast<unsigned long long>(result.resizeStableObservations),
      static_cast<unsigned long long>(result.resizeRequestAttempts),
      static_cast<unsigned long long>(result.resizeRequestsSuperseded),
      static_cast<unsigned long long>(
          result.differingGeometryFixtureChanges),
      static_cast<unsigned long long>(result.preparationFailures),
      static_cast<unsigned long long>(result.installationFailures),
      static_cast<unsigned long long>(result.sharedReadCompletions),
      static_cast<unsigned long long>(result.supersededFrames),
      static_cast<unsigned long long>(result.staleFrameDiscards),
      static_cast<unsigned long long>(result.staleBeforeCopyDiscards),
      static_cast<unsigned long long>(result.staleAfterCopyDiscards),
      static_cast<unsigned long long>(result.stalePreparedDiscards),
      static_cast<unsigned long long>(result.staleBeforeInstallDiscards),
      static_cast<unsigned long long>(result.liveIdleWindowMilliseconds),
      static_cast<unsigned long long>(result.liveIdleCommitGrowth),
      static_cast<unsigned long long>(result.liveIdlePresentationGrowth),
      static_cast<unsigned long long>(result.fixtureInvalidationsSent),
      static_cast<unsigned long long>(result.postIdlePresentations),
      static_cast<unsigned long long>(result.maximumPresentationNanoseconds),
      static_cast<unsigned long long>(result.adapterOwnedBytes),
      static_cast<unsigned long long>(result.peakAdapterOwnedBytes),
      static_cast<unsigned long long>(result.adapterOwnedLimitBytes),
      static_cast<unsigned long long>(result.bitmapWidth),
      static_cast<unsigned long long>(result.bitmapHeight), result.initialScale,
      result.resizedScale, result.initialLogicalWidth,
      result.resizedLogicalWidth,
      result.oldImageRetainedAfterResizeFailure ? "true" : "false",
      result.oldImageRetainedAfterOfferRejection ? "true" : "false",
      result.capturedView ? "true" : "false",
      result.imagesCleared ? "true" : "false",
      result.occludedNoDraw ? "true" : "false", result.topLeftRgba[0],
      result.topLeftRgba[1], result.topLeftRgba[2], result.topLeftRgba[3],
      result.bottomLeftRgba[0], result.bottomLeftRgba[1],
      result.bottomLeftRgba[2], result.bottomLeftRgba[3],
      JsonEscape(result.viewPngPath).c_str(),
      static_cast<unsigned long long>(result.elapsedMilliseconds),
      result.helloAck ? "true" : "false",
      result.shutdownRequested ? "true" : "false",
      result.shutdownAck ? "true" : "false", result.cleanEof ? "true" : "false",
      result.childStatus, result.lockRequiredCopyExercised ? "true" : "false",
      result.stopEventInjected ? "true" : "false",
      result.nativeInputFixtureInjected ? "true" : "false",
      static_cast<unsigned long long>(
          result.desktopCatalogInputFixtureStages),
      static_cast<unsigned long long>(result.ignoredEmulatedMouseEvents),
      static_cast<unsigned long long>(result.ignoredBackgroundActivations),
      static_cast<unsigned long long>(result.legitimateButtonEvents),
      result.multiButtonHeld ? "true" : "false",
      result.firstUpPreservedRemainingButton ? "true" : "false",
      result.finalUpReachedReleaseBoundary ? "true" : "false",
      result.fixtureCaptureConfirmed ? "true" : "false",
      result.fixtureCaptureRefused ? "true" : "false",
      result.fixtureFinalButtonsReleased ? "true" : "false",
      result.fixtureFinalCaptureReleased ? "true" : "false",
      result.resizeCommandQueued ? "true" : "false",
      result.resizeCommandAccepted ? "true" : "false",
      result.resizeGeometryObserved ? "true" : "false",
      result.resizeCoordinationClearedAfterOfferRejection ? "true" : "false",
      result.stopRequested ? "true" : "false",
      JsonEscape(result.stopReason).c_str());
  std::fflush(stdout);
}

} // namespace yore::native::phase2::helper
