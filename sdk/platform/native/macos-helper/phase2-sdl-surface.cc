#include "phase2-sdl-surface.h"

#include "desktop-catalog-input-sdl.h"
#include "phase2-sdl-cocoa.h"

#include "native-input-sdl.h"
#include "phase2-pattern.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <limits>
#include <map>
#include <new>
#include <optional>
#include <span>
#include <utility>
#include <vector>

namespace yore::native::phase2::helper {

namespace {

using Clock = std::chrono::steady_clock;

enum class GeometryGuardResult {
  Match,
  Stale,
  Fatal,
};

enum class GeometryObservationResult {
  Unchanged,
  Published,
  Fatal,
};

constexpr uint64_t kMaximumOwnedBytes = 128ULL * 1024 * 1024;
constexpr uint64_t kSurfaceMetadataReserve = 64ULL * 1024;
constexpr uint64_t kLockPathProbeReserve = 1ULL * 1024 * 1024;
constexpr uint64_t kOwnedPitchAlignment = 64;
constexpr uint32_t kInputFixtureReserved = 0x594f5245; // "YORE"
constexpr uint64_t kMaximumResizeObservationPolls = 240;

struct SurfaceOwner {
  SDL_Surface *value = nullptr;

  SurfaceOwner() = default;
  explicit SurfaceOwner(SDL_Surface *surface) : value(surface) {}
  ~SurfaceOwner() {
    if (value)
      SDL_DestroySurface(value);
  }
  SurfaceOwner(SurfaceOwner &&other) noexcept
      : value(std::exchange(other.value, nullptr)) {}
  SurfaceOwner &operator=(SurfaceOwner &&other) noexcept {
    if (this != &other) {
      if (value)
        SDL_DestroySurface(value);
      value = std::exchange(other.value, nullptr);
    }
    return *this;
  }
  SurfaceOwner(const SurfaceOwner &) = delete;
  SurfaceOwner &operator=(const SurfaceOwner &) = delete;
};

struct SurfaceLock {
  SDL_Surface *surface = nullptr;
  bool locked = false;

  explicit SurfaceLock(SDL_Surface *value) : surface(value) {
    if (surface && SDL_MUSTLOCK(surface))
      locked = SDL_LockSurface(surface);
    else
      locked = surface != nullptr;
  }
  ~SurfaceLock() {
    if (surface && locked && SDL_MUSTLOCK(surface))
      SDL_UnlockSurface(surface);
  }
  explicit operator bool() const { return locked; }
};

bool FitsInt(uint64_t value) {
  return value <= static_cast<uint64_t>(std::numeric_limits<int>::max());
}

bool CheckedAdd(uint64_t left, uint64_t right, uint64_t *value) {
  if (!value || left > std::numeric_limits<uint64_t>::max() - right)
    return false;
  *value = left + right;
  return true;
}

bool CheckedMultiply(uint64_t left, uint64_t right, uint64_t *value) {
  if (!value || (right != 0 && left > std::numeric_limits<uint64_t>::max() / right))
    return false;
  *value = left * right;
  return true;
}

bool OwnedLayout(uint32_t width, uint32_t height, uint64_t *pitch,
                 uint64_t *bytes, uint64_t *charge) {
  uint64_t row = 0;
  uint64_t padded = 0;
  if (!CheckedMultiply(width, 4, &row) ||
      !CheckedAdd(row, kOwnedPitchAlignment - 1, &padded))
    return false;
  padded &= ~(kOwnedPitchAlignment - 1);
  uint64_t pixels = 0;
  uint64_t total = 0;
  if (!CheckedMultiply(padded, height, &pixels) ||
      !CheckedAdd(pixels, kSurfaceMetadataReserve, &total) ||
      !FitsInt(padded) || pixels > std::numeric_limits<size_t>::max())
    return false;
  *pitch = padded;
  *bytes = pixels;
  *charge = total;
  return true;
}

} // namespace

struct PatternSdlSurface::Impl {
  struct PreparedFrame {
    std::vector<uint8_t> pixels;
    SurfaceOwner surface;
    FrameCommit commit;
    SurfaceIdentity identity;
    uint64_t accountedBytes = 0;
  };

  struct Reservation {
    Impl *owner = nullptr;
    uint64_t amount = 0;
    ~Reservation() {
      if (owner && amount)
        owner->ReleaseOwned(amount);
    }
    void Transfer() {
      owner = nullptr;
      amount = 0;
    }
  };

  std::shared_ptr<PatternPresentationBridge> bridge;
  PatternSdlSurfaceOptions options;
  SDL_Window *window = nullptr;
  std::map<uint64_t, PreparedFrame> pending;
  std::optional<PreparedFrame> current;
  SurfaceGeometry lastGeometry;
  uint64_t nextGeometryRevision = 1;
  uint64_t iterations = 0;
  uint64_t ownedBytes = 0;
  uint64_t peakOwnedBytes = 0;
  uint64_t geometryConsistencyCorrections = 0;
  SDL_MouseButtonFlags heldButtons = 0;
  double lastPointerX = 0;
  double lastPointerY = 0;
  bool hasPointerPos = false;
  bool focused = false;
  bool captureConfirmed = false;
  bool tornDown = false;
  bool lockRequiredCopyExercised = false;
  bool stopEventInjected = false;
  bool inputFixtureActive = false;
  uint32_t fixtureFocusLosses = 0;
  uint32_t ignoredEmulatedMouseEvents = 0;
  uint32_t ignoredBackgroundActivations = 0;
  uint32_t legitimateButtonEvents = 0;
  bool multiButtonHeld = false;
  bool firstUpPreservedRemainingButton = false;
  bool finalUpReachedReleaseBoundary = false;
  bool fixtureCaptureConfirmed = false;
  bool fixtureCaptureRefused = false;
  bool captureHeldPastFirstUp = false;
  bool fixtureCaptureReleased = false;
  bool resizeObservationPending = false;
  uint64_t activeResizeRequestToken = 0;
  int pendingResizeWidth = 0;
  int pendingResizeHeight = 0;
  uint64_t resizeObservationPolls = 0;
  uint64_t lastResizePollDisplayTick = std::numeric_limits<uint64_t>::max();
  uint32_t resizeStableObservations = 0;
  bool resizeEventObserved = false;
  bool resizePixelEventObserved = false;
  bool staleFrameFixtureInjected = false;
  bool resizeRequestSupersessionInjected = false;
  bool resizeRequestHasSettled = false;
  uint64_t differingGeometryFixtureChanges = 0;
  bool surfaceQueryFailureInjected = false;
  int lastResizeEventWidth = 0;
  int lastResizeEventHeight = 0;
  int lastResizePixelWidth = 0;
  int lastResizePixelHeight = 0;
  SdlCocoaWindowState lastCocoaWindowState;
  uint32_t catalogInputCompletionEvent = 0;

  uint64_t DisplayTicks() const { return iterations; }

  bool QueueInput(input::integration::RawValue value) {
    if (bridge->QueueInput(std::move(value)))
      return true;
    QueueFatal("SDL native input ingress overflow");
    return false;
  }

  bool OwnWindow(SDL_WindowID id) const {
    return window && id == SDL_GetWindowID(window);
  }

  void PublishFocus(bool value, uint64_t timestampNanoseconds) {
    focused = value;
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Focus;
    raw.timestampNanoseconds = timestampNanoseconds;
    raw.focused = value;
    QueueInput(std::move(raw));
  }

  void PublishCapture(input::CaptureState state,
                      uint64_t timestampNanoseconds) {
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Capture;
    raw.timestampNanoseconds = timestampNanoseconds;
    raw.capture = {input::kSingleMousePointerId, state};
    QueueInput(std::move(raw));
  }

  input::CaptureState AcquireCapture() {
    if (captureConfirmed)
      return input::CaptureState::Confirmed;
    const bool accepted = SDL_CaptureMouse(true);
    const bool observed =
        (SDL_GetWindowFlags(window) & SDL_WINDOW_MOUSE_CAPTURE) != 0;
    captureConfirmed = accepted && observed;
    return captureConfirmed ? input::CaptureState::Confirmed
                            : input::CaptureState::Refused;
  }

  void ReleaseCapture(uint64_t timestampNanoseconds,
                      input::CaptureState successState) {
    if (!captureConfirmed)
      return;
    const bool released = SDL_CaptureMouse(false);
    const bool remains =
        (SDL_GetWindowFlags(window) & SDL_WINDOW_MOUSE_CAPTURE) != 0;
    captureConfirmed = remains;
    if (!released || remains) {
      PublishCapture(input::CaptureState::Lost, timestampNanoseconds);
      if (remains)
        QueueFatal("SDL mouse capture remained active after release");
      return;
    }
    if (inputFixtureActive && successState == input::CaptureState::Released)
      fixtureCaptureReleased = true;
    PublishCapture(successState, timestampNanoseconds);
  }

