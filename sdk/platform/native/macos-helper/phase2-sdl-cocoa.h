#pragma once

#include <string>

struct SDL_Window;

namespace yore::native::phase2::helper {

struct SdlCocoaWindowState {
  bool zoomed = false;
  bool miniaturized = false;
  bool fullscreen = false;
  double logicalWidth = 0;
  double logicalHeight = 0;
  double backingWidth = 0;
  double backingHeight = 0;
};

// Private macOS mechanics for authoritative backing queries and content-size
// ordering. The NSWindow pointer never leaves this translation unit boundary.
bool ConfigureSdlCocoaWindowForSemanticHost(SDL_Window *window,
                                            std::string *error);
bool SetSdlCocoaWindowContentSize(SDL_Window *window, int width, int height,
                                 std::string *error);
bool QuerySdlCocoaWindowState(SDL_Window *window,
                             SdlCocoaWindowState *state,
                             std::string *error);

} // namespace yore::native::phase2::helper
