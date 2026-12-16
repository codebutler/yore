/*
 * Statically linked ANGLE check: no libEGL.dylib or libGLESv2.dylib on disk.
 * Opens ANGLE's Metal display, makes a GLES 3 pbuffer context, clears it to a
 * known colour and reads one pixel back. Prints the renderer string and the
 * pixel; exits non-zero on any failure.
 *
 * Link it against libEGL_static.a plus libGLESv2.dylib's own link inputs (the
 * gn static_library targets do not carry their dependencies); see
 * link-angle.sh.
 */
#define EGL_EGL_PROTOTYPES 1
#define GL_GLES_PROTOTYPES 1
#ifdef ANGLE_PRELINKED
/* The prelinked object exports libGLESv2's own EGL_* names (libEGL's egl*
 * forwarders are hidden-visibility in libEGL_static), so call those. */
#define eglGetPlatformDisplay EGL_GetPlatformDisplay
#define eglInitialize EGL_Initialize
#define eglChooseConfig EGL_ChooseConfig
#define eglCreatePbufferSurface EGL_CreatePbufferSurface
#define eglCreateContext EGL_CreateContext
#define eglMakeCurrent EGL_MakeCurrent
#define eglDestroyContext EGL_DestroyContext
#define eglDestroySurface EGL_DestroySurface
#define eglTerminate EGL_Terminate
#define eglGetError EGL_GetError
#endif
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES3/gl3.h>
#include <stdio.h>

static int fail(const char *what) {
  fprintf(stderr, "angle: %s failed (egl 0x%x)\n", what, eglGetError());
  return 1;
}

int main(void) {
  const EGLAttrib displayAttrs[] = {EGL_PLATFORM_ANGLE_TYPE_ANGLE,
                                    EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE, EGL_NONE};
  EGLDisplay display =
      eglGetPlatformDisplay(EGL_PLATFORM_ANGLE_ANGLE, (void *)EGL_DEFAULT_DISPLAY, displayAttrs);
  if (display == EGL_NO_DISPLAY) return fail("eglGetPlatformDisplay");
  EGLint major = 0, minor = 0;
  if (!eglInitialize(display, &major, &minor)) return fail("eglInitialize");
  const EGLint configAttrs[] = {EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE,
                                EGL_OPENGL_ES3_BIT, EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8,
                                EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE};
  EGLConfig config;
  EGLint count = 0;
  if (!eglChooseConfig(display, configAttrs, &config, 1, &count) || count < 1)
    return fail("eglChooseConfig");
  const EGLint surfaceAttrs[] = {EGL_WIDTH, 16, EGL_HEIGHT, 16, EGL_NONE};
  EGLSurface surface = eglCreatePbufferSurface(display, config, surfaceAttrs);
  if (surface == EGL_NO_SURFACE) return fail("eglCreatePbufferSurface");
  const EGLint contextAttrs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
  EGLContext context = eglCreateContext(display, config, EGL_NO_CONTEXT, contextAttrs);
  if (context == EGL_NO_CONTEXT) return fail("eglCreateContext");
  if (!eglMakeCurrent(display, surface, surface, context)) return fail("eglMakeCurrent");
  glClearColor(0.2f, 0.4f, 0.6f, 1.0f);
  glClear(GL_COLOR_BUFFER_BIT);
  unsigned char pixel[4] = {0};
  glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, pixel);
  printf("angle.egl: %d.%d\n", major, minor);
  printf("angle.renderer: %s\n", (const char *)glGetString(GL_RENDERER));
  printf("angle.version: %s\n", (const char *)glGetString(GL_VERSION));
  printf("angle.pixel: %u,%u,%u,%u\n", pixel[0], pixel[1], pixel[2], pixel[3]);
  eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
  eglDestroyContext(display, context);
  eglDestroySurface(display, surface);
  eglTerminate(display);
  return pixel[0] == 51 && pixel[1] == 102 && pixel[2] == 153 && pixel[3] == 255 ? 0 : 1;
}
