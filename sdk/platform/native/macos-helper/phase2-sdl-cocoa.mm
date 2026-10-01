#import <AppKit/AppKit.h>

#include "phase2-sdl-cocoa.h"

#include <SDL3/SDL.h>

namespace yore::native::phase2::helper {

namespace {

NSWindow *GetNativeWindow(SDL_Window *window, std::string *error) {
  const SDL_PropertiesID properties = SDL_GetWindowProperties(window);
  if (properties == 0) {
    *error = std::string("SDL window properties unavailable: ") +
             SDL_GetError();
    return nil;
  }
  NSWindow *nativeWindow = (__bridge NSWindow *)SDL_GetPointerProperty(
      properties, SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, nullptr);
  if (!nativeWindow)
    *error = "SDL Cocoa window property is unavailable";
  return nativeWindow;
}

} // namespace

bool ConfigureSdlCocoaWindowForSemanticHost(SDL_Window *window,
                                            std::string *error) {
  if (!window || !error || !SDL_IsMainThread()) {
    if (error)
      *error = "invalid Cocoa window configuration";
    return false;
  }
  @autoreleasepool {
    NSWindow *nativeWindow = GetNativeWindow(window, error);
    if (!nativeWindow)
      return false;
    // Semantic window/session restoration belongs to Bun's desktop policy.
    // AppKit replaying a saved frame would create an independent policy owner.
    nativeWindow.restorable = NO;
    error->clear();
    return true;
  }
}

bool SetSdlCocoaWindowContentSize(SDL_Window *window, int width, int height,
                                 std::string *error) {
  if (!window || width < 1 || height < 1 || !error ||
      !SDL_IsMainThread()) {
    if (error)
      *error = "invalid Cocoa window resize";
    return false;
  }
  @autoreleasepool {
    NSWindow *nativeWindow = GetNativeWindow(window, error);
    if (!nativeWindow)
      return false;
    if (nativeWindow.isZoomed) {
      *error = "Cocoa content resize requires an explicit unzoom command";
      return false;
    }
    // SDL's Cocoa backend combines size and origin into one setFrame call.
    // WindowServer can then deliver a delayed move event carrying the old size
    // and undo the resize. This phase's closed geometry contract owns size and
    // scale only, so do not invent an origin policy here; a later semantic
    // window-position command can sequence movement after size publication.
    [nativeWindow setContentSize:NSMakeSize(width, height)];
    error->clear();
    return true;
  }
}

bool QuerySdlCocoaWindowState(SDL_Window *window,
                             SdlCocoaWindowState *state,
                             std::string *error) {
  if (!window || !state || !error || !SDL_IsMainThread()) {
    if (error)
      *error = "invalid Cocoa window-state query";
    return false;
  }
  @autoreleasepool {
    NSWindow *nativeWindow = GetNativeWindow(window, error);
    if (!nativeWindow)
      return false;
    state->zoomed = nativeWindow.isZoomed;
    state->miniaturized = nativeWindow.isMiniaturized;
    state->fullscreen =
        (nativeWindow.styleMask & NSWindowStyleMaskFullScreen) != 0;
    const NSRect content =
        [nativeWindow contentRectForFrameRect:nativeWindow.frame];
    const NSRect backing = [nativeWindow.contentView
        convertRectToBacking:nativeWindow.contentView.bounds];
    state->logicalWidth = content.size.width;
    state->logicalHeight = content.size.height;
    state->backingWidth = backing.size.width;
    state->backingHeight = backing.size.height;
    error->clear();
    return true;
  }
}

} // namespace yore::native::phase2::helper