  void CompleteInputFixture() {
    const bool finalButtonsReleased = heldButtons == 0;
    const bool finalCaptureReleased = !captureConfirmed;
    if (ignoredEmulatedMouseEvents != 4 ||
        ignoredBackgroundActivations != 3 || legitimateButtonEvents != 4 ||
        !multiButtonHeld || !firstUpPreservedRemainingButton ||
        !finalUpReachedReleaseBoundary || !finalButtonsReleased ||
        !finalCaptureReleased ||
        (fixtureCaptureConfirmed &&
         (!captureHeldPastFirstUp || !fixtureCaptureReleased))) {
      QueueFatal("SDL input fixture adapter-state invariant failed");
      return;
    }
    SurfaceEvent complete;
    complete.kind = SurfaceEventKind::InputFixtureInjected;
    complete.displayTicks = DisplayTicks();
    complete.ignoredEmulatedMouseEvents = ignoredEmulatedMouseEvents;
    complete.ignoredBackgroundActivations = ignoredBackgroundActivations;
    complete.legitimateButtonEvents = legitimateButtonEvents;
    complete.multiButtonHeld = multiButtonHeld;
    complete.firstUpPreservedRemainingButton =
        firstUpPreservedRemainingButton;
    complete.finalUpReachedReleaseBoundary = finalUpReachedReleaseBoundary;
    complete.fixtureCaptureConfirmed = fixtureCaptureConfirmed;
    complete.fixtureCaptureRefused = fixtureCaptureRefused;
    complete.fixtureFinalButtonsReleased = finalButtonsReleased;
    complete.fixtureFinalCaptureReleased = finalCaptureReleased;
    inputFixtureActive = false;
    if (!bridge->QueueSupervisor(std::move(complete)))
      QueueFatal("SDL input fixture completion queue overflow");
  }

  bool ReserveOwned(uint64_t amount, Reservation *reservation) {
    if (!reservation || amount > kMaximumOwnedBytes - ownedBytes)
      return false;
    ownedBytes += amount;
    peakOwnedBytes = std::max(peakOwnedBytes, ownedBytes);
    reservation->owner = this;
    reservation->amount = amount;
    return true;
  }

  void ReleaseOwned(uint64_t amount) {
    if (amount > ownedBytes) {
      ownedBytes = 0;
      QueueFatal("SDL owned-memory accounting underflow");
      return;
    }
    ownedBytes -= amount;
  }

  void ReleaseFrame(PreparedFrame *frame) {
    if (!frame)
      return;
    ReleaseOwned(frame->accountedBytes);
    frame->accountedBytes = 0;
  }

  void QueueFatal(const std::string &detail) {
    SurfaceEvent event;
    event.kind = SurfaceEventKind::Fatal;
    event.detail = detail;
    event.displayTicks = DisplayTicks();
    event.resizeObservationPolls = resizeObservationPolls;
    event.resizeStableObservations = resizeStableObservations;
    bridge->QueueSupervisor(std::move(event));
  }

  bool OnMainThread(const char *operation) {
    if (SDL_IsMainThread())
      return true;
    QueueFatal(std::string("SDL main-thread violation: ") + operation);
    return false;
  }

  bool VerifyLockRequiredCopy(std::string *error) {
    Reservation reservation;
    if (!ReserveOwned(kLockPathProbeReserve, &reservation)) {
      *error = "SDL lock-path probe exceeded the owned-memory cap";
      return false;
    }
    SurfaceOwner source(SDL_CreateSurface(8, 8, SDL_PIXELFORMAT_BGRA32));
    SurfaceOwner destination(
        SDL_CreateSurface(8, 8, SDL_PIXELFORMAT_BGRA32));
    if (!source.value || !destination.value) {
      *error = std::string("SDL lock-path surface allocation failed: ") +
               SDL_GetError();
      return false;
    }
    const Uint32 key = SDL_MapSurfaceRGB(source.value, 7, 11, 13);
    if (!SDL_FillSurfaceRect(source.value, nullptr, key) ||
        !SDL_SetSurfaceColorKey(source.value, true, key) ||
        !SDL_SetSurfaceRLE(source.value, true) ||
        !SDL_BlitSurface(source.value, nullptr, destination.value, nullptr) ||
        !SDL_MUSTLOCK(source.value)) {
      *error = std::string("SDL could not activate the lock-required path: ") +
               SDL_GetError();
      return false;
    }
    {
      SurfaceLock sourceLock(source.value);
      SurfaceLock destinationLock(destination.value);
      if (!sourceLock || !destinationLock ||
          !(source.value->flags & SDL_SURFACE_LOCKED) ||
          !SDL_ConvertPixels(source.value->w, source.value->h,
                             source.value->format, source.value->pixels,
                             source.value->pitch, destination.value->format,
                             destination.value->pixels,
                             destination.value->pitch)) {
        *error = std::string("SDL lock-required conversion failed: ") +
                 SDL_GetError();
        return false;
      }
    }
    if (source.value->flags & SDL_SURFACE_LOCKED) {
      *error = "SDL lock-required source remained locked after conversion";
      return false;
    }
    lockRequiredCopyExercised = true;
    return true;
  }

  bool QueryGeometry(SurfaceGeometry *geometry) {
    SdlCocoaWindowState cocoaState;
    std::string cocoaError;
    if (!QuerySdlCocoaWindowState(window, &cocoaState, &cocoaError)) {
      SDL_SetError("%s", cocoaError.c_str());
      return false;
    }
    lastCocoaWindowState = cocoaState;
    const double logicalWidth = cocoaState.logicalWidth;
    const double logicalHeight = cocoaState.logicalHeight;
    const double pixelWidth = cocoaState.backingWidth;
    const double pixelHeight = cocoaState.backingHeight;
    const double scaleX = pixelWidth / logicalWidth;
    const double scaleY = pixelHeight / logicalHeight;
    if (logicalWidth <= 0 || logicalHeight <= 0 || pixelWidth <= 0 ||
        pixelHeight <= 0 || !std::isfinite(scaleX) ||
        !std::isfinite(scaleY) || scaleX <= 0 || scaleY <= 0 ||
        std::abs(scaleX - scaleY) > 0.01 ||
        pixelWidth > std::numeric_limits<uint32_t>::max() ||
        pixelHeight > std::numeric_limits<uint32_t>::max())
      return false;
    geometry->revision = 0;
    geometry->logicalWidth = logicalWidth;
    geometry->logicalHeight = logicalHeight;
    geometry->scale = (scaleX + scaleY) / 2.0;
    geometry->pixelWidth = static_cast<uint32_t>(std::llround(pixelWidth));
    geometry->pixelHeight = static_cast<uint32_t>(std::llround(pixelHeight));
    return true;
  }

  static bool SameGeometryValues(const SurfaceGeometry &left,
                                 const SurfaceGeometry &right) {
    return left.logicalWidth == right.logicalWidth &&
           left.logicalHeight == right.logicalHeight &&
           left.pixelWidth == right.pixelWidth &&
           left.pixelHeight == right.pixelHeight && left.scale == right.scale;
  }

  GeometryObservationResult
  ObserveGeometryValue(SurfaceGeometry geometry, bool force,
                       const char *source, SurfaceGeometry *observed = nullptr) {
    if (!force && lastGeometry.revision != 0 &&
        SameGeometryValues(geometry, lastGeometry)) {
      if (observed)
        *observed = lastGeometry;
      return GeometryObservationResult::Unchanged;
    }
    if (nextGeometryRevision == 0) {
      QueueFatal("SDL geometry revision exhausted");
      return GeometryObservationResult::Fatal;
    }
    geometry.revision = nextGeometryRevision++;
    lastGeometry = geometry;
    if (observed)
      *observed = geometry;
    std::fprintf(stderr,
                 "SDL_GEOMETRY revision=%llu source=%s logical=%.3fx%.3f "
                 "pixels=%ux%u scale=%.3f zoomed=%s miniaturized=%s "
                 "fullscreen=%s tick=%llu\n",
                 static_cast<unsigned long long>(geometry.revision), source,
                 geometry.logicalWidth, geometry.logicalHeight,
                 geometry.pixelWidth, geometry.pixelHeight, geometry.scale,
                 lastCocoaWindowState.zoomed ? "true" : "false",
                 lastCocoaWindowState.miniaturized ? "true" : "false",
                 lastCocoaWindowState.fullscreen ? "true" : "false",
                 static_cast<unsigned long long>(DisplayTicks()));
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Geometry;
    raw.timestampNanoseconds = SDL_GetTicksNS();
    raw.geometry = {geometry.revision,
                    0,
                    geometry.logicalWidth,
                    geometry.logicalHeight,
                    geometry.scale,
                    geometry.pixelWidth,
                    geometry.pixelHeight};
    if (!QueueInput(std::move(raw)))
      return GeometryObservationResult::Fatal;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::Geometry;
    event.geometry = geometry;
    event.displayTicks = DisplayTicks();
    if (!bridge->QueueSupervisor(std::move(event))) {
      QueueFatal("SDL geometry event queue overflow");
      return GeometryObservationResult::Fatal;
    }
    return GeometryObservationResult::Published;
  }

