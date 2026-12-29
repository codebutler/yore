// What the parts of Doom's port know of one another (doom.c, screen.c,
// sound.c).
#pragma once
#include "SDL.h"

/// The next thing the keyboard or the mouse did; 0 when that was all.
int next_event(SDL_Event *event);
/// Where the mouse is in the picture, from 0 to 1.
void mouse_place(float *x, float *y);
/// Shows a picture of `width` × `height` numbers of colours, as large as the
/// window has room for in the shape 4:3, or in its own with `aspect` 0. False
/// when the app has not taken the ones before.
int show_picture(const uint8_t *pixels, int width, int height, const uint32_t *colours, float aspect);
/// How large the window is, in the screen's pixels.
void show_size(uint32_t width, uint32_t height);
/// Whether its settings say that it goes by the mouse.
extern int usemouse;
