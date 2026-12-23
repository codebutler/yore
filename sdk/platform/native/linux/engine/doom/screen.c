// What Doom draws on: the picture of the game (its i_video.c, for engine.h),
// and the page of text it shows while players come to a match (txt_sdl.c).
#include "config.h"

#include "d_event.h"
#include "doomkeys.h"
#include "doomtype.h"
#include "i_timer.h"
#include "i_video.h"
#include "m_config.h"
#include "tables.h"
#include "v_diskicon.h"
#include "v_video.h"
#include "w_wad.h"
#include "deh_str.h"
#include "z_zone.h"

#include "emscripten.h"
#include "port.h"
#include "txt_main.h"
#include "txt_utf8.h"

#include "../engine.h"

#include <ctype.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>

// ── A picture as large as its window ─────────────────────────────────────

static uint32_t window_width = 640, window_height = 480;
/// The most a side is drawn at; it is only ever so sharp.
#define LARGEST 2400

void show_size(uint32_t width, uint32_t height) {
  window_width = width;
  window_height = height;
}

/// Which two of `from` pixels each of `to` is made of, and how much of the
/// second, of 256: the pixels stay square to the eye, and none is wider than
/// its neighbour.
struct part { uint16_t first, second, share; };

static void divide(struct part *parts, int from, int to) {
  for (int at = 0; at < to; at++) {
    double begins = (double)at * from / to, ends = (double)(at + 1) * from / to;
    int first = (int)begins, second = first + 1 < from ? first + 1 : first;
    double beyond = ends - (first + 1);
    parts[at] = (struct part){(uint16_t)first, (uint16_t)second,
                              (uint16_t)(beyond > 0 ? beyond / (ends - begins) * 256 : 0)};
  }
}

static uint32_t mix(uint32_t one, uint32_t other, uint32_t share) {
  if (!share || one == other) return one;
  uint32_t left = 256 - share;
  uint32_t odd = ((one & 0xff00ff) * left + (other & 0xff00ff) * share) >> 8 & 0xff00ff;
  uint32_t even = (one >> 8 & 0xff00ff) * left + (other >> 8 & 0xff00ff) * share;
  return odd | (even & 0xff00ff00);
}

int show_picture(const uint8_t *pixels, int width, int height, const uint32_t *colours, float aspect) {
  static struct part columns[LARGEST], rows[LARGEST];
  static uint32_t lines[2][LARGEST];
  static int from_width, from_height, to_width, to_height;
  static bool shown;
  double shape = aspect ? aspect : (double)width / height;
  double wide = window_width < window_height * shape ? window_width : window_height * shape;
  if (wide > LARGEST) wide = LARGEST;
  if (wide < width) wide = width;
  int across = (int)(wide + 0.5), down = (int)(wide / shape + 0.5);
  if (down < height) down = height;
  if (across > LARGEST || down > LARGEST) return 0;
  uint32_t *into = (uint32_t *)engine_picture((uint32_t)across, (uint32_t)down);
  if (!into) return 0;
  if (from_width != width || from_height != height || to_width != across || to_height != down) {
    divide(columns, from_width = width, to_width = across);
    divide(rows, from_height = height, to_height = down);
  }
  int have[2] = {-1, -1};
  for (int y = 0; y < down; y++) {
    const int wanted[2] = {rows[y].first, rows[y].share ? rows[y].second : rows[y].first};
    const uint32_t *line[2];
    for (int which = 0; which < 2; which++) {
      // Two rows that follow one another are never kept in the same place.
      int row = wanted[which], place = row & 1;
      if (have[place] != row) {
        const uint8_t *from = pixels + row * width;
        for (int x = 0; x < across; x++)
          lines[place][x] = mix(colours[from[columns[x].first]], colours[from[columns[x].second]], columns[x].share);
        have[place] = row;
      }
      line[which] = lines[place];
    }
    for (int x = 0; x < across; x++) into[x] = mix(line[0][x], line[1][x], rows[y].share);
    into += across;
  }
  engine_show((float)shape);
  if (!shown) engine_ready();
  shown = true;
  return 1;
}

static uint32_t colour(int red, int green, int blue) {
  return 0xff000000u | (uint32_t)blue << 16 | (uint32_t)green << 8 | (uint32_t)red;
}

// ── The game ─────────────────────────────────────────────────────────────

pixel_t *I_VideoBuffer;
boolean screenvisible = true;
boolean screensaver_mode;
int usemouse = 1;
int usegamma;
unsigned int joywait;
int fullscreen, screen_width, screen_height, integer_scaling, vga_porch_flash, force_software_renderer;
int aspect_ratio_correct = 1;
char *video_driver = "", *window_position = "center";

static pixel_t screen[SCREENWIDTH * SCREENHEIGHT];
static uint32_t palette[256];
static byte levels[256][3];

