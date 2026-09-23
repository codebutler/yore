#include "phase2-sdl-surface.h"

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

constexpr uint64_t kMaximumOwnedBytes = 128ULL * 1024 * 1024;
constexpr uint64_t kSurfaceMetadataReserve = 64ULL * 1024;
constexpr uint64_t kLockPathProbeReserve = 1ULL * 1024 * 1024;
constexpr uint64_t kOwnedPitchAlignment = 64;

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
  bool tornDown = false;
  bool lockRequiredCopyExercised = false;
  bool stopEventInjected = false;

  uint64_t DisplayTicks() const { return iterations; }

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

  bool ReadGeometry(SurfaceGeometry *geometry) {
    int logicalWidth = 0;
    int logicalHeight = 0;
    int pixelWidth = 0;
    int pixelHeight = 0;
    float scale = SDL_GetWindowDisplayScale(window);
    if (!SDL_GetWindowSize(window, &logicalWidth, &logicalHeight) ||
        !SDL_GetWindowSizeInPixels(window, &pixelWidth, &pixelHeight) ||
        logicalWidth <= 0 || logicalHeight <= 0 || pixelWidth <= 0 ||
        pixelHeight <= 0 || !std::isfinite(scale) || scale <= 0) {
      return false;
    }
    geometry->revision = nextGeometryRevision++;
    geometry->logicalWidth = logicalWidth;
    geometry->logicalHeight = logicalHeight;
    geometry->scale = scale;
    geometry->pixelWidth = static_cast<uint32_t>(pixelWidth);
    geometry->pixelHeight = static_cast<uint32_t>(pixelHeight);
    return true;
  }

  void PublishGeometry() {
    if (tornDown || !window || !OnMainThread("geometry"))
      return;
    SurfaceGeometry geometry;
    if (!ReadGeometry(&geometry)) {
      QueueFatal(std::string("SDL geometry query failed: ") + SDL_GetError());
      return;
    }
    if (lastGeometry.revision != 0 &&
        geometry.logicalWidth == lastGeometry.logicalWidth &&
        geometry.logicalHeight == lastGeometry.logicalHeight &&
        geometry.pixelWidth == lastGeometry.pixelWidth &&
        geometry.pixelHeight == lastGeometry.pixelHeight &&
        geometry.scale == lastGeometry.scale)
      return;
    lastGeometry = geometry;
    SurfaceEvent event;
    event.kind = SurfaceEventKind::Geometry;
    event.geometry = geometry;
    event.displayTicks = DisplayTicks();
    if (!bridge->QueueSupervisor(std::move(event)))
      QueueFatal("SDL geometry event queue overflow");
  }

  void Prepare(const MainCommand &command) {
    SurfaceEvent event;
    event.token = command.token;
    event.commit = command.commit;
    event.displayTicks = DisplayTicks();
    event.previousImageRetained = current.has_value();
    if (command.injectPreparationFailure) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "injected-resize-sdl-copy-preparation-failure";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    if (!OnMainThread("prepare") || !command.pool ||
        command.commit.slot >= kSlotCount || pending.contains(command.token) ||
        pending.size() >= 2) {
      event.kind = SurfaceEventKind::FramePreparationFailed;
      event.detail = "invalid-sdl-frame-preparation-request";
      bridge->QueueSupervisor(std::move(event));
      return;
    }
    const SurfaceOffer &offer = command.pool->offer();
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

    ReleaseOwned(kSurfaceMetadataReserve);
    reservation.amount -= kSurfaceMetadataReserve;
    try {
      pending.emplace(command.token,
                      PreparedFrame{std::move(ownedPixels), std::move(owned),
                                    command.commit, persistentCharge});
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
      Discard(command.token);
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
    event.displayTicks = DisplayTicks();
    SDL_Surface *destination = SDL_GetWindowSurface(window);
    if (!destination || destination->w != prepared.surface.value->w ||
        destination->h != prepared.surface.value->h ||
        destination->pitch <= 0) {
      event.kind = SurfaceEventKind::FrameInstallationFailed;
      event.detail = std::string("SDL window surface mismatch: ") +
                     SDL_GetError();
      bridge->QueueSupervisor(std::move(event));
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

  void Discard(uint64_t token) {
    auto found = pending.find(token);
    if (found == pending.end())
      return;
    ReleaseFrame(&found->second);
    pending.erase(found);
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

  void Capture(const std::string &path) {
    SurfaceEvent event;
    event.kind = SurfaceEventKind::ViewCaptured;
    event.displayTicks = DisplayTicks();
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
        Discard(command.token);
        break;
      case MainCommandKind::ResizeWindow:
        if (!std::isfinite(command.width) || !std::isfinite(command.height) ||
            command.width < 1 || command.height < 1 ||
            command.width > std::numeric_limits<int>::max() ||
            command.height > std::numeric_limits<int>::max() ||
            !SDL_SetWindowSize(window, static_cast<int>(command.width),
                               static_cast<int>(command.height))) {
          QueueFatal(std::string("SDL resize failed: ") + SDL_GetError());
        }
        break;
      case MainCommandKind::CaptureView:
        Capture(command.path);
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
  surface->impl_->window = SDL_CreateWindow(
      options.title.c_str(), 320, 200,
      SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY);
  if (!surface->impl_->window) {
    *error = std::string("Could not create SDL pattern window: ") +
             SDL_GetError();
    surface->Teardown();
    return nullptr;
  }
  if (!SDL_ShowWindow(surface->impl_->window)) {
    *error = std::string("Could not show SDL pattern window: ") +
             SDL_GetError();
    surface->Teardown();
    return nullptr;
  }
  surface->impl_->PublishGeometry();
  return surface;
}

void PatternSdlSurface::HandleEvent(const SDL_Event &event) {
  if (!impl_ || impl_->tornDown || !impl_->window)
    return;
  if (event.type == SDL_EVENT_QUIT) {
    impl_->bridge->RequestStop(PresentationStopReason::Quit);
    return;
  }
  if (event.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED &&
      event.window.windowID == SDL_GetWindowID(impl_->window)) {
    impl_->bridge->RequestStop(PresentationStopReason::WindowClose);
    return;
  }
  if (event.type == SDL_EVENT_WINDOW_RESIZED ||
      event.type == SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED ||
      event.type == SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED) {
    if (!impl_->RepaintCurrentAfterResize())
      return;
    impl_->PublishGeometry();
  }
}

void PatternSdlSurface::Iterate() {
  if (!impl_ || impl_->tornDown)
    return;
  impl_->iterations++;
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
}

void PatternSdlSurface::Teardown() {
  if (!impl_ || impl_->tornDown)
    return;
  impl_->tornDown = true;
  for (auto &[token, frame] : impl_->pending) {
    (void)token;
    impl_->ReleaseFrame(&frame);
  }
  impl_->pending.clear();
  if (impl_->current)
    impl_->ReleaseFrame(&*impl_->current);
  impl_->current.reset();
  if (impl_->window) {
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

bool PatternSdlSurface::exercisedLockRequiredCopy() const {
  return impl_ && impl_->lockRequiredCopyExercised;
}

bool PatternSdlSurface::injectedStopEvent() const {
  return impl_ && impl_->stopEventInjected;
}

} // namespace yore::native::phase2::helper
