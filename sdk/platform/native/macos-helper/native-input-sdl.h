#pragma once

#include "native-input-codec.h"

#include <SDL3/SDL_events.h>
#include <SDL3/SDL_keyboard.h>
#include <SDL3/SDL_mouse.h>

namespace yore::native::input {

/** Pure value normalization against the pinned SDL headers. This header does
 * not pump events, retain an SDL object, or link the SDL runtime. */
bool NormalizeSdlMouseButton(Uint8 button, uint16_t *semanticButton);
bool NormalizeSdlMouseButtons(SDL_MouseButtonFlags buttons,
                              uint32_t *semanticButtons);
bool NormalizeSdlModifiers(SDL_Keymod modifiers, uint32_t *semanticModifiers);
KeyLocation SdlKeyLocation(SDL_Scancode scancode);
bool NormalizeSdlWheel(SDL_MouseWheelDirection direction, double x, double y,
                       double *normalizedX, double *normalizedY);
bool NormalizeSdlPinch(double scale, double *normalizedDeltaY);

} // namespace yore::native::input