  GeometryObservationResult
  ObserveActualGeometry(bool force, const char *source,
                        SurfaceGeometry *observed = nullptr) {
    if (tornDown || !window || !OnMainThread("geometry"))
      return GeometryObservationResult::Fatal;
    SurfaceGeometry geometry;
    if (!QueryGeometry(&geometry)) {
      QueueFatal(std::string("SDL geometry query failed: ") + SDL_GetError());
      return GeometryObservationResult::Fatal;
    }
    return ObserveGeometryValue(geometry, force, source, observed);
  }

  void PublishGeometry(bool force = false, const char *source = "query") {
    ObserveActualGeometry(force, source);
  }

  GeometryGuardResult GeometryMatches(const SurfaceIdentity &identity,
                                      uint32_t pixelWidth,
                                      uint32_t pixelHeight) {
    SurfaceGeometry actual;
    if (ObserveActualGeometry(false, "geometry-guard", &actual) ==
        GeometryObservationResult::Fatal)
      return GeometryGuardResult::Fatal;
    return identity.generation != 0 && identity.geometryRevision != 0 &&
                   identity.geometryRevision == lastGeometry.revision &&
                   pixelWidth == lastGeometry.pixelWidth &&
                   pixelHeight == lastGeometry.pixelHeight
               ? GeometryGuardResult::Match
               : GeometryGuardResult::Stale;
  }

  bool PublishBackingGeometry(SDL_Surface *surface) {
    SurfaceGeometry actual;
    if (!surface || !QueryGeometry(&actual)) {
      QueueFatal(std::string("SDL backing geometry query failed: ") +
                 SDL_GetError());
      return false;
    }
    actual.pixelWidth = static_cast<uint32_t>(surface->w);
    actual.pixelHeight = static_cast<uint32_t>(surface->h);
    return ObserveGeometryValue(actual, false, "backing-guard") !=
           GeometryObservationResult::Fatal;
  }

  void QueueDiscard(const MainCommand &command, FrameDiscardPhase phase,
                    bool sharedReadComplete, bool ownedCopyDiscarded) {
    SurfaceEvent event;
    event.kind = SurfaceEventKind::FrameDiscarded;
    event.token = command.token;
    event.commit = command.commit;
    event.identity = command.identity;
    event.discardPhase = phase;
    event.displayTicks = DisplayTicks();
    event.sharedReadComplete = sharedReadComplete;
    event.consumerReleaseRequired =
        command.consumerReleaseRequiredOnDiscard;
    event.ownedCopyDiscarded = ownedCopyDiscarded;
    if (!bridge->QueueSupervisor(std::move(event)))
      QueueFatal("SDL discarded-frame event queue overflow");
  }

  void InjectSameSizeGeometryRevision(StaleFrameFixturePhase phase) {
    if (staleFrameFixtureInjected || options.staleFrameFixture != phase)
      return;
    staleFrameFixtureInjected = true;
    PublishGeometry(true, "stale-fixture");
  }

  bool ApplyDifferingGeometryFixture(StaleFrameFixturePhase phase) {
    if (options.differingGeometryFixture !=
            DifferingGeometryFixture::BeforeInstallThenBeforeCopy ||
        !resizeRequestHasSettled)
      return true;
    int width = 0;
    int height = 0;
    const char *source = nullptr;
    if (phase == StaleFrameFixturePhase::BeforeInstall &&
        differingGeometryFixtureChanges == 0) {
      width = 448;
      height = 272;
      source = "differing-fixture-before-install";
    } else if (phase == StaleFrameFixturePhase::BeforeCopy &&
               differingGeometryFixtureChanges == 1) {
      width = 464;
      height = 280;
      source = "differing-fixture-repeated-change";
    } else {
      return true;
    }
    std::string resizeError;
    if (!SetSdlCocoaWindowContentSize(window, width, height, &resizeError)) {
      QueueFatal(resizeError);
      return false;
    }
    SurfaceGeometry actual;
    if (!QueryGeometry(&actual)) {
      QueueFatal(std::string("SDL differing geometry fixture query failed: ") +
                 SDL_GetError());
      return false;
    }
    if (actual.logicalWidth != width || actual.logicalHeight != height) {
      QueueFatal("SDL differing geometry fixture did not reach requested native size");
      return false;
    }
    if (!RepaintCurrentAfterResize())
      return false;
    if (ObserveGeometryValue(actual, false, source) ==
        GeometryObservationResult::Fatal)
      return false;
    differingGeometryFixtureChanges++;
    return true;
  }

  void ClearResizeRequest() {
    resizeObservationPending = false;
    activeResizeRequestToken = 0;
    pendingResizeWidth = 0;
    pendingResizeHeight = 0;
    lastResizePollDisplayTick = std::numeric_limits<uint64_t>::max();
    resizeEventObserved = false;
    resizePixelEventObserved = false;
    lastResizeEventWidth = 0;
    lastResizeEventHeight = 0;
    lastResizePixelWidth = 0;
    lastResizePixelHeight = 0;
  }

  bool SettleResizeRequest(SurfaceGeometry actual, bool superseded,
                           const char *source) {
    if (!resizeObservationPending || activeResizeRequestToken == 0) {
      QueueFatal("SDL resize request settled without active identity");
      return false;
    }
    const uint64_t requestToken = activeResizeRequestToken;
    const uint64_t polls = resizeObservationPolls;
    const uint32_t stable = resizeStableObservations;
    ClearResizeRequest();
    resizeRequestHasSettled = true;
    if (!RepaintCurrentAfterResize())
      return false;
    GeometryObservationResult observed =
        ObserveGeometryValue(actual, superseded, source, &actual);
    if (observed == GeometryObservationResult::Fatal)
      return false;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::ResizeGeometryObserved;
    event.token = requestToken;
    event.geometry = actual;
    event.displayTicks = DisplayTicks();
    event.resizeObservationPolls = polls;
    event.resizeStableObservations = stable;
    event.resizeRequestSuperseded = superseded;
    if (!bridge->QueueSupervisor(std::move(event))) {
      QueueFatal("SDL resize-observed event queue overflow");
      return false;
    }
    return true;
  }

  bool ApplyPendingResize() {
    resizeObservationPolls = 0;
    lastResizePollDisplayTick = std::numeric_limits<uint64_t>::max();
    resizeStableObservations = 0;
    resizeEventObserved = false;
    resizePixelEventObserved = false;
    lastResizeEventWidth = 0;
    lastResizeEventHeight = 0;
    lastResizePixelWidth = 0;
    lastResizePixelHeight = 0;
    std::string resizeError;
    if (!SetSdlCocoaWindowContentSize(window, pendingResizeWidth,
                                      pendingResizeHeight, &resizeError)) {
      QueueFatal(resizeError);
      ClearResizeRequest();
      return false;
    }
    resizeObservationPending = true;
    if (options.supersedeFirstResizeRequest &&
        !resizeRequestSupersessionInjected) {
      resizeRequestSupersessionInjected = true;
      std::string fixtureError;
      if (!SetSdlCocoaWindowContentSize(window, 432, 256, &fixtureError)) {
        QueueFatal(fixtureError);
        ClearResizeRequest();
        return false;
      }
      resizeEventObserved = true;
    }
    PollPendingResize();
    return true;
  }

  bool BeginResize(int width, int height, uint64_t requestToken) {
    if (resizeObservationPending || requestToken == 0) {
      QueueFatal("SDL resize request overlapped an active resize");
      return false;
    }
    activeResizeRequestToken = requestToken;
    pendingResizeWidth = width;
    pendingResizeHeight = height;
    SurfaceEvent accepted;
    accepted.kind = SurfaceEventKind::ResizeCommandAccepted;
    accepted.token = requestToken;
    accepted.displayTicks = DisplayTicks();
    accepted.geometry.logicalWidth = width;
    accepted.geometry.logicalHeight = height;
    if (!bridge->QueueSupervisor(std::move(accepted))) {
      QueueFatal("SDL resize-accepted event queue overflow");
      ClearResizeRequest();
      return false;
    }
    return ApplyPendingResize();
  }