void I_InitGraphics(void) {
  I_VideoBuffer = screen;
  I_SetPalette(W_CacheLumpName(DEH_String("PLAYPAL"), PU_CACHE));
  V_RestoreBuffer();
}
void I_ShutdownGraphics(void) {}
void I_GraphicsCheckCommandLine(void) {}
void I_CheckIsScreensaver(void) {}
void I_SetWindowTitle(const char *title) { (void)title; }
void I_InitWindowTitle(void) {}
void I_InitWindowIcon(void) {}
void I_SetGrabMouseCallback(grabmouse_callback_t wanted) { (void)wanted; }
void I_DisplayFPSDots(boolean on) { (void)on; }
void I_UpdateNoBlit(void) {}
void I_BeginRead(void) {}
void I_ReadScreen(pixel_t *into) { memcpy(into, screen, sizeof screen); }

void I_SetPalette(byte *from) {
  for (int at = 0; at < 256; at++) {
    // A VGA has six bits of each.
    for (int part = 0; part < 3; part++) levels[at][part] = gammatable[usegamma][*from++] & ~3;
    palette[at] = colour(levels[at][0], levels[at][1], levels[at][2]);
  }
}

int I_GetPaletteIndex(int red, int green, int blue) {
  int best = 0, least = INT_MAX;
  for (int at = 0; at < 256; at++) {
    int dr = red - levels[at][0], dg = green - levels[at][1], db = blue - levels[at][2];
    int differs = dr * dr + dg * dg + db * db;
    if (differs < least) least = differs, best = at;
  }
  return best;
}

void I_FinishUpdate(void) {
  if (!I_VideoBuffer) return;
  V_DrawDiskIcon();
  show_picture(screen, SCREENWIDTH, SCREENHEIGHT, palette, aspect_ratio_correct ? 4.0f / 3 : 0);
  V_RestoreDiskBackground();
}

/// Those that mean something here. The others stay as they are in the file.
void I_BindVideoVariables(void) {
  M_BindIntVariable("use_mouse", &usemouse);
  M_BindIntVariable("aspect_ratio_correct", &aspect_ratio_correct);
  M_BindIntVariable("usegamma", &usegamma);
}

// ── The page of text ─────────────────────────────────────────────────────

typedef struct {
  const char *name;
  const uint8_t *data;
  unsigned w, h;
} txt_font_t;
#include "fonts/codepage.h"
#include "fonts/normal.h"

#define BLINKS 250
#define CELL_WIDTH 8
#define CELL_HEIGHT 16
#define COUNT(list) (sizeof(list) / sizeof *(list))

static const int keys[] = SCANCODE_TO_KEYS_ARRAY;
static const struct { int key; const char *name; } key_names[] = KEY_NAMES_ARRAY;
static const short code_page[] = CODE_PAGE_TO_UNICODE;
static unsigned char page[TXT_SCREEN_W * TXT_SCREEN_H * 2];
static uint32_t page_colours[16];
static txt_input_mode_t input_mode = TXT_INPUT_NORMAL;

int TXT_Init(void) {
  static const byte ega[16][3] = {
      {0x00, 0x00, 0x00}, {0x00, 0x00, 0xa8}, {0x00, 0xa8, 0x00}, {0x00, 0xa8, 0xa8},
      {0xa8, 0x00, 0x00}, {0xa8, 0x00, 0xa8}, {0xa8, 0x54, 0x00}, {0xa8, 0xa8, 0xa8},
      {0x54, 0x54, 0x54}, {0x54, 0x54, 0xfe}, {0x54, 0xfe, 0x54}, {0x54, 0xfe, 0xfe},
      {0xfe, 0x54, 0x54}, {0xfe, 0x54, 0xfe}, {0xfe, 0xfe, 0x54}, {0xfe, 0xfe, 0xfe},
  };
  for (int at = 0; at < 16; at++) page_colours[at] = colour(ega[at][0], ega[at][1], ega[at][2]);
  memset(page, 0, sizeof page);
  return 1;
}
void TXT_Shutdown(void) {}
void TXT_SetColor(txt_color_t which, int r, int g, int b) { page_colours[which] = colour(r, g, b); }
unsigned char *TXT_GetScreenData(void) { return page; }
void TXT_SetWindowTitle(const char *title) { (void)title; }
void TXT_SetInputMode(txt_input_mode_t mode) { input_mode = mode; }
void TXT_SDL_SetEventCallback(TxtSDLEventCallbackFunc callback, void *data) { (void)callback, (void)data; }

