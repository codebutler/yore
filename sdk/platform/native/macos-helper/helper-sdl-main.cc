#define SDL_MAIN_USE_CALLBACKS 1
#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>

#include "phase2-pattern-helper.h"
#include "phase2-presentation.h"
#include "phase2-sdl-surface.h"

#include <atomic>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string>
#include <thread>

namespace {

constexpr const char *kKeycodeOptionsPolicy = "none";

bool RequireKeycodeOptionsPolicy(const char *stage) {
  const char *configured = SDL_GetHint(SDL_HINT_KEYCODE_OPTIONS);
  if (configured && std::strcmp(configured, kKeycodeOptionsPolicy) == 0)
    return true;
  std::fprintf(stderr,
               "SDL keycode options mismatch %s: expected none, observed %s\n",
               stage, configured ? configured : "<unset>");
  return false;
}

struct Options {
  std::string childEvidence;
  std::string developmentRoot;
  std::string developmentBun;
  std::string developmentAddon;
  std::string capturePath;
  uint64_t deadlineMilliseconds = 8000;
  uint64_t childTerminalHoldMilliseconds = 0;
  bool phase2Pattern = false;
  bool phase2Calc = false;
  bool phase2Desktop = false;
  bool interactiveDesktop = false;
  bool injectResizePreparationFailure = false;
  bool injectUpdateFailure = false;
  bool injectCloseWhilePreparePending = false;
  bool injectQuitWhileInstallPending = false;
  bool occludedNoDraw = false;
  bool nativeInputFixture = false;
  bool desktopCatalogInputFixture = false;
  bool injectSurfaceQueryFailure = false;
  bool injectDifferingResizeSupersession = false;
  bool supersedeFirstResizeRequest = false;
  yore::native::phase2::helper::StaleFrameFixturePhase staleFrameFixture =
      yore::native::phase2::helper::StaleFrameFixturePhase::None;
};

bool ParseUnsigned(const char *text, uint64_t *value) {
  if (!text || !value)
    return false;
  const char *end = text + std::char_traits<char>::length(text);
  auto parsed = std::from_chars(text, end, *value);
  return parsed.ec == std::errc{} && parsed.ptr == end;
}

bool ParseOptions(int argc, char **argv, Options *options, std::string *error) {
  for (int index = 1; index < argc; index++) {
    std::string argument = argv[index];
    if (argument == "--development-root" && index + 1 < argc) {
      options->developmentRoot = argv[++index];
    } else if (argument == "--development-bun" && index + 1 < argc) {
      options->developmentBun = argv[++index];
    } else if (argument == "--development-addon" && index + 1 < argc) {
      options->developmentAddon = argv[++index];
    } else if (argument == "--child-evidence" && index + 1 < argc) {
      options->childEvidence = argv[++index];
    } else if (argument == "--deadline-ms" && index + 1 < argc) {
      if (!ParseUnsigned(argv[++index], &options->deadlineMilliseconds) ||
          options->deadlineMilliseconds < 500 ||
          options->deadlineMilliseconds > 30000) {
        *error = "--deadline-ms must be an integer from 500 through 30000";
        return false;
      }
    } else if (argument == "--child-terminal-hold-ms" && index + 1 < argc) {
      if (!ParseUnsigned(argv[++index],
                         &options->childTerminalHoldMilliseconds) ||
          options->childTerminalHoldMilliseconds > 2000) {
        *error =
            "--child-terminal-hold-ms must be an integer from 0 through 2000";
        return false;
      }
    } else if (argument == "--phase2-pattern") {
      options->phase2Pattern = true;
    } else if (argument == "--phase2-calc") {
      options->phase2Calc = true;
    } else if (argument == "--phase2-desktop") {
      options->phase2Desktop = true;
    } else if (argument == "--phase2-desktop-interactive") {
      options->interactiveDesktop = true;
    } else if (argument == "--phase2-view-png" && index + 1 < argc) {
      options->capturePath = argv[++index];
    } else if (argument ==
               "--phase2-inject-resize-preparation-failure") {
      options->injectResizePreparationFailure = true;
    } else if (argument == "--phase2-inject-update-failure") {
      options->injectUpdateFailure = true;
    } else if (argument == "--phase2-inject-close-while-prepare-pending") {
      options->injectCloseWhilePreparePending = true;
    } else if (argument == "--phase2-inject-quit-while-install-pending") {
      options->injectQuitWhileInstallPending = true;
    } else if (argument == "--phase2-occluded-no-draw") {
      options->occludedNoDraw = true;
    } else if (argument == "--phase2-native-input-fixture") {
      options->nativeInputFixture = true;
    } else if (argument == "--phase2-desktop-input-fixture") {
      options->desktopCatalogInputFixture = true;
    } else if (argument == "--phase2-inject-surface-query-failure") {
      options->injectSurfaceQueryFailure = true;
    } else if (argument ==
               "--phase2-inject-differing-resize-supersession") {
      options->injectDifferingResizeSupersession = true;
    } else if (argument == "--phase2-supersede-first-resize-request") {
      options->supersedeFirstResizeRequest = true;
    } else if (argument == "--phase2-inject-stale-before-copy") {
      if (options->staleFrameFixture != yore::native::phase2::helper::
                                             StaleFrameFixturePhase::None) {
        *error = "Only one stale-frame fixture phase may be selected";
        return false;
      }
      options->staleFrameFixture =
          yore::native::phase2::helper::StaleFrameFixturePhase::BeforeCopy;
    } else if (argument == "--phase2-inject-stale-after-copy") {
      if (options->staleFrameFixture != yore::native::phase2::helper::
                                             StaleFrameFixturePhase::None) {
        *error = "Only one stale-frame fixture phase may be selected";
        return false;
      }
      options->staleFrameFixture =
          yore::native::phase2::helper::StaleFrameFixturePhase::AfterCopy;
    } else if (argument == "--phase2-inject-stale-before-install") {
      if (options->staleFrameFixture != yore::native::phase2::helper::
                                             StaleFrameFixturePhase::None) {
        *error = "Only one stale-frame fixture phase may be selected";
        return false;
      }
      options->staleFrameFixture =
          yore::native::phase2::helper::StaleFrameFixturePhase::BeforeInstall;
    } else {
      *error = "unknown or incomplete option: " + argument;
      return false;
    }
  }
  const unsigned selectedModes = static_cast<unsigned>(options->phase2Pattern) +
                                 static_cast<unsigned>(options->phase2Calc) +
                                 static_cast<unsigned>(options->phase2Desktop);
  if (selectedModes != 1) {
    *error = "Exactly one of --phase2-pattern, --phase2-calc, or "
             "--phase2-desktop is required";
    return false;
  }
  if (options->childEvidence.empty()) {
    *error = "--child-evidence is required";
    return false;
  }
  if (!options->developmentRoot.empty() || !options->developmentBun.empty() ||
      !options->developmentAddon.empty()) {
    if (!options->phase2Desktop ||
        !std::filesystem::path(options->developmentRoot).is_absolute() ||
        !std::filesystem::path(options->developmentBun).is_absolute() ||
        !std::filesystem::path(options->developmentAddon).is_absolute()) {
      *error = "Development launch requires desktop mode and absolute root, Bun, and addon paths";
      return false;
    }
  }
  if (options->desktopCatalogInputFixture && !options->phase2Desktop) {
    *error = "--phase2-desktop-input-fixture requires --phase2-desktop";
    return false;
  }
  if (options->desktopCatalogInputFixture && options->nativeInputFixture) {
    *error = "Only one native input fixture may be selected";
    return false;
  }
  if (options->interactiveDesktop && !options->phase2Desktop) {
    *error = "--phase2-desktop-interactive requires --phase2-desktop";
    return false;
  }
  if (options->interactiveDesktop &&
      (options->desktopCatalogInputFixture || options->nativeInputFixture ||
       !options->capturePath.empty())) {
    *error = "Interactive desktop mode does not accept fixture input or capture options";
    return false;
  }
  return true;
}

struct AppState {
  Options options;
  std::shared_ptr<yore::native::phase2::helper::PatternPresentationBridge>
      presentation;
  std::unique_ptr<yore::native::phase2::helper::PatternSdlSurface> surface;
  std::thread supervisor;
  std::atomic<bool> complete{false};
  yore::native::phase2::helper::PatternResult result;
  bool emitted = false;
};

void Finish(AppState *state) {
  if (!state || state->emitted)
    return;
  if (!state->complete.load(std::memory_order_acquire)) {
    state->presentation->RequestStop(
        yore::native::phase2::helper::PresentationStopReason::AppQuit);
    const auto deadline =
        std::chrono::steady_clock::now() +
        std::chrono::milliseconds(state->options.interactiveDesktop ? 6000
                                                                    : 3500);
    while (!state->complete.load(std::memory_order_acquire) &&
           std::chrono::steady_clock::now() < deadline) {
      if (state->surface)
        state->surface->Iterate();
      SDL_Delay(1);
    }
    if (!state->complete.load(std::memory_order_acquire)) {
      std::fprintf(stderr,
                   "SDL supervisor did not stop within the bounded quit drain\n");
      std::_Exit(70);
    }
  }
  if (state->supervisor.joinable())
    state->supervisor.join();
  if (state->surface) {
    state->surface->Iterate();
    state->result.adapterOwnedBytes = state->surface->ownedBytes();
    state->result.peakAdapterOwnedBytes = state->surface->peakOwnedBytes();
    state->result.adapterOwnedLimitBytes = state->surface->ownedLimitBytes();
    state->result.geometryConsistencyCorrections =
        state->surface->geometryConsistencyCorrections();
    state->result.differingGeometryFixtureChanges =
        state->surface->differingGeometryFixtureChanges();
    state->result.lockRequiredCopyExercised =
        state->surface->exercisedLockRequiredCopy();
    state->result.stopEventInjected = state->surface->injectedStopEvent();
    state->surface->Teardown();
  }
  if (state->presentation)
    state->presentation->MarkStopping();
  yore::native::phase2::helper::PrintPatternResult(state->result);
  state->emitted = true;
}

} // namespace

