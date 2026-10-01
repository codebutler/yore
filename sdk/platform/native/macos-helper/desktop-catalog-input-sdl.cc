#include "desktop-catalog-input-sdl.h"

#include <array>
#include <string>

namespace yore::native::phase2::helper::acceptance {

namespace {

constexpr uint32_t kFixtureReserved = 0x594f5245; // "YORE"

// These logical points belong exclusively to the two-Calculator acceptance
// fixture. The Bun fixture independently measures the labeled controls and
// refuses evidence if these points do not lie inside the current receipts.
constexpr float kFirstSevenX = 50;
constexpr float kFirstSevenY = 151;
constexpr float kSecondEightX = 558;
constexpr float kSecondEightY = 151;
constexpr float kSecondNineX = 620;
constexpr float kSecondNineY = 151;
constexpr float kSecondWheelX = 600;
constexpr float kSecondWheelY = 70;

SDL_Event Button(SDL_WindowID windowId, uint64_t timestamp, bool down,
                 float x, float y) {
  SDL_Event event{};
  event.type = down ? SDL_EVENT_MOUSE_BUTTON_DOWN
                    : SDL_EVENT_MOUSE_BUTTON_UP;
  event.button.reserved = kFixtureReserved;
  event.button.timestamp = timestamp;
  event.button.windowID = windowId;
  event.button.which = 0;
  event.button.button = SDL_BUTTON_LEFT;
  event.button.down = down;
  event.button.clicks = 1;
  event.button.x = x;
  event.button.y = y;
  return event;
}

SDL_Event Focus(SDL_WindowID windowId, uint64_t timestamp, bool focused) {
  SDL_Event event{};
  event.type = focused ? SDL_EVENT_WINDOW_FOCUS_GAINED
                       : SDL_EVENT_WINDOW_FOCUS_LOST;
  event.window.reserved = kFixtureReserved;
  event.window.timestamp = timestamp;
  event.window.windowID = windowId;
  return event;
}

SDL_Event Wheel(SDL_WindowID windowId, uint64_t timestamp) {
  SDL_Event event{};
  event.type = SDL_EVENT_MOUSE_WHEEL;
  event.wheel.reserved = kFixtureReserved;
  event.wheel.timestamp = timestamp;
  event.wheel.windowID = windowId;
  event.wheel.which = 0;
  event.wheel.x = 0;
  event.wheel.y = -1;
  event.wheel.direction = SDL_MOUSEWHEEL_NORMAL;
  event.wheel.mouse_x = kSecondWheelX;
  event.wheel.mouse_y = kSecondWheelY;
  return event;
}

bool Push(SDL_Event *event, std::string *error) {
  if (SDL_PushEvent(event))
    return true;
  if (error)
    *error = std::string("SDL catalog input fixture enqueue failed: ") +
             SDL_GetError();
  return false;
}

template <size_t Size>
bool PushAll(std::array<SDL_Event, Size> *events, std::string *error) {
  for (SDL_Event &event : *events)
    if (!Push(&event, error))
      return false;
  return true;
}

bool ValidStage(uint64_t value) {
  return value >= static_cast<uint64_t>(CatalogInputStage::ClickThenFocusLoss) &&
         value <= static_cast<uint64_t>(
                      CatalogInputStage::FreshClickAfterGeometryRecovery);
}

} // namespace

uint32_t RegisterDesktopCatalogInputCompletionEvent(std::string *error) {
  const uint32_t type = SDL_RegisterEvents(1);
  if (type != 0)
    return type;
  if (error)
    *error = std::string("SDL catalog input completion registration failed: ") +
             SDL_GetError();
  return 0;
}

bool InjectDesktopCatalogInputStage(SDL_Window *window,
                                    CatalogInputStage stage,
                                    uint32_t completionEventType,
                                    std::string *error) {
  if (!window || completionEventType == 0) {
    if (error)
      *error = "SDL catalog input fixture is not initialized";
    return false;
  }
  const SDL_WindowID windowId = SDL_GetWindowID(window);
  if (windowId == 0) {
    if (error)
      *error = std::string("SDL catalog input fixture has no window id: ") +
               SDL_GetError();
    return false;
  }
  const uint64_t started = SDL_GetTicksNS();
  switch (stage) {
  case CatalogInputStage::ClickThenFocusLoss: {
    // The up after focus loss is a physical-state release processed under the
    // host's then-current epoch. It is deliberately not labeled or encoded as
    // stale protocol traffic.
    std::array events{
        Focus(windowId, started, true),
        Button(windowId, started + 1, true, kFirstSevenX, kFirstSevenY),
        Button(windowId, started + 2, false, kFirstSevenX, kFirstSevenY),
        Button(windowId, started + 3, true, kSecondEightX, kSecondEightY),
        Focus(windowId, started + 4, false),
        Button(windowId, started + 5, false, kSecondEightX, kSecondEightY),
        Focus(windowId, started + 6, true),
    };
    if (!PushAll(&events, error))
      return false;
    break;
  }
  case CatalogInputStage::RecoveredClickWheelAndHold: {
    std::array events{
        Button(windowId, started, true, kSecondEightX, kSecondEightY),
        Button(windowId, started + 1, false, kSecondEightX, kSecondEightY),
        Wheel(windowId, started + 2),
        Button(windowId, started + 3, true, kSecondNineX, kSecondNineY),
    };
    if (!PushAll(&events, error))
      return false;
    break;
  }
  case CatalogInputStage::ReleaseAfterGeometryLoss: {
    std::array events{
        Button(windowId, started, false, kSecondNineX, kSecondNineY),
    };
    if (!PushAll(&events, error))
      return false;
    break;
  }
  case CatalogInputStage::FreshClickAfterGeometryRecovery: {
    std::array events{
        Button(windowId, started, true, kSecondNineX, kSecondNineY),
        Button(windowId, started + 1, false, kSecondNineX, kSecondNineY),
    };
    if (!PushAll(&events, error))
      return false;
    break;
  }
  }
  SDL_Event complete{};
  complete.type = completionEventType;
  complete.user.timestamp = started + 16;
  complete.user.windowID = windowId;
  complete.user.code = static_cast<Sint32>(stage);
  return Push(&complete, error);
}

bool DecodeDesktopCatalogInputCompletion(const SDL_Event &event,
                                         uint32_t completionEventType,
                                         CatalogInputStage *stage) {
  if (!stage || completionEventType == 0 || event.type != completionEventType ||
      event.user.code < 0 ||
      !ValidStage(static_cast<uint64_t>(event.user.code)))
    return false;
  *stage = static_cast<CatalogInputStage>(event.user.code);
  return true;
}

} // namespace yore::native::phase2::helper::acceptance
