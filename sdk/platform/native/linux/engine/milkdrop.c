// MilkDrop's pictures of sound: projectM, in this process.
//   milkdrop <folder of the presets>
// The folder has the presets in one gzipped file (sdk/lib/milkdrop/preset-pack.ts)
// and, in `textures`, the pictures some of them use. The app is told the file's
// index, and says which piece of it to play.
#include "engine.h"

#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <projectM-4/projectM.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

enum { HEAR_LOAD, HEAR_SOUND };
enum { SAY_INDEX, SAY_LOADED, SAY_REJECTED };

/// How long one preset turns into the next, seconds (Winamp's does in 2 or 3).
#define TURNS_INTO 3.0
#define FRAME (1.0 / 60)
/// The most pixels of a picture there is room for (linux-session.ts).
#define PIXELS (1920.0 * 1200.0)
#define HEADER 12

static EGLDisplay display;
static EGLConfig config;
static EGLContext context;
static EGLSurface surface = EGL_NO_SURFACE;
static GLuint upright, upright_picture;
static projectm_handle projectm;
static uint32_t width = 320, height = 200;
static float aspect = 1.6f;
static bool sized = true, rejected;

static uint8_t *pack;
static size_t pack_size, pieces;

// ── The presets ──────────────────────────────────────────────────────────

static void read_pack(const char *folder) {
  char path[4096];
  snprintf(path, sizeof path, "%s/cream-of-the-crop.pack", folder);
  gzFile file = gzopen(path, "rb");
  if (!file) engine_fail("MilkDrop's presets are missing");
  gzbuffer(file, 1 << 18);
  size_t room = 128u << 20;
  pack = malloc(room);
  for (;;) {
    if (!pack) engine_fail("There is no memory for MilkDrop's presets");
    int size = gzread(file, pack + pack_size, 1 << 20);
    if (size < 0) engine_fail("MilkDrop's presets cannot be read");
    if (!size) break;
    pack_size += (size_t)size;
    if (room - pack_size < 1 << 20) pack = realloc(pack, room *= 2);
  }
  gzclose(file);
  uint32_t about[2];
  if (pack_size < HEADER || memcmp(pack, "YMDP", 4)) engine_fail("MilkDrop's presets are not what they were");
  memcpy(about, pack + 4, sizeof about);
  if (about[0] != 1 || about[1] > pack_size - HEADER) engine_fail("MilkDrop's presets are not what they were");
  pieces = HEADER + about[1];
}

static void on_failed(const char *name, const char *why, void *user) {
  (void)name;
  (void)user;
  fprintf(stderr, "a preset was not taken: %s\n", why ? why : "");
  rejected = true;
}

/// projectM asks for another preset by itself; which and when is the app's.
static void on_asked(bool hard, void *user) {
  (void)hard;
  (void)user;
}

static void load(uint32_t index, uint32_t from, uint32_t size, bool smooth) {
  rejected = from > pack_size - pieces || size > pack_size - pieces - from;
  char *text = rejected ? NULL : malloc((size_t)size + 1);
  if (text) {
    memcpy(text, pack + pieces + from, size);
    text[size] = 0;
    projectm_load_preset_data(projectm, text, smooth);
    free(text);
  } else {
    rejected = true;
  }
  engine_say(rejected ? SAY_REJECTED : SAY_LOADED, &index, sizeof index, NULL, 0);
}

// ── What it draws on ─────────────────────────────────────────────────────

