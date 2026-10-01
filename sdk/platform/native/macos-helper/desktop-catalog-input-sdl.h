#pragma once

#include "desktop-catalog-input-fixture.h"

#include <SDL3/SDL.h>

#include <cstdint>
#include <string>

namespace yore::native::phase2::helper::acceptance {

/** Registers one private SDL event used only to delimit already-enqueued
 * synthetic acceptance events. It never enters the native input protocol. */
uint32_t RegisterDesktopCatalogInputCompletionEvent(std::string *error);

bool InjectDesktopCatalogInputStage(SDL_Window *window,
                                    CatalogInputStage stage,
                                    uint32_t completionEventType,
                                    std::string *error);

bool DecodeDesktopCatalogInputCompletion(const SDL_Event &event,
                                         uint32_t completionEventType,
                                         CatalogInputStage *stage);

} // namespace yore::native::phase2::helper::acceptance