SDL_AppResult SDL_AppInit(void **appstate, int argc, char **argv) {
  auto state = std::make_unique<AppState>();
  std::string error;
  if (!ParseOptions(argc, argv, &state->options, &error)) {
    std::fprintf(stderr, "%s\n", error.c_str());
    return SDL_APP_FAILURE;
  }
  if (!SDL_IsMainThread()) {
    std::fprintf(stderr, "SDL helper did not start on the process main thread\n");
    return SDL_APP_FAILURE;
  }
  // The private wire transports SDL's reported key separately from its
  // physical scancode. Own the event-key policy explicitly so an inherited
  // SDL_KEYCODE_OPTIONS value cannot silently rewrite that contract. This is
  // still not a claim that an SDL key event is committed text or IME input.
  if (!SDL_SetHintWithPriority(SDL_HINT_KEYCODE_OPTIONS,
                               kKeycodeOptionsPolicy, SDL_HINT_OVERRIDE)) {
    std::fprintf(stderr, "SDL keycode options configuration failed: %s\n",
                 SDL_GetError());
    return SDL_APP_FAILURE;
  }
  if (!RequireKeycodeOptionsPolicy("before SDL_Init"))
    return SDL_APP_FAILURE;
  SDL_SetAppMetadata("Yore SDL Host Gate", "1", "org.yore.sdl-host-gate");
  SDL_SetHint(SDL_HINT_MAIN_CALLBACK_RATE, "120");
  if (!SDL_Init(SDL_INIT_VIDEO)) {
    std::fprintf(stderr, "SDL video initialization failed: %s\n",
                 SDL_GetError());
    return SDL_APP_FAILURE;
  }
  if (!RequireKeycodeOptionsPolicy("after SDL_Init"))
    return SDL_APP_FAILURE;
  std::fputs("YORE_NATIVE_KEYCODE_OPTIONS=none\n", stderr);
  const char *base = SDL_GetBasePath();
  if (!base) {
    std::fprintf(stderr, "SDL application base path is unavailable: %s\n",
                 SDL_GetError());
    return SDL_APP_FAILURE;
  }
  std::filesystem::path resources;
  try {
    resources = (std::filesystem::path(base) / ".." / "Resources")
                    .lexically_normal();
  } catch (const std::exception &exception) {
    std::fprintf(stderr, "SDL resource path failed: %s\n", exception.what());
    return SDL_APP_FAILURE;
  }
  std::string bunPath = (resources / "runtime" / "bun").string();
  std::string scriptPath =
      (resources / "runtime" /
       (state->options.phase2Desktop
            ? "helper-phase2-desktop-child.mjs"
            : (state->options.phase2Calc ? "helper-phase2-calc-child.mjs"
                                         : "helper-phase2-pattern-child.mjs")))
          .string();
  std::string addonPath =
      (resources / "native" / "macos-helper-transport.node").string();
  if (!state->options.developmentRoot.empty()) {
    bunPath = state->options.developmentBun;
    addonPath = state->options.developmentAddon;
    scriptPath = (std::filesystem::path(state->options.developmentRoot) /
                  "scripts/native/helper-phase2-desktop-child.ts").string();
    if (setenv("YORE_NATIVE_DEVELOPMENT_ROOT",
               state->options.developmentRoot.c_str(), 1) != 0) {
      std::fputs("Could not configure development source root\n", stderr);
      return SDL_APP_FAILURE;
    }
  } else {
    unsetenv("YORE_NATIVE_DEVELOPMENT_ROOT");
  }
  if (state->options.capturePath.empty())
    state->options.capturePath =
        state->options.childEvidence + ".sdl-window-surface.bmp";

  try {
    state->presentation = std::make_shared<
        yore::native::phase2::helper::PatternPresentationBridge>();
  } catch (const std::bad_alloc &) {
    std::fprintf(stderr, "Could not allocate SDL presentation bridge\n");
    return SDL_APP_FAILURE;
  }
  yore::native::phase2::helper::PatternSdlSurfaceOptions surfaceOptions;
  if (state->options.phase2Calc)
    surfaceOptions.title = "Yore Calculator — Native SDL Gate";
  else if (state->options.phase2Desktop)
    surfaceOptions.title = state->options.interactiveDesktop
                               ? "Yore Desktop"
                               : "Yore Desktop — Native SDL Gate";
  if (state->options.phase2Desktop) {
    surfaceOptions.initialLogicalWidth = 960;
    surfaceOptions.initialLogicalHeight = 640;
  }
  surfaceOptions.desktopCatalogInputFixture =
      state->options.desktopCatalogInputFixture;
  surfaceOptions.forceLockRequiredCopy = true;
  surfaceOptions.injectCloseWhilePreparePending =
      state->options.injectCloseWhilePreparePending;
  surfaceOptions.injectQuitWhileInstallPending =
      state->options.injectQuitWhileInstallPending;
  surfaceOptions.injectSurfaceQueryFailure =
      state->options.injectSurfaceQueryFailure;
  surfaceOptions.supersedeFirstResizeRequest =
      state->options.supersedeFirstResizeRequest;
  surfaceOptions.staleFrameFixture = state->options.staleFrameFixture;
  if (state->options.injectDifferingResizeSupersession)
    surfaceOptions.differingGeometryFixture = yore::native::phase2::helper::
        DifferingGeometryFixture::BeforeInstallThenBeforeCopy;
  state->surface = yore::native::phase2::helper::PatternSdlSurface::Create(
      state->presentation, surfaceOptions, &error);
  if (!state->surface) {
    std::fprintf(stderr, "%s\n", error.c_str());
    return SDL_APP_FAILURE;
  }
  AppState *raw = state.get();
  try {
    state->supervisor = std::thread([raw, bunPath, scriptPath, addonPath]() {
      yore::native::phase2::helper::BgraSurfaceSessionOptions options;
      options.childEvidence = raw->options.childEvidence;
      options.deadlineMilliseconds = raw->options.deadlineMilliseconds;
      options.interactiveUntilStop = raw->options.interactiveDesktop;
      options.childTerminalHoldMilliseconds =
          raw->options.childTerminalHoldMilliseconds;
      options.presentation = raw->presentation;
      options.presentationOwnership = yore::native::phase2::helper::
          PresentationOwnership::CopiedBeforePrepared;
      options.viewPngPath = raw->options.capturePath;
      options.injectResizePreparationFailure =
          raw->options.injectResizePreparationFailure;
      options.injectInstallationFailure = raw->options.injectUpdateFailure;
      options.occludedNoDraw = raw->options.occludedNoDraw;
      options.nativeInputFixture = raw->options.nativeInputFixture;
      options.desktopCatalogInputFixture =
          raw->options.desktopCatalogInputFixture;
      if (raw->options.phase2Pattern) {
        yore::native::phase2::helper::PatternOptions pattern;
        static_cast<yore::native::phase2::helper::BgraSurfaceSessionOptions &>(
            pattern) = options;
        pattern.disableResizeTargetRetry =
            raw->options.injectDifferingResizeSupersession;
        pattern.fixture.captureLatestReplacementGeometry =
            raw->options.injectDifferingResizeSupersession;
        raw->result = yore::native::phase2::helper::RunPatternSupervisor(
            pattern, bunPath, scriptPath, addonPath);
      } else {
        if (!raw->options.interactiveDesktop) {
          options.fixture.verifyDeterministicPattern = false;
          options.fixture.framesPerGeneration = 1;
          options.fixture.resizeAfterFirstGeneration = true;
          options.fixture.resizedLogicalWidth =
              raw->options.phase2Desktop ? 1024 : 384;
          options.fixture.resizedLogicalHeight =
              raw->options.phase2Desktop ? 720 : 544;
          options.fixture.resizeTargetRetryLimit = 2;
          options.fixture.captureAfterSecondGeneration = true;
          options.fixture.shutdownAfterCapture = true;
          if (raw->options.phase2Calc) {
            options.fixture.liveIdleObservationMilliseconds = 250;
            options.fixture.invalidateAfterLiveIdle = true;
          }
        }
        raw->result = yore::native::phase2::helper::RunBgraSurfaceSession(
            options, bunPath, scriptPath, addonPath);
      }
      raw->complete.store(true, std::memory_order_release);
    });
  } catch (const std::exception &exception) {
    std::fprintf(stderr, "Could not start SDL supervisor: %s\n",
                 exception.what());
    state->surface->Teardown();
    return SDL_APP_FAILURE;
  }
  *appstate = state.release();
  return SDL_APP_CONTINUE;
}

SDL_AppResult SDL_AppEvent(void *appstate, SDL_Event *event) {
  auto *state = static_cast<AppState *>(appstate);
  if (state && state->surface && event)
    state->surface->HandleEvent(*event);
  return SDL_APP_CONTINUE;
}

SDL_AppResult SDL_AppIterate(void *appstate) {
  auto *state = static_cast<AppState *>(appstate);
  if (!state)
    return SDL_APP_FAILURE;
  if (state->surface)
    state->surface->Iterate();
  if (!state->complete.load(std::memory_order_acquire))
    return SDL_APP_CONTINUE;
  Finish(state);
  return (state->result.classification == "graceful-pattern-shutdown" ||
          state->result.classification ==
              "graceful-bgra-session-shutdown" ||
          state->result.classification ==
              "graceful-bgra-resize-rejected-shutdown" ||
          state->result.classification ==
              "graceful-interactive-desktop-shutdown")
             ? SDL_APP_SUCCESS
             : SDL_APP_FAILURE;
}

void SDL_AppQuit(void *appstate, SDL_AppResult) {
  std::unique_ptr<AppState> state(static_cast<AppState *>(appstate));
  Finish(state.get());
}