/// A display with no screen: the graphics card itself, or Mesa's own.
static bool open_display(void) {
  PFNEGLGETPLATFORMDISPLAYEXTPROC display_of =
      (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
  PFNEGLQUERYDEVICESEXTPROC devices_of = (PFNEGLQUERYDEVICESEXTPROC)eglGetProcAddress("eglQueryDevicesEXT");
  if (!display_of) return false;
  display = display_of(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  if (display != EGL_NO_DISPLAY && eglInitialize(display, NULL, NULL)) return true;
  EGLDeviceEXT devices[8];
  EGLint count = 0;
  if (!devices_of || !devices_of(8, devices, &count)) return false;
  for (EGLint at = 0; at < count; at++) {
    display = display_of(EGL_PLATFORM_DEVICE_EXT, devices[at], NULL);
    if (display != EGL_NO_DISPLAY && eglInitialize(display, NULL, NULL)) return true;
  }
  return false;
}

static void open_graphics(void) {
  const EGLint wanted[] = {EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
                           EGL_RED_SIZE,     8,               EGL_GREEN_SIZE,      8,
                           EGL_BLUE_SIZE,    8,               EGL_NONE};
  const EGLint version[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
  EGLint count = 0;
  if (!open_display() || !eglBindAPI(EGL_OPENGL_ES_API) ||
      !eglChooseConfig(display, wanted, &config, 1, &count) || !count ||
      (context = eglCreateContext(display, config, EGL_NO_CONTEXT, version)) == EGL_NO_CONTEXT)
    engine_fail("MilkDrop needs OpenGL ES 3, which this computer's graphics do not have");
}

/// projectM draws on what stands for the screen, so that is as large as the
/// picture.
static void resize(void) {
  sized = false;
  const EGLint size[] = {EGL_WIDTH, (EGLint)width, EGL_HEIGHT, (EGLint)height, EGL_NONE};
  EGLSurface next = eglCreatePbufferSurface(display, config, size);
  if (next == EGL_NO_SURFACE || !eglMakeCurrent(display, next, next, context))
    engine_fail("This computer's graphics have no room for a picture of %u by %u", width, height);
  if (surface != EGL_NO_SURFACE) eglDestroySurface(display, surface);
  surface = next;
  if (!upright) {
    glGenFramebuffers(1, &upright);
    glGenRenderbuffers(1, &upright_picture);
  }
  glBindRenderbuffer(GL_RENDERBUFFER, upright_picture);
  glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, (GLsizei)width, (GLsizei)height);
  glBindRenderbuffer(GL_RENDERBUFFER, 0);
  glBindFramebuffer(GL_FRAMEBUFFER, upright);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, upright_picture);
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  if (projectm) projectm_set_window_size(projectm, width, height);
}

static void draw(uint8_t *picture) {
  const GLint across = (GLint)width, down = (GLint)height;
  projectm_opengl_render_frame(projectm);
  // OpenGL's first row is the lowest.
  glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, upright);
  glBlitFramebuffer(0, 0, across, down, 0, down, across, 0, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  glColorMask(GL_FALSE, GL_FALSE, GL_FALSE, GL_TRUE);
  glClearColor(0, 0, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, upright);
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  glReadPixels(0, 0, across, down, GL_RGBA, GL_UNSIGNED_BYTE, picture);
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

// ── What it is told ──────────────────────────────────────────────────────

static void on_size(uint32_t across, uint32_t down) {
  if (!across || !down) return;
  double smaller = PIXELS / ((double)across * down);
  double by = smaller < 1 ? __builtin_sqrt(smaller) : 1;
  aspect = (float)across / (float)down;
  width = (uint32_t)(across * by) ? (uint32_t)(across * by) : 1;
  height = (uint32_t)(down * by) ? (uint32_t)(down * by) : 1;
  sized = true;
}

static void on_own(uint32_t kind, const uint8_t *bytes, size_t size) {
  if (kind == HEAR_LOAD && size == 16) {
    uint32_t which[4];
    memcpy(which, bytes, sizeof which);
    load(which[0], which[1], which[2], which[3] != 0);
  } else if (kind == HEAR_SOUND && size && size <= 1 << 16) {
    projectm_pcm_add_uint8(projectm, bytes, (unsigned)size, PROJECTM_MONO);
  }
}

int main(int count, char **words) {
  if (count != 2) return 2;
  // Its shaders would be kept in the user's files, which there are none of here.
  setenv("MESA_SHADER_CACHE_DISABLE", "true", 1);
  read_pack(words[1]);
  open_graphics();
  resize();
  projectm = projectm_create();
  if (!projectm) engine_fail("MilkDrop did not start with this computer's graphics");
  projectm_set_preset_switch_failed_event_callback(projectm, on_failed, NULL);
  projectm_set_preset_switch_requested_event_callback(projectm, on_asked, NULL);
  projectm_set_preset_duration(projectm, 1e9);
  projectm_set_hard_cut_enabled(projectm, false);
  projectm_set_soft_cut_duration(projectm, TURNS_INTO);
  projectm_set_window_size(projectm, width, height);
  char textures[4096];
  snprintf(textures, sizeof textures, "%s/textures", words[1]);
  const char *folders[] = {textures};
  projectm_set_texture_search_paths(projectm, folders, 1);
  // The driver loads the rest of itself with the first picture.
  uint8_t *first = malloc((size_t)width * height * 4);
  if (first) draw(first);
  free(first);

  engine_shut_in(words[1], NULL);
  engine_open(&(struct engine_ears){.size = on_size, .own = on_own});
  engine_say(SAY_INDEX, pack + HEADER, pieces - HEADER, NULL, 0);
  engine_ready();
  double next = engine_now();
  // With no picture to draw in it waits to be given one back.
  bool given = true;
  while (engine_wait(engine_paused() || !given ? engine_now() + 1 : next)) {
    double now = engine_now();
    if (engine_paused() || now < next) {
      given = true;
      continue;
    }
    if (sized) resize();
    uint8_t *picture = engine_picture(width, height);
    given = picture != NULL;
    if (!picture) continue;
    draw(picture);
    engine_show(aspect);
    next = now - next > FRAME ? now + FRAME : next + FRAME;
  }
  return 0;
}