  void PollPendingResize() {
    if (!resizeObservationPending)
      return;
    if (lastResizePollDisplayTick == DisplayTicks())
      return;
    lastResizePollDisplayTick = DisplayTicks();
    resizeObservationPolls++;
    SurfaceGeometry geometry;
    if (!QueryGeometry(&geometry)) {
      QueueFatal(std::string("SDL pending resize geometry query failed: ") +
                 SDL_GetError());
      ClearResizeRequest();
      return;
    }
    SDL_Surface *destination = SDL_GetWindowSurface(window);
    const bool geometryMatchesTarget =
        geometry.logicalWidth == pendingResizeWidth &&
        geometry.logicalHeight == pendingResizeHeight;
    const bool destinationMatchesTarget =
        destination &&
        destination->w == static_cast<int>(geometry.pixelWidth) &&
        destination->h == static_cast<int>(geometry.pixelHeight);
    auto expireUnstableResize = [&]() {
      if (resizeObservationPolls < kMaximumResizeObservationPolls)
        return false;
      QueueFatal(
          "SDL resize backing did not stabilize requested=" +
          std::to_string(pendingResizeWidth) + "x" +
          std::to_string(pendingResizeHeight) + " observed=" +
          std::to_string(static_cast<int>(geometry.logicalWidth)) + "x" +
          std::to_string(static_cast<int>(geometry.logicalHeight)) +
          " pixels=" + std::to_string(geometry.pixelWidth) + "x" +
          std::to_string(geometry.pixelHeight) + " surface=" +
          (destination ? std::to_string(destination->w) + "x" +
                             std::to_string(destination->h)
                       : std::string("null")) +
          " event=" +
          (lastResizeEventWidth > 0 && lastResizeEventHeight > 0
               ? std::to_string(lastResizeEventWidth) + "x" +
                     std::to_string(lastResizeEventHeight)
               : std::string("none")) +
          " eventAccepted=" + (resizeEventObserved ? "true" : "false") +
          " pixelEvent=" +
          (lastResizePixelWidth > 0 && lastResizePixelHeight > 0
               ? std::to_string(lastResizePixelWidth) + "x" +
                     std::to_string(lastResizePixelHeight)
               : std::string("none")) +
          " pixelEventAccepted=" +
          (resizePixelEventObserved ? "true" : "false") +
          " flags=" + std::to_string(SDL_GetWindowFlags(window)) +
          " cocoaZoomed=" +
          (lastCocoaWindowState.zoomed ? "true" : "false") +
          " cocoaMiniaturized=" +
          (lastCocoaWindowState.miniaturized ? "true" : "false") +
          " cocoaFullscreen=" +
          (lastCocoaWindowState.fullscreen ? "true" : "false"));
      ClearResizeRequest();
      return true;
    };
    if (!geometryMatchesTarget &&
        (resizeEventObserved || resizePixelEventObserved)) {
      resizeStableObservations = 0;
      SettleResizeRequest(geometry, true, "resize-superseded");
      return;
    }
    if (!resizeEventObserved) {
      resizeStableObservations = 0;
      expireUnstableResize();
      return;
    }
    if (!resizePixelEventObserved) {
      resizeStableObservations = 0;
      expireUnstableResize();
      return;
    }
    if (!geometryMatchesTarget) {
      resizeStableObservations = 0;
      expireUnstableResize();
      return;
    }
    if (!destinationMatchesTarget) {
      resizeStableObservations = 0;
      expireUnstableResize();
      return;
    }
    resizeStableObservations++;
    SettleResizeRequest(geometry, false, "resize-observed");
  }

  void Prepare(const MainCommand &command) {
    SurfaceEvent event;
    event.token = command.token;
    event.commit = command.commit;
    event.identity = command.identity;
    event.displayTicks = DisplayTicks();
    event.previousImageRetained = current.has_value();
    if (!OnMainThread("prepare") || !command.pool ||
        command.commit.slot >= kSlotCount || pending.contains(command.token) ||
        pending.size() >= 2) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "invalid-sdl-frame-preparation-request";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    const SurfaceOffer &offer = command.pool->offer();
    if (!ApplyDifferingGeometryFixture(StaleFrameFixturePhase::BeforeCopy))
      return;
    InjectSameSizeGeometryRevision(StaleFrameFixturePhase::BeforeCopy);
    GeometryGuardResult initialGuard =
        offer.surfaceGeneration == command.identity.generation &&
                offer.geometryRevision == command.identity.geometryRevision
            ? GeometryMatches(command.identity, offer.layout.width,
                              offer.layout.height)
            : GeometryGuardResult::Stale;
    if (initialGuard == GeometryGuardResult::Fatal)
      return;
    if (initialGuard == GeometryGuardResult::Stale) {
      QueueDiscard(command, FrameDiscardPhase::BeforeCopy, false, false);
      return;
    }
    if (command.injectPreparationFailure) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "injected-resize-sdl-copy-preparation-failure";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    std::span<const uint8_t> pixels =
        command.pool->PixelBytesForPresentation(command.commit.slot);
    uint64_t minimumRowBytes = static_cast<uint64_t>(offer.layout.width) * 4;
    if (pixels.size() != offer.layout.pixelBytes ||
        offer.layout.rowBytes < minimumRowBytes ||
        !FitsInt(offer.layout.width) || !FitsInt(offer.layout.height) ||
        !FitsInt(offer.layout.rowBytes)) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "invalid-sdl-source-layout";
      bridge->QueueSupervisor(std::move(event));
      return;
    }

