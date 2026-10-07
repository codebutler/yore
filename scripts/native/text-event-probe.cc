// Test-only SDL-queued input, not physical HID or an operating-system IME.
// Deliberately separate from the production native host ABI.
#include <SDL3/SDL.h>
#include <deque>
#include <string>

namespace {
std::deque<std::string> retained;
SDL_WindowID window_id() {
  auto* window = SDL_GetKeyboardFocus();
  return window ? SDL_GetWindowID(window) : 0;
}
}

extern "C" bool yore_test_text(bool composing, const char* text, int start, int length) {
  retained.emplace_back(text);
  SDL_Event event{};
  event.type = composing ? SDL_EVENT_TEXT_EDITING : SDL_EVENT_TEXT_INPUT;
  if (composing) {
    event.edit.windowID = window_id();
    event.edit.text = retained.back().c_str();
    event.edit.start = start;
    event.edit.length = length;
  } else {
    event.text.windowID = window_id();
    event.text.text = retained.back().c_str();
  }
  return SDL_PushEvent(&event);
}

extern "C" bool yore_test_shortcut(int key, bool shift) {
  SDL_Event event{};
  event.type = SDL_EVENT_KEY_DOWN;
  event.key.windowID = window_id();
  event.key.key = SDL_Keycode(key);
  event.key.scancode = SDL_GetScancodeFromKey(event.key.key, nullptr);
  event.key.mod = SDL_KMOD_GUI | (shift ? SDL_KMOD_SHIFT : 0);
  event.key.down = true;
  if (!SDL_PushEvent(&event)) return false;
  event.type = SDL_EVENT_KEY_UP;
  event.key.down = false;
  return SDL_PushEvent(&event);
}

extern "C" void yore_test_release_text() { retained.clear(); }

extern "C" bool yore_test_focus(bool focused) {
  SDL_Event event{};
  event.type = focused ? SDL_EVENT_WINDOW_FOCUS_GAINED : SDL_EVENT_WINDOW_FOCUS_LOST;
  event.window.windowID = window_id();
  return SDL_PushEvent(&event);
}