void TXT_UpdateScreen(void) {
  static uint8_t pixels[TXT_SCREEN_H * CELL_HEIGHT][TXT_SCREEN_W * CELL_WIDTH];
  bool dark = SDL_GetTicks() / BLINKS % 2 == 0;
  for (int row = 0; row < TXT_SCREEN_H; row++)
    for (int column = 0; column < TXT_SCREEN_W; column++) {
      const unsigned char *cell = &page[(row * TXT_SCREEN_W + column) * 2];
      const uint8_t *shape = &normal_font.data[cell[0] * CELL_HEIGHT];
      uint8_t ink = cell[1] & 15, paper = cell[1] >> 4 & 7;
      if (cell[1] & 0x80 && dark) ink = paper;
      for (int y = 0; y < CELL_HEIGHT; y++)
        for (int x = 0; x < CELL_WIDTH; x++)
          pixels[row * CELL_HEIGHT + y][column * CELL_WIDTH + x] = shape[y] >> x & 1 ? ink : paper;
    }
  show_picture(pixels[0], TXT_SCREEN_W * CELL_WIDTH, TXT_SCREEN_H * CELL_HEIGHT, page_colours, 0);
}
void TXT_UpdateScreenArea(int x, int y, int w, int h) {
  (void)x, (void)y, (void)w, (void)h;
  TXT_UpdateScreen();
}

static int within(float place, int count) {
  int at = (int)(place * (float)count);
  return at < 0 ? 0 : at >= count ? count - 1 : at;
}
void TXT_GetMousePosition(int *x, int *y) {
  float across, down;
  mouse_place(&across, &down);
  *x = within(across, TXT_SCREEN_W);
  *y = within(down, TXT_SCREEN_H);
}

static int key_of(int usage) {
  switch (usage) {
    case SDL_SCANCODE_LCTRL:
    case SDL_SCANCODE_RCTRL: return KEY_RCTRL;
    case SDL_SCANCODE_LSHIFT:
    case SDL_SCANCODE_RSHIFT: return KEY_RSHIFT;
    case SDL_SCANCODE_LALT: return KEY_LALT;
    case SDL_SCANCODE_RALT: return KEY_RALT;
    default: return usage >= 0 && usage < (int)COUNT(keys) ? keys[usage] : 0;
  }
}

int TXT_GetChar(void) {
  for (SDL_Event event; next_event(&event);) {
    if (event.type == SDL_MOUSEBUTTONDOWN)
      return event.button.button == SDL_BUTTON_LEFT    ? TXT_MOUSE_LEFT
             : event.button.button == SDL_BUTTON_RIGHT ? TXT_MOUSE_RIGHT
                                                       : TXT_MOUSE_MIDDLE;
    if (event.type == SDL_MOUSEWHEEL) return event.wheel.y > 0 ? TXT_MOUSE_SCROLLUP : TXT_MOUSE_SCROLLDOWN;
    if (event.type != SDL_KEYDOWN) continue;
    int key = key_of(event.key.keysym.scancode), typed = event.key.keysym.sym;
    if (input_mode == TXT_INPUT_TEXT) {
      if (key == KEY_ESCAPE || key == KEY_BACKSPACE || key == KEY_ENTER) return key;
      if (typed >= 32) return TXT_UNICODE_TO_KEY(typed);
    } else if (key) return key;
  }
  return -1;
}

int TXT_GetModifierState(txt_modifier_t which) { return which == TXT_MOD_SHIFT && SDL_GetModState(); }

int TXT_UnicodeCharacter(unsigned int character) {
  for (int at = 0; at < (int)COUNT(code_page); at++)
    if ((unsigned)code_page[at] == character) return at;
  return -1;
}

void TXT_GetKeyDescription(int key, char *into, size_t size) {
  for (size_t at = 0; at < COUNT(key_names); at++)
    if (key_names[at].key == key) {
      TXT_StringCopy(into, key_names[at].name, size);
      return;
    }
  TXT_snprintf(into, size, "??%i", key);
}

/// The one thing that blinks is looked at again in time by whoever waits, a
/// tenth of a second at the most.
void TXT_Sleep(int ms) { emscripten_sleep(ms > 0 && ms < 100 ? (unsigned)ms : 100); }

void TXT_StringCopy(char *into, const char *from, size_t size) {
  if (size) snprintf(into, size, "%s", from);
}
void TXT_StringConcat(char *into, const char *from, size_t size) {
  size_t length = strnlen(into, size);
  TXT_StringCopy(into + length, from, size - length);
}
int TXT_vsnprintf(char *into, size_t size, const char *format, va_list values) {
  if (!size) return 0;
  int length = vsnprintf(into, size, format, values);
  return length < 0 ? 0 : length >= (int)size ? (int)size - 1 : length;
}
int TXT_snprintf(char *into, size_t size, const char *format, ...) {
  va_list values;
  va_start(values, format);
  int length = TXT_vsnprintf(into, size, format, values);
  va_end(values);
  return length;
}