    uint64_t ownedPitch = 0;
    uint64_t ownedPixelBytes = 0;
    uint64_t persistentCharge = 0;
    if (!OwnedLayout(offer.layout.width, offer.layout.height, &ownedPitch,
                     &ownedPixelBytes, &persistentCharge)) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "SDL owned-copy layout overflow";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    uint64_t reservationBytes = 0;
    if (!CheckedAdd(persistentCharge, kSurfaceMetadataReserve,
                    &reservationBytes)) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "SDL owned-copy accounting overflow";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    Reservation reservation;
    if (!ReserveOwned(reservationBytes, &reservation)) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "SDL owned-copy memory cap exceeded";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    std::vector<uint8_t> ownedPixels;
    try {
      ownedPixels.resize(static_cast<size_t>(ownedPixelBytes));
    } catch (const std::bad_alloc &) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "SDL owned-copy pixel allocation failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    SurfaceOwner source(SDL_CreateSurfaceFrom(
        static_cast<int>(offer.layout.width),
        static_cast<int>(offer.layout.height), SDL_PIXELFORMAT_BGRA32,
        const_cast<uint8_t *>(pixels.data()),
        static_cast<int>(offer.layout.rowBytes)));
    SurfaceOwner owned(SDL_CreateSurfaceFrom(
        static_cast<int>(offer.layout.width),
        static_cast<int>(offer.layout.height), SDL_PIXELFORMAT_BGRA32,
        ownedPixels.data(), static_cast<int>(ownedPitch)));
    if (!source.value || !owned.value || owned.value->pitch <= 0 ||
        static_cast<uint64_t>(owned.value->pitch) != ownedPitch) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = std::string("SDL surface allocation failed: ") +
                     SDL_GetError();
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    {
      SurfaceLock sourceLock(source.value);
      SurfaceLock ownedLock(owned.value);
      if (!sourceLock || !ownedLock ||
          !SDL_ConvertPixels(source.value->w, source.value->h,
                             source.value->format, source.value->pixels,
                             source.value->pitch, owned.value->format,
                             owned.value->pixels, owned.value->pitch)) {
        event.kind = SurfaceEventKind::FramePreparationFailed;
        event.detail = std::string("SDL BGRA copy failed: ") + SDL_GetError();
        bridge->QueueSupervisor(std::move(event));
        return;
      }
      const auto *sourceBytes =
          static_cast<const uint8_t *>(source.value->pixels);
      for (int y = 0; y < source.value->h; y++) {
        const uint8_t *row = sourceBytes +
                             static_cast<size_t>(y) * source.value->pitch;
        for (int x = 0; x < source.value->w; x++) {
          if (row[static_cast<size_t>(x) * 4 + 3] != 255) {
            event.kind = SurfaceEventKind::FramePreparationFailed;
            event.detail = "SDL gate requires opaque BGRA source pixels";
            bridge->QueueSupervisor(std::move(event));
            return;
          }
        }
      }
    }

    InjectSameSizeGeometryRevision(StaleFrameFixturePhase::AfterCopy);
    GeometryGuardResult copiedGuard = GeometryMatches(
        command.identity, offer.layout.width, offer.layout.height);
    if (copiedGuard == GeometryGuardResult::Fatal)
      return;
    if (copiedGuard == GeometryGuardResult::Stale) {
      QueueDiscard(command, FrameDiscardPhase::AfterCopy, true, true);
      return;
    }

    ReleaseOwned(kSurfaceMetadataReserve);
    reservation.amount -= kSurfaceMetadataReserve;
    try {
      pending.emplace(command.token,
                      PreparedFrame{std::move(ownedPixels), std::move(owned),
                                    command.commit, command.identity,
                                    persistentCharge});
    } catch (const std::bad_alloc &) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "SDL prepared-frame allocation failed";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    reservation.Transfer();
    event.kind = SurfaceEventKind::FramePrepared;
    event.sharedReadComplete = true;
    if (!bridge->QueueSupervisor(std::move(event))) {
      Discard(command);
      QueueFatal("SDL prepared-frame event queue overflow");
    }
  }

  void Install(const MainCommand &command) {
    auto found = pending.find(command.token);
    if (found == pending.end() || !OnMainThread("install")) {
      QueueFatal("Unknown SDL prepared-frame install token");
      return;
    }
    PreparedFrame &prepared = found->second;
    SurfaceEvent event;
    event.token = command.token;
    event.commit = prepared.commit;
    event.identity = prepared.identity;
    event.displayTicks = DisplayTicks();
    if (!ApplyDifferingGeometryFixture(StaleFrameFixturePhase::BeforeInstall))
      return;
    InjectSameSizeGeometryRevision(StaleFrameFixturePhase::BeforeInstall);
    GeometryGuardResult installGuard =
        command.identity == prepared.identity
            ? GeometryMatches(
                  prepared.identity,
                  static_cast<uint32_t>(prepared.surface.value->w),
                  static_cast<uint32_t>(prepared.surface.value->h))
            : GeometryGuardResult::Stale;
    if (installGuard == GeometryGuardResult::Fatal)
      return;
    if (installGuard == GeometryGuardResult::Stale) {
      MainCommand discarded = command;
      discarded.commit = prepared.commit;
      discarded.identity = prepared.identity;
      ReleaseFrame(&prepared);
      pending.erase(found);
      // Shared storage was already released when FramePrepared was emitted;
      // this event owns only the copied SDL surface.
      QueueDiscard(discarded, FrameDiscardPhase::BeforeInstall, false, true);
      return;
    }
    SDL_Surface *destination = nullptr;
    bool injectedQueryFailure = false;
    if (options.injectSurfaceQueryFailure && !surfaceQueryFailureInjected) {
      surfaceQueryFailureInjected = true;
      injectedQueryFailure = true;
      SDL_SetError("injected matching-geometry surface query failure");
    } else {
      destination = SDL_GetWindowSurface(window);
    }
    if (!destination) {
      event.kind = SurfaceEventKind::FrameInstallationFailed;
      event.detail = injectedQueryFailure
                         ? "injected-sdl-window-surface-query-failure"
                         : std::string("SDL_GetWindowSurface failed: ") +
                               SDL_GetError();
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    if (destination->w <= 0 || destination->h <= 0 ||
        destination->pitch <= 0) {
      event.kind = SurfaceEventKind::FrameInstallationFailed;
      event.detail = "SDL window surface has invalid dimensions or pitch";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    if (destination->w != prepared.surface.value->w ||
        destination->h != prepared.surface.value->h) {
      if (!PublishBackingGeometry(destination))
        return;
      MainCommand discarded = command;
      discarded.commit = prepared.commit;
      discarded.identity = prepared.identity;
      ReleaseFrame(&prepared);
      pending.erase(found);
      QueueDiscard(discarded, FrameDiscardPhase::BeforeInstall, false, true);
      return;
    }
    {
      SurfaceLock sourceLock(prepared.surface.value);
      SurfaceLock destinationLock(destination);
      if (!sourceLock || !destinationLock ||
          !SDL_ConvertPixels(destination->w, destination->h,
                             prepared.surface.value->format,
                             prepared.surface.value->pixels,
                             prepared.surface.value->pitch,
                             destination->format, destination->pixels,
                             destination->pitch)) {
        event.kind = SurfaceEventKind::FrameInstallationFailed;
        event.detail = std::string("SDL window surface conversion failed: ") +
                       SDL_GetError();
        bridge->QueueSupervisor(std::move(event));
        return;
      }
    }
    const auto started = Clock::now();
    bool updated = !command.injectInstallationFailure &&
                   SDL_UpdateWindowSurface(window);
    event.presentationNanoseconds = static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now() -
                                                             started)
            .count());
    if (!updated) {
      event.kind = SurfaceEventKind::FrameInstallationFailed;
      event.detail = command.injectInstallationFailure
                         ? "injected-sdl-update-failure-after-copy"
                         : std::string("SDL_UpdateWindowSurface failed: ") +
                               SDL_GetError();
      // The SDL-owned destination may already contain the copied pixels.
      // Keep the safe owned source until terminal teardown; no last-frame
      // preservation is claimed and no retry is attempted in this gate.
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    if (current) {
      ReleaseFrame(&*current);
      current.reset();
    }
    current = std::move(prepared);
    pending.erase(found);
    event.kind = SurfaceEventKind::FrameInstalled;
    if (!bridge->QueueSupervisor(std::move(event)))
      QueueFatal("SDL installed-frame event queue overflow");
  }

  bool RepaintCurrentAfterResize() {
    if (!current)
      return true;
    SDL_Surface *destination = SDL_GetWindowSurface(window);
    if (!destination || destination->w <= 0 || destination->h <= 0 ||
        destination->pitch <= 0 ||
        !SDL_StretchSurface(current->surface.value, nullptr, destination,
                            nullptr, SDL_SCALEMODE_LINEAR) ||
        !SDL_UpdateWindowSurface(window)) {
      QueueFatal(std::string("SDL retained-frame resize repaint failed: ") +
                 SDL_GetError());
      return false;
    }
    return true;
  }

  void Discard(const MainCommand &command) {
    auto found = pending.find(command.token);
    if (found == pending.end())
      return;
    MainCommand discarded = command;
    discarded.commit = found->second.commit;
    discarded.identity = found->second.identity;
    ReleaseFrame(&found->second);
    pending.erase(found);
    // FramePrepared already reported completion of the shared read.
    QueueDiscard(discarded, FrameDiscardPhase::Prepared, false, true);
  }

  void ClearImages() {
    for (auto &[token, frame] : pending) {
      (void)token;
      ReleaseFrame(&frame);
    }
    pending.clear();
    if (current)
      ReleaseFrame(&*current);
    current.reset();
    SurfaceEvent event;
    event.kind = SurfaceEventKind::ImagesCleared;
    event.displayTicks = DisplayTicks();
    bridge->QueueSupervisor(std::move(event));
  }

  void Capture(const std::string &path, const MainCommand *checkpoint = nullptr) {
    SurfaceEvent event;
    event.kind = checkpoint ? SurfaceEventKind::CheckpointCaptured
                            : SurfaceEventKind::ViewCaptured;
    event.displayTicks = DisplayTicks();
    if (checkpoint) {
      event.token = checkpoint->token;
      event.commit = checkpoint->commit;
      event.identity = checkpoint->identity;
      const bool exactCurrent = MatchesExactCheckpointCapture(
          current ? &current->identity : nullptr,
          current ? &current->commit : nullptr, lastGeometry.revision,
          *checkpoint);
      if (!exactCurrent) {
        event.detail = "stale-installed-identity";
        bridge->QueueSupervisor(std::move(event));
        return;
      }
    }
    if (!current || path.rfind("/private/tmp/", 0) != 0) {
      event.detail = "invalid-sdl-capture-request";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    SDL_Surface *surface = SDL_GetWindowSurface(window);
    if (!surface || !SDL_SaveBMP(surface, path.c_str())) {
      event.detail = std::string("SDL surface capture failed: ") +
                     SDL_GetError();
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    event.bitmapWidth = static_cast<uint32_t>(surface->w);
    event.bitmapHeight = static_cast<uint32_t>(surface->h);
    if (!SDL_ReadSurfacePixel(surface, 0, 0, &event.topLeftRgba[0],
                              &event.topLeftRgba[1], &event.topLeftRgba[2],
                              &event.topLeftRgba[3]) ||
        !SDL_ReadSurfacePixel(surface, 0, surface->h - 1,
                              &event.bottomLeftRgba[0],
                              &event.bottomLeftRgba[1],
                              &event.bottomLeftRgba[2],
                              &event.bottomLeftRgba[3])) {
      event.detail = std::string("SDL surface sample failed: ") +
                     SDL_GetError();
    }
    bridge->QueueSupervisor(std::move(event));
  }

  void InjectInputFixture() {
    const SDL_WindowID windowId = SDL_GetWindowID(window);
    const uint64_t started = SDL_GetTicksNS();
    if (heldButtons != 0 || captureConfirmed) {
      QueueFatal("SDL input fixture requires idle pointer state");
      return;
    }
    inputFixtureActive = true;
    fixtureFocusLosses = 0;
    ignoredEmulatedMouseEvents = 0;
    ignoredBackgroundActivations = 0;
    legitimateButtonEvents = 0;
    multiButtonHeld = false;
    firstUpPreservedRemainingButton = false;
    finalUpReachedReleaseBoundary = false;
    fixtureCaptureConfirmed = false;
    fixtureCaptureRefused = false;
    captureHeldPastFirstUp = false;
    fixtureCaptureReleased = false;
    // Establish the background precondition without creating a second
    // protocol focus-loss/resync cycle. The down event and following focus
    // gain still traverse the normal SDL adapter path.
    focused = false;

    std::array<SDL_Event, 16> events{};
    events[0].type = SDL_EVENT_MOUSE_BUTTON_DOWN;
    events[0].button.reserved = kInputFixtureReserved;
    events[0].button.timestamp = started;
    events[0].button.windowID = windowId;
    events[0].button.button = SDL_BUTTON_LEFT;
    events[0].button.down = true;
    events[0].button.clicks = 1;
    events[0].button.x = 20;
    events[0].button.y = 30;

    events[1].type = SDL_EVENT_WINDOW_FOCUS_GAINED;
    events[1].window.reserved = kInputFixtureReserved;
    events[1].window.timestamp = started + 1;
    events[1].window.windowID = windowId;

    events[2] = events[0];
    events[2].button.timestamp = started + 2;
    events[2].button.which = SDL_PEN_MOUSEID;

    events[3].type = SDL_EVENT_MOUSE_WHEEL;
    events[3].wheel.reserved = kInputFixtureReserved;
    events[3].wheel.timestamp = started + 3;
    events[3].wheel.windowID = windowId;
    events[3].wheel.which = SDL_PEN_MOUSEID;
    events[3].wheel.x = 1;
    events[3].wheel.y = -2;
    events[3].wheel.direction = SDL_MOUSEWHEEL_NORMAL;
    events[3].wheel.mouse_x = 20;
    events[3].wheel.mouse_y = 30;

    events[4] = events[2];
    events[4].button.timestamp = started + 4;
    events[4].button.which = SDL_TOUCH_MOUSEID;

    events[5] = events[3];
    events[5].wheel.timestamp = started + 5;
    events[5].wheel.which = SDL_TOUCH_MOUSEID;

    events[6].type = SDL_EVENT_MOUSE_MOTION;
    events[6].motion.reserved = kInputFixtureReserved;
    events[6].motion.timestamp = started + 6;
    events[6].motion.windowID = windowId;
    events[6].motion.x = 20;
    events[6].motion.y = 30;
    events[6].motion.xrel = 4;
    events[6].motion.yrel = 5;

    events[7] = events[0];
    events[7].button.timestamp = started + 7;

    events[8] = events[7];
    events[8].button.timestamp = started + 8;
    events[8].button.button = SDL_BUTTON_RIGHT;

    events[9] = events[7];
    events[9].type = SDL_EVENT_MOUSE_BUTTON_UP;
    events[9].button.timestamp = started + 9;
    events[9].button.down = false;

    events[10] = events[6];
    events[10].motion.timestamp = started + 10;
    events[10].motion.state = SDL_BUTTON_RMASK;
    events[10].motion.x = 24;
    events[10].motion.y = 35;

    events[11] = events[8];
    events[11].type = SDL_EVENT_MOUSE_BUTTON_UP;
    events[11].button.timestamp = started + 11;
    events[11].button.down = false;

    events[12] = events[3];
    events[12].wheel.timestamp = started + 12;
    events[12].wheel.which = 0;

    events[13].type = SDL_EVENT_KEY_DOWN;
    events[13].key.reserved = kInputFixtureReserved;
    events[13].key.timestamp = started + 13;
    events[13].key.windowID = windowId;
    events[13].key.scancode = SDL_SCANCODE_A;
    events[13].key.key = SDLK_Q;
    events[13].key.raw = 0x2a;
    events[13].key.down = true;

    events[14] = events[13];
    events[14].type = SDL_EVENT_KEY_UP;
    events[14].key.timestamp = started + 14;
    events[14].key.down = false;

    events[15].type = SDL_EVENT_WINDOW_FOCUS_LOST;
    events[15].window.reserved = kInputFixtureReserved;
    events[15].window.timestamp = started + 15;
    events[15].window.windowID = windowId;

    std::array<SDL_Event, 2> backgroundEvents{};
    backgroundEvents[0] = events[3];
    backgroundEvents[0].wheel.timestamp = started;
    backgroundEvents[0].wheel.which = 0;
    backgroundEvents[1] = events[13];
    backgroundEvents[1].key.timestamp = started;
    for (SDL_Event &event : backgroundEvents) {
      if (!SDL_PushEvent(&event)) {
        QueueFatal(std::string("SDL synthetic background input enqueue failed: ") +
                   SDL_GetError());
        return;
      }
    }
    for (SDL_Event &event : events) {
      if (!SDL_PushEvent(&event)) {
        QueueFatal(std::string("SDL synthetic input fixture enqueue failed: ") +
                   SDL_GetError());
        return;
      }
    }
  }

  void DrainCommands() {
    MainCommand command;
    for (size_t count = 0; count < 32 && bridge->TakeMain(&command); count++) {
      switch (command.kind) {
      case MainCommandKind::PrepareFrame:
        Prepare(command);
        break;
      case MainCommandKind::InstallPrepared:
        Install(command);
        break;
      case MainCommandKind::DiscardPrepared:
        Discard(command);
        break;
      case MainCommandKind::ResizeWindow:
        if (!std::isfinite(command.width) || !std::isfinite(command.height) ||
            command.width < 1 || command.height < 1 ||
            command.width > std::numeric_limits<int>::max() ||
            command.height > std::numeric_limits<int>::max()) {
          QueueFatal("invalid SDL resize request");
          break;
        }
        BeginResize(static_cast<int>(command.width),
                    static_cast<int>(command.height), command.token);
        break;
      case MainCommandKind::CaptureView:
        Capture(command.path);
        break;
      case MainCommandKind::CaptureCheckpoint:
        Capture(command.path, &command);
        break;
      case MainCommandKind::SetOccluded:
        if (!SDL_HideWindow(window))
          QueueFatal(std::string("SDL hide failed: ") + SDL_GetError());
        break;
      case MainCommandKind::ClearImages:
        ClearImages();
        break;
      }
      command = {};
    }
  }
};

PatternSdlSurface::PatternSdlSurface() = default;
PatternSdlSurface::~PatternSdlSurface() { Teardown(); }

std::unique_ptr<PatternSdlSurface>
PatternSdlSurface::Create(std::shared_ptr<PatternPresentationBridge> bridge,
                          PatternSdlSurfaceOptions options,
                          std::string *error) {
  if (!bridge || !error || !SDL_IsMainThread())
    return nullptr;
  auto surface = std::unique_ptr<PatternSdlSurface>(
      new (std::nothrow) PatternSdlSurface());
  if (!surface) {
    *error = "Could not allocate SDL pattern surface";
    return nullptr;
  }
  try {
    surface->impl_ = std::make_unique<Impl>();
  } catch (const std::bad_alloc &) {
    *error = "Could not allocate SDL pattern surface state";
    return nullptr;
  }
  surface->impl_->bridge = std::move(bridge);
  surface->impl_->options = options;
  if (options.forceLockRequiredCopy &&
      !surface->impl_->VerifyLockRequiredCopy(error))
    return nullptr;
  if (options.initialLogicalWidth <= 0 || options.initialLogicalHeight <= 0) {
    *error = "SDL initial logical dimensions must be positive";
    return nullptr;
  }
  surface->impl_->window = SDL_CreateWindow(
      options.title.c_str(), options.initialLogicalWidth,
      options.initialLogicalHeight,
      SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY);
  if (!surface->impl_->window) {
    *error = std::string("Could not create SDL pattern window: ") +
             SDL_GetError();
    surface->Teardown();
    return nullptr;
  }
  if (!ConfigureSdlCocoaWindowForSemanticHost(surface->impl_->window,
                                               error)) {
    surface->Teardown();
    return nullptr;
  }
  if (!SDL_ShowWindow(surface->impl_->window)) {
    *error = std::string("Could not show SDL pattern window: ") +
             SDL_GetError();
    surface->Teardown();
    return nullptr;
  }
  if (options.desktopCatalogInputFixture) {
    surface->impl_->catalogInputCompletionEvent =
        acceptance::RegisterDesktopCatalogInputCompletionEvent(error);
    if (surface->impl_->catalogInputCompletionEvent == 0) {
      surface->Teardown();
      return nullptr;
    }
  }
  surface->impl_->PublishFocus(
      (SDL_GetWindowFlags(surface->impl_->window) & SDL_WINDOW_INPUT_FOCUS) !=
          0,
      SDL_GetTicksNS());
  surface->impl_->PublishGeometry(false, "initial");
  return surface;
}

void PatternSdlSurface::HandleEvent(const SDL_Event &event) {
  if (!impl_ || impl_->tornDown || !impl_->window)
    return;
  acceptance::CatalogInputStage completedStage;
  if (acceptance::DecodeDesktopCatalogInputCompletion(
          event, impl_->catalogInputCompletionEvent, &completedStage)) {
    const bool finalButtonsReleased = impl_->heldButtons == 0;
    const bool finalCaptureReleased = !impl_->captureConfirmed;
    bool validState = false;
    switch (completedStage) {
    case acceptance::CatalogInputStage::ClickThenFocusLoss:
      validState = impl_->focused && finalButtonsReleased &&
                   finalCaptureReleased;
      break;
    case acceptance::CatalogInputStage::RecoveredClickWheelAndHold:
      validState = impl_->focused &&
                   (impl_->heldButtons & SDL_BUTTON_LMASK) != 0;
      break;
    case acceptance::CatalogInputStage::ReleaseAfterGeometryLoss:
    case acceptance::CatalogInputStage::FreshClickAfterGeometryRecovery:
      validState = impl_->focused && finalButtonsReleased &&
                   finalCaptureReleased;
      break;
    }
    if (!validState) {
      impl_->QueueFatal(
          "SDL catalog input fixture adapter-state invariant failed");
      return;
    }
    SurfaceEvent complete;
    complete.kind = SurfaceEventKind::InputFixtureInjected;
    complete.token = static_cast<uint64_t>(completedStage);
    complete.displayTicks = impl_->DisplayTicks();
    if (completedStage ==
        acceptance::CatalogInputStage::RecoveredClickWheelAndHold) {
      complete.fixtureCaptureConfirmed = impl_->captureConfirmed;
      complete.fixtureCaptureRefused = !impl_->captureConfirmed;
    }
    complete.fixtureFinalButtonsReleased = finalButtonsReleased;
    complete.fixtureFinalCaptureReleased = finalCaptureReleased;
    if (!impl_->bridge->QueueSupervisor(std::move(complete)))
      impl_->QueueFatal("SDL catalog input fixture completion queue overflow");
    return;
  }
  if (event.type == SDL_EVENT_QUIT) {
    impl_->bridge->RequestStop(PresentationStopReason::Quit);
    return;
  }
  if (event.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED &&
      event.window.windowID == SDL_GetWindowID(impl_->window)) {
    impl_->bridge->RequestStop(PresentationStopReason::WindowClose);
    return;
  }
  if ((event.type == SDL_EVENT_WINDOW_FOCUS_GAINED ||
       event.type == SDL_EVENT_WINDOW_FOCUS_LOST) &&
      impl_->OwnWindow(event.window.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.window.reserved == kInputFixtureReserved;
    if (event.type == SDL_EVENT_WINDOW_FOCUS_LOST) {
      if (impl_->captureConfirmed) {
        if ((SDL_GetWindowFlags(impl_->window) & SDL_WINDOW_MOUSE_CAPTURE) != 0)
          SDL_CaptureMouse(false);
        impl_->captureConfirmed = false;
        impl_->PublishCapture(input::CaptureState::Lost,
                              event.window.timestamp);
      }
      impl_->heldButtons = 0;
      impl_->PublishFocus(false, event.window.timestamp);
      if (fixtureEvent && ++impl_->fixtureFocusLosses == 1)
        impl_->CompleteInputFixture();
    } else {
      impl_->PublishFocus(true, event.window.timestamp);
    }
    return;
  }
  if (event.type == SDL_EVENT_WINDOW_MOVED &&
      impl_->OwnWindow(event.window.windowID)) {
    return;
  }
  if (event.type == SDL_EVENT_MOUSE_MOTION &&
      impl_->OwnWindow(event.motion.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.motion.reserved == kInputFixtureReserved;
    if (event.motion.which == SDL_TOUCH_MOUSEID ||
        event.motion.which == SDL_PEN_MOUSEID) {
      if (fixtureEvent)
        impl_->ignoredEmulatedMouseEvents++;
      return;
    }
    if (!impl_->focused)
      return;
    uint32_t buttons = 0;
    uint32_t modifiers = 0;
    if (!input::NormalizeSdlMouseButtons(event.motion.state, &buttons) ||
        !input::NormalizeSdlModifiers(SDL_GetModState(), &modifiers)) {
      impl_->QueueFatal("SDL mouse motion normalization failed");
      return;
    }
    impl_->heldButtons = event.motion.state;
    impl_->lastPointerX = event.motion.x;
    impl_->lastPointerY = event.motion.y;
    impl_->hasPointerPos = true;
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Pointer;
    raw.timestampNanoseconds = event.motion.timestamp;
    raw.pointer.pointerId = input::kSingleMousePointerId;
    raw.pointer.phase = input::PointerPhase::Move;
    raw.pointer.pointerType = input::PointerType::Mouse;
    raw.pointer.button = input::kNoPointerButton;
    raw.pointer.capture = input::CaptureState::Unchanged;
    raw.pointer.buttons = buttons;
    raw.pointer.modifiers = modifiers;
    raw.pointer.x = event.motion.x;
    raw.pointer.y = event.motion.y;
    raw.pointer.deltaX = event.motion.xrel;
    raw.pointer.deltaY = event.motion.yrel;
    raw.pointer.primary = true;
    impl_->QueueInput(std::move(raw));
    if (impl_->captureConfirmed && impl_->heldButtons == 0)
      impl_->ReleaseCapture(event.motion.timestamp,
                            input::CaptureState::Released);
    return;
  }
  if ((event.type == SDL_EVENT_MOUSE_BUTTON_DOWN ||
       event.type == SDL_EVENT_MOUSE_BUTTON_UP) &&
      impl_->OwnWindow(event.button.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.button.reserved == kInputFixtureReserved;
    if (event.button.which == SDL_TOUCH_MOUSEID ||
        event.button.which == SDL_PEN_MOUSEID) {
      if (fixtureEvent)
        impl_->ignoredEmulatedMouseEvents++;
      return;
    }
    uint16_t button = input::kNoPointerButton;
    if (!input::NormalizeSdlMouseButton(event.button.button, &button)) {
      impl_->QueueFatal("SDL mouse button normalization failed");
      return;
    }
    const SDL_MouseButtonFlags mask = SDL_BUTTON_MASK(event.button.button);
    if (!impl_->focused) {
      if (event.type == SDL_EVENT_MOUSE_BUTTON_DOWN) {
        if (fixtureEvent)
          impl_->ignoredBackgroundActivations++;
        return;
      }
      impl_->heldButtons &= ~mask;
      if (impl_->captureConfirmed && impl_->heldButtons == 0)
        impl_->ReleaseCapture(event.button.timestamp,
                              input::CaptureState::Released);
      return;
    }
    uint32_t buttons = 0;
    uint32_t modifiers = 0;
    if (!input::NormalizeSdlModifiers(SDL_GetModState(), &modifiers)) {
      impl_->QueueFatal("SDL mouse modifier normalization failed");
      return;
    }
    if (event.type == SDL_EVENT_MOUSE_BUTTON_DOWN)
      impl_->heldButtons |= mask;
    else
      impl_->heldButtons &= ~mask;
    if (!input::NormalizeSdlMouseButtons(impl_->heldButtons, &buttons)) {
      impl_->QueueFatal("SDL mouse button-state normalization failed");
      return;
    }
    impl_->lastPointerX = event.button.x;
    impl_->lastPointerY = event.button.y;
    impl_->hasPointerPos = true;
    const input::CaptureState capture =
        event.type == SDL_EVENT_MOUSE_BUTTON_DOWN
            ? impl_->AcquireCapture()
            : input::CaptureState::Unchanged;
    if (fixtureEvent) {
      impl_->legitimateButtonEvents++;
      if (capture == input::CaptureState::Confirmed)
        impl_->fixtureCaptureConfirmed = true;
      else if (capture == input::CaptureState::Refused)
        impl_->fixtureCaptureRefused = true;
      if (event.type == SDL_EVENT_MOUSE_BUTTON_DOWN &&
          (impl_->heldButtons & (SDL_BUTTON_LMASK | SDL_BUTTON_RMASK)) ==
              (SDL_BUTTON_LMASK | SDL_BUTTON_RMASK))
        impl_->multiButtonHeld = true;
      if (event.type == SDL_EVENT_MOUSE_BUTTON_UP &&
          event.button.button == SDL_BUTTON_LEFT &&
          (impl_->heldButtons & SDL_BUTTON_RMASK) != 0) {
        impl_->firstUpPreservedRemainingButton = true;
        if (impl_->fixtureCaptureConfirmed)
          impl_->captureHeldPastFirstUp = impl_->captureConfirmed;
      }
      if (event.type == SDL_EVENT_MOUSE_BUTTON_UP &&
          event.button.button == SDL_BUTTON_RIGHT && impl_->heldButtons == 0)
        impl_->finalUpReachedReleaseBoundary = true;
    }
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Pointer;
    raw.timestampNanoseconds = event.button.timestamp;
    raw.pointer.pointerId = input::kSingleMousePointerId;
    raw.pointer.phase = event.type == SDL_EVENT_MOUSE_BUTTON_DOWN
                            ? input::PointerPhase::Down
                            : input::PointerPhase::Up;
    raw.pointer.pointerType = input::PointerType::Mouse;
    raw.pointer.button = button;
    raw.pointer.capture = capture;
    raw.pointer.buttons = buttons;
    raw.pointer.modifiers = modifiers;
    raw.pointer.x = event.button.x;
    raw.pointer.y = event.button.y;
    raw.pointer.primary = true;
    impl_->QueueInput(std::move(raw));
    if (event.type == SDL_EVENT_MOUSE_BUTTON_UP && impl_->heldButtons == 0)
      impl_->ReleaseCapture(event.button.timestamp,
                            input::CaptureState::Released);
    return;
  }
  if (event.type == SDL_EVENT_MOUSE_WHEEL &&
      impl_->OwnWindow(event.wheel.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.wheel.reserved == kInputFixtureReserved;
    if (event.wheel.which == SDL_TOUCH_MOUSEID ||
        event.wheel.which == SDL_PEN_MOUSEID) {
      if (fixtureEvent)
        impl_->ignoredEmulatedMouseEvents++;
      return;
    }
    if (!impl_->focused) {
      if (fixtureEvent)
        impl_->ignoredBackgroundActivations++;
      return;
    }
    uint32_t modifiers = 0;
    double deltaX = 0;
    double deltaY = 0;
    if (!input::NormalizeSdlModifiers(SDL_GetModState(), &modifiers) ||
        !input::NormalizeSdlWheel(event.wheel.direction, event.wheel.x,
                                  event.wheel.y, &deltaX, &deltaY)) {
      impl_->QueueFatal("SDL mouse wheel normalization failed");
      return;
    }
    impl_->lastPointerX = event.wheel.mouse_x;
    impl_->lastPointerY = event.wheel.mouse_y;
    impl_->hasPointerPos = true;
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Wheel;
    raw.timestampNanoseconds = event.wheel.timestamp;
    raw.wheel.x = event.wheel.mouse_x;
    raw.wheel.y = event.wheel.mouse_y;
    raw.wheel.deltaX = deltaX;
    raw.wheel.deltaY = deltaY;
    raw.wheel.unit = input::WheelUnit::Line;
    raw.wheel.modifiers = modifiers;
    impl_->QueueInput(std::move(raw));
    return;
  }
  if ((event.type == SDL_EVENT_PINCH_BEGIN ||
       event.type == SDL_EVENT_PINCH_END) &&
      impl_->OwnWindow(event.pinch.windowID)) {
    return;
  }
  if (event.type == SDL_EVENT_PINCH_UPDATE &&
      impl_->OwnWindow(event.pinch.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.pinch.reserved == kInputFixtureReserved;
    if (!impl_->focused) {
      if (fixtureEvent)
        impl_->ignoredBackgroundActivations++;
      return;
    }
    uint32_t modifiers = 0;
    double deltaY = 0;
    if (!input::NormalizeSdlModifiers(SDL_GetModState(), &modifiers) ||
        !input::NormalizeSdlPinch(event.pinch.scale, &deltaY)) {
      impl_->QueueFatal("SDL pinch normalization failed");
      return;
    }
    double x = impl_->lastPointerX;
    double y = impl_->lastPointerY;
    if (!impl_->hasPointerPos) {
      float mx = 0;
      float my = 0;
      if (SDL_GetMouseFocus() == impl_->window) {
        SDL_GetMouseState(&mx, &my);
        x = mx;
        y = my;
      } else {
        int wx = 0;
        int wy = 0;
        if (SDL_GetWindowPosition(impl_->window, &wx, &wy)) {
          SDL_GetGlobalMouseState(&mx, &my);
          x = mx - wx;
          y = my - wy;
        } else {
          x = 0;
          y = 0;
        }
      }
    }
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Wheel;
    raw.timestampNanoseconds = event.pinch.timestamp;
    raw.wheel.x = x;
    raw.wheel.y = y;
    raw.wheel.deltaX = 0.0;
    raw.wheel.deltaY = deltaY;
    raw.wheel.unit = input::WheelUnit::Pixel;
    raw.wheel.modifiers = modifiers;
    raw.wheel.sampleCount = 1;
    raw.wheel.pinch = true;
    impl_->QueueInput(std::move(raw));
    return;
  }
  if ((event.type == SDL_EVENT_KEY_DOWN || event.type == SDL_EVENT_KEY_UP) &&
      impl_->OwnWindow(event.key.windowID)) {
    const bool fixtureEvent =
        impl_->inputFixtureActive &&
        event.key.reserved == kInputFixtureReserved;
    if (!impl_->focused) {
      if (fixtureEvent && event.type == SDL_EVENT_KEY_DOWN)
        impl_->ignoredBackgroundActivations++;
      return;
    }
    uint32_t modifiers = 0;
    if (!input::NormalizeSdlModifiers(event.key.mod, &modifiers)) {
      impl_->QueueFatal("SDL key modifier normalization failed");
      return;
    }
    input::integration::RawValue raw;
    raw.kind = input::integration::RawKind::Key;
    raw.timestampNanoseconds = event.key.timestamp;
    raw.key.phase = event.type == SDL_EVENT_KEY_DOWN ? input::KeyPhase::Down
                                                     : input::KeyPhase::Up;
    raw.key.location = input::SdlKeyLocation(event.key.scancode);
    raw.key.scancode = static_cast<uint32_t>(event.key.scancode);
    // Physical code and layout-derived key stay as separate finite numbers.
    // No printable text is inferred or committed here.
    raw.key.keycode = static_cast<uint32_t>(event.key.key);
    raw.key.raw = event.key.raw;
    raw.key.modifiers = modifiers;
    raw.key.repeat = event.key.repeat;
    impl_->QueueInput(std::move(raw));
    return;
  }
  if (event.type == SDL_EVENT_WINDOW_RESIZED ||
      event.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED ||
      event.type == SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED) {
    if (!impl_->OwnWindow(event.window.windowID))
      return;
    if (impl_->resizeObservationPending) {
      if (event.type == SDL_EVENT_WINDOW_RESIZED) {
        impl_->lastResizeEventWidth = event.window.data1;
        impl_->lastResizeEventHeight = event.window.data2;
        impl_->resizeEventObserved = true;
      } else if (event.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED) {
        impl_->lastResizePixelWidth = event.window.data1;
        impl_->lastResizePixelHeight = event.window.data2;
        impl_->resizePixelEventObserved =
            event.window.data1 > 0 && event.window.data2 > 0;
      } else {
        impl_->resizeEventObserved = true;
      }
      impl_->PollPendingResize();
      return;
    }
    if (!impl_->RepaintCurrentAfterResize())
      return;
    // SDL may emit several notifications for one backing change. Ordinary
    // events publish only changed values; the explicit stale-frame fixture is
    // the sole source of a same-size newer revision.
    const char *source = event.type == SDL_EVENT_WINDOW_RESIZED
                             ? "window-resized"
                         : event.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED
                             ? "window-pixel-size"
                             : "window-scale";
    impl_->PublishGeometry(false, source);
  }
}

void PatternSdlSurface::Iterate() {
  if (!impl_ || impl_->tornDown)
    return;
  impl_->iterations++;
  uint64_t inputFixtureToken = 0;
  if (impl_->bridge->TakeInputFixtureRequest(&inputFixtureToken)) {
    if (inputFixtureToken == 0) {
      impl_->InjectInputFixture();
    } else if (!impl_->options.desktopCatalogInputFixture ||
               inputFixtureToken > static_cast<uint64_t>(
                                       acceptance::CatalogInputStage::
                                           FreshClickAfterGeometryRecovery)) {
      impl_->QueueFatal("Invalid SDL catalog input fixture request");
    } else {
      std::string error;
      if (!acceptance::InjectDesktopCatalogInputStage(
              impl_->window,
              static_cast<acceptance::CatalogInputStage>(inputFixtureToken),
              impl_->catalogInputCompletionEvent, &error))
        impl_->QueueFatal(error);
    }
  }
  if (impl_->captureConfirmed &&
      (SDL_GetWindowFlags(impl_->window) & SDL_WINDOW_MOUSE_CAPTURE) == 0) {
    impl_->captureConfirmed = false;
    impl_->PublishCapture(input::CaptureState::Lost, SDL_GetTicksNS());
  }
  if (!impl_->stopEventInjected) {
    MainCommandKind kind;
    if (impl_->bridge->PeekMainKind(&kind)) {
      SDL_Event event{};
      if (impl_->options.injectCloseWhilePreparePending &&
          kind == MainCommandKind::PrepareFrame) {
        event.type = SDL_EVENT_WINDOW_CLOSE_REQUESTED;
        event.window.windowID = SDL_GetWindowID(impl_->window);
      } else if (impl_->options.injectQuitWhileInstallPending &&
                 kind == MainCommandKind::InstallPrepared) {
        event.type = SDL_EVENT_QUIT;
      }
      if (event.type != 0) {
        if (!SDL_PushEvent(&event))
          impl_->QueueFatal(std::string("SDL stop-event injection failed: ") +
                            SDL_GetError());
        else
          impl_->stopEventInjected = true;
        return;
      }
    }
  }
  impl_->DrainCommands();
  impl_->PollPendingResize();
}

void PatternSdlSurface::Teardown() {
  if (!impl_ || impl_->tornDown)
    return;
  impl_->tornDown = true;
  impl_->ClearResizeRequest();
  for (auto &[token, frame] : impl_->pending) {
    (void)token;
    impl_->ReleaseFrame(&frame);
  }
  impl_->pending.clear();
  if (impl_->current)
    impl_->ReleaseFrame(&*impl_->current);
  impl_->current.reset();
  if (impl_->window) {
    if (impl_->captureConfirmed)
      SDL_CaptureMouse(false);
    impl_->captureConfirmed = false;
    impl_->heldButtons = 0;
    impl_->hasPointerPos = false;
    SDL_DestroyWindow(impl_->window);
    impl_->window = nullptr;
  }
}

uint64_t PatternSdlSurface::ownedBytes() const {
  return impl_ ? impl_->ownedBytes : 0;
}

uint64_t PatternSdlSurface::peakOwnedBytes() const {
  return impl_ ? impl_->peakOwnedBytes : 0;
}

uint64_t PatternSdlSurface::ownedLimitBytes() const {
  return kMaximumOwnedBytes;
}

uint64_t PatternSdlSurface::geometryConsistencyCorrections() const {
  return impl_ ? impl_->geometryConsistencyCorrections : 0;
}

bool PatternSdlSurface::exercisedLockRequiredCopy() const {
  return impl_ && impl_->lockRequiredCopyExercised;
}

bool PatternSdlSurface::injectedStopEvent() const {
  return impl_ && impl_->stopEventInjected;
}

uint64_t PatternSdlSurface::differingGeometryFixtureChanges() const {
  return impl_ ? impl_->differingGeometryFixtureChanges : 0;
}

} // namespace yore::native::phase2::helper
