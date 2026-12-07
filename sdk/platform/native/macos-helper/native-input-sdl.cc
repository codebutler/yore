#include "native-input-sdl.h"

#include <cmath>

namespace yore::native::input {

bool NormalizeSdlMouseButton(Uint8 button, uint16_t *semanticButton) {
  if (!semanticButton || button < SDL_BUTTON_LEFT || button > 32)
    return false;
  if (button == SDL_BUTTON_LEFT)
    *semanticButton = 0;
  else if (button == SDL_BUTTON_MIDDLE)
    *semanticButton = 1;
  else if (button == SDL_BUTTON_RIGHT)
    *semanticButton = 2;
  else
    *semanticButton = static_cast<uint16_t>(button - 1);
  return true;
}

bool NormalizeSdlMouseButtons(SDL_MouseButtonFlags buttons,
                              uint32_t *semanticButtons) {
  if (!semanticButtons)
    return false;
  uint32_t normalized = 0;
  for (Uint8 button = SDL_BUTTON_LEFT; button <= 32; button++) {
    const SDL_MouseButtonFlags mask = SDL_BUTTON_MASK(button);
    if ((buttons & mask) == 0)
      continue;
    uint16_t semantic = 0;
    if (!NormalizeSdlMouseButton(button, &semantic) || semantic >= 32)
      return false;
    // MouseEvent.buttons uses left=1, right=2, middle=4 even though the
    // renderer's button identities are left=0, middle=1, right=2.
    if (semantic == 1)
      normalized |= 4;
    else if (semantic == 2)
      normalized |= 2;
    else
      normalized |= 1u << semantic;
  }
  *semanticButtons = normalized;
  return true;
}

bool NormalizeSdlModifiers(SDL_Keymod modifiers, uint32_t *semanticModifiers) {
  if (!semanticModifiers)
    return false;
  constexpr SDL_Keymod known = static_cast<SDL_Keymod>(
      SDL_KMOD_SHIFT | SDL_KMOD_CTRL | SDL_KMOD_ALT | SDL_KMOD_GUI |
      SDL_KMOD_NUM | SDL_KMOD_CAPS | SDL_KMOD_MODE | SDL_KMOD_SCROLL);
  if ((modifiers & ~known) != 0)
    return false;
  uint32_t result = 0;
  if (modifiers & SDL_KMOD_SHIFT)
    result |= ModifierShift;
  if (modifiers & SDL_KMOD_ALT)
    result |= ModifierAlt;
  if (modifiers & SDL_KMOD_CTRL)
    result |= ModifierControl;
  if (modifiers & SDL_KMOD_GUI)
    result |= ModifierMeta;
  if (modifiers & SDL_KMOD_CAPS)
    result |= ModifierCapsLock;
  if (modifiers & SDL_KMOD_NUM)
    result |= ModifierNumLock;
  if (modifiers & SDL_KMOD_MODE)
    result |= ModifierMode;
  if (modifiers & SDL_KMOD_SCROLL)
    result |= ModifierScrollLock;
  *semanticModifiers = result;
  return true;
}

KeyLocation SdlKeyLocation(SDL_Scancode scancode) {
  switch (scancode) {
  case SDL_SCANCODE_LCTRL:
  case SDL_SCANCODE_LSHIFT:
  case SDL_SCANCODE_LALT:
  case SDL_SCANCODE_LGUI:
    return KeyLocation::Left;
  case SDL_SCANCODE_RCTRL:
  case SDL_SCANCODE_RSHIFT:
  case SDL_SCANCODE_RALT:
  case SDL_SCANCODE_RGUI:
    return KeyLocation::Right;
  default:
    // SDL 3.4.16 interleaves standard, international, and editing scancodes
    // between its common and advanced keypad blocks. Keep these exact pinned
    // runs separate; the previous KP_DIVIDE..KP_HEXADECIMAL range mislabeled
    // values including Application and F13..F24 as numpad. NumLock is
    // deliberately Standard to match the admitted private mapper contract.
    const bool numpad =
        (scancode >= SDL_SCANCODE_KP_DIVIDE &&
         scancode <= SDL_SCANCODE_KP_PERIOD) ||
        scancode == SDL_SCANCODE_KP_EQUALS ||
        (scancode >= SDL_SCANCODE_KP_COMMA &&
         scancode <= SDL_SCANCODE_KP_EQUALSAS400) ||
        (scancode >= SDL_SCANCODE_KP_00 &&
         scancode <= SDL_SCANCODE_KP_HEXADECIMAL);
    return numpad ? KeyLocation::Numpad : KeyLocation::Standard;
  }
}

bool NormalizeSdlWheel(SDL_MouseWheelDirection direction, double x, double y,
                       double *normalizedX, double *normalizedY) {
  if (!normalizedX || !normalizedY || !std::isfinite(x) || !std::isfinite(y) ||
      (direction != SDL_MOUSEWHEEL_NORMAL &&
       direction != SDL_MOUSEWHEEL_FLIPPED))
    return false;
  const double factor = direction == SDL_MOUSEWHEEL_FLIPPED ? -1 : 1;
  *normalizedX = x * factor;
  *normalizedY = y * factor;
  return std::isfinite(*normalizedX) && std::isfinite(*normalizedY);
}

bool NormalizeSdlPinch(double scale, double *normalizedDeltaY) {
  constexpr double kPinchDeltaRate = 100.0;
  if (!normalizedDeltaY || !std::isfinite(scale) || scale <= 0.0)
    return false;
  double deltaY = -kPinchDeltaRate * std::log(scale);
  if (deltaY == 0.0)
    deltaY = 0.0;
  if (!std::isfinite(deltaY) || std::abs(deltaY) > 16.0 * 1024 * 1024)
    return false;
  *normalizedDeltaY = deltaY;
  return true;
}

} // namespace yore::native::input
