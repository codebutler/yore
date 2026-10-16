// Native WebGL drawing buffers over ANGLE's Metal backend.
//
// A *surface* is opened by the desktop thread for one worker-owned Canvas; a
// worker binds one *context* to it and draws into a private drawing buffer
// (the WebGL default framebuffer). `yw_commit` resolves that buffer into a
// fresh Metal texture, signals a shared event on ANGLE's queue and publishes
// the frame as the surface's latest; the desktop's Skia context waits on the
// event on the GPU before sampling. Nothing here blocks either thread on GPU
// completion, and nothing reads pixels back to the CPU.
//
// Only this worker-safe registry crosses threads. Skia's handle registry is
// never touched from a worker; a context is only ever made current on the
// thread that created it, and it is destroyed on that thread when the worker
// closes it or the thread exits.
#import "frames.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <GLES2/gl2ext_angle.h>
#include <dlfcn.h>
#include <pthread.h>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>
#define EXPORT extern "C" __attribute__((visibility("default")))

namespace yore::webgl {
namespace {
thread_local char failure[1024]{};
// YORE_NATIVE_WEBGL_TRACE=1: one stderr line per host operation.
bool tracing() {
  static const bool on = getenv("YORE_NATIVE_WEBGL_TRACE") != nullptr;
  return on;
}
#define TRACE(...)                                  \
  do {                                              \
    if (tracing()) {                                \
      fprintf(stderr, "[native-webgl] " __VA_ARGS__); \
      fputc('\n', stderr);                          \
    }                                               \
  } while (0)
void require(bool value, const char *message) {
  if (!value) throw std::runtime_error(message);
}
template <class T, class F> T boundary(T failed, F f) noexcept {
  @autoreleasepool {
    try {
      failure[0] = 0;
      return f();
    } catch (const std::exception &e) {
      snprintf(failure, sizeof(failure), "%s", e.what());
    } catch (...) {
      snprintf(failure, sizeof(failure), "native WebGL failure");
    }
    return failed;
  }
}

enum Flags : uint32_t {
  kAlpha = 1,
  kDepth = 2,
  kStencil = 4,
  kAntialias = 8,
  kPreserve = 16,
  // A WebGL2 context: ES 3.0 rather than ES 2.0.
  kES3 = 32,
};

#define EGL_FUNCTIONS(F)                                                                  \
  F(eglGetProcAddress)                                                                    \
  F(eglInitialize) F(eglTerminate) F(eglChooseConfig) F(eglCreateContext)                  \
      F(eglDestroyContext) F(eglMakeCurrent) F(eglQueryString) F(eglGetError)              \
          F(eglReleaseThread)
#define GL_FUNCTIONS(F)                                                                   \
  F(glGenTextures)                                                                        \
  F(glDeleteTextures) F(glBindTexture) F(glActiveTexture) F(glGenFramebuffers)             \
      F(glDeleteFramebuffers) F(glBindFramebuffer) F(glFramebufferTexture2D)               \
          F(glGenRenderbuffers) F(glDeleteRenderbuffers) F(glBindRenderbuffer)             \
              F(glRenderbufferStorage) F(glFramebufferRenderbuffer)                        \
                  F(glCheckFramebufferStatus) F(glFlush) F(glFinish) F(glGetError)         \
                      F(glGetIntegerv) F(glGetFloatv) F(glGetBooleanv) F(glIsEnabled)      \
                          F(glEnable) F(glDisable) F(glClear) F(glClearColor)              \
                              F(glClearDepthf) F(glClearStencil) F(glColorMask)            \
                                  F(glDepthMask) F(glStencilMaskSeparate)

struct Library {
  void *egl = nullptr, *gles = nullptr;
  EGLDisplay display = EGL_NO_DISPLAY;
  id<MTLDevice> device;
#define DECLARE(name) decltype(&name) name = nullptr;
  EGL_FUNCTIONS(DECLARE)
  GL_FUNCTIONS(DECLARE)
#undef DECLARE
  PFNEGLCREATEIMAGEKHRPROC createImage = nullptr;
  PFNEGLDESTROYIMAGEKHRPROC destroyImage = nullptr;
  PFNGLEGLIMAGETARGETTEXTURE2DOESPROC imageTarget = nullptr;
  PFNGLREQUESTEXTENSIONANGLEPROC requestExtension = nullptr;
  PFNGLBLITFRAMEBUFFERANGLEPROC blit = nullptr;
  PFNGLRENDERBUFFERSTORAGEMULTISAMPLEANGLEPROC multisample = nullptr;
  PFNGLGETGRAPHICSRESETSTATUSEXTPROC resetStatus = nullptr;
  PFNGLLOSECONTEXTCHROMIUMPROC loseContext = nullptr;
  std::string directory;
  explicit Library(const char *path) : directory(path) {
    try {
      // RTLD_NODELETE: ANGLE registers per-thread state with destructors that
      // run when each worker thread exits, possibly after the last context is
      // gone; unloading the code under them would crash that thread.
      egl = dlopen((directory + "/libEGL.dylib").c_str(), RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
      require(egl, dlerror() ?: "Cannot load ANGLE EGL");
      gles = dlopen((directory + "/libGLESv2.dylib").c_str(),
                    RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
      require(gles, dlerror() ?: "Cannot load ANGLE GLES");
#define LOAD_EGL(name)                                                 \
  name = reinterpret_cast<decltype(name)>(dlsym(egl, #name)); \
  require(name, #name);
      EGL_FUNCTIONS(LOAD_EGL)
#undef LOAD_EGL
#define LOAD_GL(name)                                                   \
  name = reinterpret_cast<decltype(name)>(dlsym(gles, #name)); \
  require(name, #name);
      GL_FUNCTIONS(LOAD_GL)
#undef LOAD_GL
      auto platform =
          (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
      require(platform, "Missing EGL platform selection");
      EGLint attrs[] = {EGL_PLATFORM_ANGLE_TYPE_ANGLE, EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE,
                        EGL_NONE};
      display = platform(EGL_PLATFORM_ANGLE_ANGLE, nullptr, attrs);
      require(display != EGL_NO_DISPLAY && eglInitialize(display, nullptr, nullptr),
              "ANGLE Metal initialization failed");
      std::string extensions = eglQueryString(display, EGL_EXTENSIONS);
      for (const char *needed :
           {"EGL_ANGLE_metal_texture_client_buffer", "EGL_ANGLE_metal_shared_event_sync",
            "EGL_EXT_create_context_robustness", "EGL_ANGLE_create_context_webgl_compatibility"})
        require(extensions.find(needed) != std::string::npos,
                (std::string("ANGLE lacks ") + needed).c_str());
      auto queryDisplay =
          (PFNEGLQUERYDISPLAYATTRIBEXTPROC)eglGetProcAddress("eglQueryDisplayAttribEXT");
      auto queryDevice =
          (PFNEGLQUERYDEVICEATTRIBEXTPROC)eglGetProcAddress("eglQueryDeviceAttribEXT");
      require(queryDisplay && queryDevice, "ANGLE lacks device queries");
      EGLAttrib eglDevice = 0, metalDevice = 0;
      require(queryDisplay(display, EGL_DEVICE_EXT, &eglDevice) &&
                  queryDevice((EGLDeviceEXT)eglDevice, EGL_METAL_DEVICE_ANGLE, &metalDevice),
              "Cannot query ANGLE Metal device");
      device = (__bridge id<MTLDevice>)(void *)metalDevice;
#define PROC(field, type, name) \
  field = (type)eglGetProcAddress(name); \
  require(field, "Missing " name);
      PROC(createImage, PFNEGLCREATEIMAGEKHRPROC, "eglCreateImageKHR")
      PROC(destroyImage, PFNEGLDESTROYIMAGEKHRPROC, "eglDestroyImageKHR")
      PROC(imageTarget, PFNGLEGLIMAGETARGETTEXTURE2DOESPROC, "glEGLImageTargetTexture2DOES")
      PROC(requestExtension, PFNGLREQUESTEXTENSIONANGLEPROC, "glRequestExtensionANGLE")
      PROC(blit, PFNGLBLITFRAMEBUFFERANGLEPROC, "glBlitFramebufferANGLE")
      PROC(multisample, PFNGLRENDERBUFFERSTORAGEMULTISAMPLEANGLEPROC,
           "glRenderbufferStorageMultisampleANGLE")
      PROC(resetStatus, PFNGLGETGRAPHICSRESETSTATUSEXTPROC, "glGetGraphicsResetStatusEXT")
      PROC(loseContext, PFNGLLOSECONTEXTCHROMIUMPROC, "glLoseContextCHROMIUM")
#undef PROC
    } catch (...) {
      close();
      throw;
    }
  }
  void close() {
    if (display != EGL_NO_DISPLAY && eglTerminate) eglTerminate(display);
    display = EGL_NO_DISPLAY;
    if (gles) dlclose(gles);
    if (egl) dlclose(egl);
    gles = egl = nullptr;
  }
  ~Library() { close(); }
};

struct Surface {
  int width = 0, height = 0;
  bool closed = false;
  bool bound = false;
  std::shared_ptr<Frame> latest;
};

/** GL state a host operation must leave as the program set it. */
struct SavedState {
  GLint drawFramebuffer = 0, readFramebuffer = 0, renderbuffer = 0, texture = 0;
  GLboolean scissor = GL_FALSE;
};

struct Context {
  std::shared_ptr<Library> api;
  uint32_t surface;
  uint32_t flags;
  EGLContext context = EGL_NO_CONTEXT;
  pthread_t thread = pthread_self();
  id<MTLSharedEvent> event;
  uint64_t eventValue = 0;
  GLuint draw = 0, color = 0, depthStencil = 0, read = 0, readColor = 0;
  int width = 0, height = 0;
  bool lost = false;
  bool simulatedLoss = false;

  Context(std::shared_ptr<Library> library, uint32_t surface, uint32_t flags, int width,
          int height)
      : api(std::move(library)), surface(surface), flags(flags) {
    event = [api->device newSharedEvent];
    require(event, "Metal shared event allocation failed");
    open(width, height);
  }

  void open(int w, int h) {
    EGLConfig config;
    EGLint count = 0;
    const bool es3 = flags & kES3;
    const EGLint configAttrs[] = {EGL_RENDERABLE_TYPE,
                                  es3 ? EGL_OPENGL_ES3_BIT_KHR : EGL_OPENGL_ES2_BIT,
                                  EGL_RED_SIZE, 8,
                                  EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8,
                                  EGL_NONE};
    require(api->eglChooseConfig(api->display, configAttrs, &config, 1, &count) && count,
            "No ANGLE configuration");
    const EGLint attrs[] = {EGL_CONTEXT_CLIENT_VERSION, es3 ? 3 : 2,
                            EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE, EGL_TRUE,
                            EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE, EGL_TRUE,
                            EGL_CONTEXT_OPENGL_ROBUST_ACCESS_EXT, EGL_TRUE,
                            EGL_CONTEXT_OPENGL_RESET_NOTIFICATION_STRATEGY_EXT,
                            EGL_LOSE_CONTEXT_ON_RESET_EXT, EGL_NONE};
    context = api->eglCreateContext(api->display, config, EGL_NO_CONTEXT, attrs);
    require(context != EGL_NO_CONTEXT, "ANGLE context creation failed");
    try {
      current();
      // The host's own drawing-buffer plumbing; WebGL programs see only the
      // extensions the JavaScript context enables.
      enable({"GL_OES_EGL_image", "GL_ANGLE_framebuffer_blit",
              "GL_ANGLE_framebuffer_multisample", "GL_CHROMIUM_lose_context"});
      // Core in ES 3.0 (same enums), so only an ES 2.0 context asks.
      if (!es3) enable({"GL_OES_rgb8_rgba8", "GL_OES_packed_depth_stencil"});
      allocate(w, h);
      lost = simulatedLoss = false;
    } catch (...) {
      destroyContext();
      throw;
    }
  }

  /** Enable host-only extensions that a WebGL-compatible context starts
   * without (one already enabled is left alone). */
  void enable(std::initializer_list<const char *> names) {
    auto getString = reinterpret_cast<const GLubyte *(*)(GLenum)>(dlsym(api->gles, "glGetString"));
    require(getString, "glGetString");
    auto has = [&](GLenum which, const char *name) {
      const char *list = reinterpret_cast<const char *>(getString(which));
      if (!list) return false;
      std::string padded = std::string(" ") + list + " ";
      return padded.find(std::string(" ") + name + " ") != std::string::npos;
    };
    for (const char *name : names) {
      if (has(GL_EXTENSIONS, name)) continue;
      require(has(GL_REQUESTABLE_EXTENSIONS_ANGLE, name),
              (std::string("ANGLE cannot enable ") + name).c_str());
      api->requestExtension(name);
      require(api->glGetError() == GL_NO_ERROR, (std::string("ANGLE refused ") + name).c_str());
    }
  }

  void current() {
    require(pthread_equal(thread, pthread_self()), "WebGL context belongs to another worker");
    require(context != EGL_NO_CONTEXT, "WebGL context is lost");
    require(api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, context),
            "ANGLE makeCurrent failed");
  }

  SavedState save() {
    SavedState s;
    api->glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &s.drawFramebuffer);
    api->glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING_ANGLE, &s.readFramebuffer);
    api->glGetIntegerv(GL_RENDERBUFFER_BINDING, &s.renderbuffer);
    api->glGetIntegerv(GL_TEXTURE_BINDING_2D, &s.texture);
    s.scissor = api->glIsEnabled(GL_SCISSOR_TEST);
    return s;
  }
  void restore(const SavedState &s) {
    api->glBindFramebuffer(GL_DRAW_FRAMEBUFFER_ANGLE, s.drawFramebuffer);
    api->glBindFramebuffer(GL_READ_FRAMEBUFFER_ANGLE, s.readFramebuffer);
    api->glBindRenderbuffer(GL_RENDERBUFFER, s.renderbuffer);
    api->glBindTexture(GL_TEXTURE_2D, s.texture);
    if (s.scissor) api->glEnable(GL_SCISSOR_TEST);
    else api->glDisable(GL_SCISSOR_TEST);
  }

  void freeBuffers() {
    api->glDeleteFramebuffers(1, &draw);
    api->glDeleteFramebuffers(1, &read);
    api->glDeleteRenderbuffers(1, &color);
    api->glDeleteRenderbuffers(1, &depthStencil);
    api->glDeleteRenderbuffers(1, &readColor);
    draw = read = color = depthStencil = readColor = 0;
  }

  void storage(GLuint buffer, GLenum format, int w, int h) {
    api->glBindRenderbuffer(GL_RENDERBUFFER, buffer);
    if (flags & kAntialias) api->multisample(GL_RENDERBUFFER, 4, format, w, h);
    else api->glRenderbufferStorage(GL_RENDERBUFFER, format, w, h);
  }

  /** (Re)allocate the drawing buffer. Framebuffer names stay stable so a
   * program that bound the default framebuffer keeps it bound. */
  void allocate(int w, int h) {
    require(w > 0 && h > 0 && w <= 8192 && h <= 8192, "Invalid WebGL dimensions");
    require(uint64_t(w) * uint64_t(h) <= 16777216, "WebGL pixel budget exceeded");
    const bool fresh = draw == 0;
    SavedState saved;
    if (!fresh) saved = save();
    if (fresh) {
      api->glGenFramebuffers(1, &draw);
      api->glGenRenderbuffers(1, &color);
    }
    storage(color, GL_RGBA8_OES, w, h);
    api->glBindFramebuffer(GL_FRAMEBUFFER, draw);
    api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, color);
    if (flags & (kDepth | kStencil)) {
      if (!depthStencil) api->glGenRenderbuffers(1, &depthStencil);
      const bool both = (flags & kDepth) && (flags & kStencil);
      storage(depthStencil,
              both ? GL_DEPTH24_STENCIL8_OES
                   : (flags & kDepth) ? GL_DEPTH_COMPONENT16 : GL_STENCIL_INDEX8,
              w, h);
      if (flags & kDepth)
        api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER,
                                       depthStencil);
      if (flags & kStencil)
        api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_STENCIL_ATTACHMENT, GL_RENDERBUFFER,
                                       depthStencil);
    }
    require(api->glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE,
            "Incomplete WebGL drawing buffer");
    if (flags & kAntialias) {
      // A single-sample copy that reads (readPixels, copyTexImage2D) resolve into.
      if (!read) {
        api->glGenFramebuffers(1, &read);
        api->glGenRenderbuffers(1, &readColor);
      }
      api->glBindRenderbuffer(GL_RENDERBUFFER, readColor);
      api->glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8_OES, w, h);
      api->glBindFramebuffer(GL_FRAMEBUFFER, read);
      api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER,
                                     readColor);
      require(api->glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE,
              "Incomplete WebGL read buffer");
    }
    width = w;
    height = h;
    if (fresh) {
      api->glBindFramebuffer(GL_FRAMEBUFFER, draw);
      api->glBindRenderbuffer(GL_RENDERBUFFER, 0);
    } else restore(saved);
    // The GL error flag belongs to the program (WebGL getError); only a fresh
    // context, which has no program errors yet, may read it here. A resize is
    // checked by framebuffer completeness instead.
    if (fresh)
      if (const auto error = api->glGetError(); error != GL_NO_ERROR)
        throw std::runtime_error("WebGL drawing buffer allocation failed (GL error " +
                                 std::to_string(error) + ")");
  }

  /** WebGL's "cleared after presentation": restore every value it touches. */
  void clearDrawingBuffer() {
    const auto saved = save();
    GLfloat clear[4], depth;
    GLint stencil, stencilFront, stencilBack;
    GLboolean colorMask[4], depthMask;
    api->glGetFloatv(GL_COLOR_CLEAR_VALUE, clear);
    api->glGetFloatv(GL_DEPTH_CLEAR_VALUE, &depth);
    api->glGetIntegerv(GL_STENCIL_CLEAR_VALUE, &stencil);
    api->glGetIntegerv(GL_STENCIL_WRITEMASK, &stencilFront);
    api->glGetIntegerv(GL_STENCIL_BACK_WRITEMASK, &stencilBack);
    api->glGetBooleanv(GL_COLOR_WRITEMASK, colorMask);
    api->glGetBooleanv(GL_DEPTH_WRITEMASK, &depthMask);
    api->glBindFramebuffer(GL_FRAMEBUFFER, draw);
    api->glDisable(GL_SCISSOR_TEST);
    api->glClearColor(0, 0, 0, 0);
    api->glClearDepthf(1);
    api->glClearStencil(0);
    api->glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    api->glDepthMask(GL_TRUE);
    api->glStencilMaskSeparate(GL_FRONT_AND_BACK, 0xffffffff);
    GLbitfield mask = GL_COLOR_BUFFER_BIT;
    if (flags & kDepth) mask |= GL_DEPTH_BUFFER_BIT;
    if (flags & kStencil) mask |= GL_STENCIL_BUFFER_BIT;
    api->glClear(mask);
    api->glClearColor(clear[0], clear[1], clear[2], clear[3]);
    api->glClearDepthf(depth);
    api->glClearStencil(stencil);
    api->glColorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
    api->glDepthMask(depthMask);
    api->glStencilMaskSeparate(GL_FRONT, stencilFront);
    api->glStencilMaskSeparate(GL_BACK, stencilBack);
    restore(saved);
  }

  /** Resolve the drawing buffer into a new Metal texture without waiting. */
  std::shared_ptr<Frame> commit() {
    auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                   width:width
                                                                  height:height
                                                               mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    desc.storageMode = MTLStorageModePrivate;
    id<MTLTexture> texture = [api->device newTextureWithDescriptor:desc];
    require(texture, "Metal texture allocation failed");
    const EGLint imageAttrs[] = {EGL_NONE};
    EGLImageKHR image = api->createImage(api->display, EGL_NO_CONTEXT, EGL_METAL_TEXTURE_ANGLE,
                                         (__bridge void *)texture, imageAttrs);
    require(image != EGL_NO_IMAGE_KHR, "ANGLE Metal texture import failed");
    const auto saved = save();
    GLuint target = 0, resolve = 0;
    auto cleanup = [&] {
      api->glDeleteFramebuffers(1, &resolve);
      api->glDeleteTextures(1, &target);
      api->destroyImage(api->display, image);
    };
    try {
      api->glGenTextures(1, &target);
      api->glBindTexture(GL_TEXTURE_2D, target);
      api->imageTarget(GL_TEXTURE_2D, image);
      api->glGenFramebuffers(1, &resolve);
      api->glBindFramebuffer(GL_FRAMEBUFFER, resolve);
      api->glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, target, 0);
      require(api->glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE,
              "Incomplete presentation framebuffer");
      api->glBindFramebuffer(GL_READ_FRAMEBUFFER_ANGLE, draw);
      api->glBindFramebuffer(GL_DRAW_FRAMEBUFFER_ANGLE, resolve);
      api->glDisable(GL_SCISSOR_TEST);
      api->blit(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
      const uint64_t value = ++eventValue;
      signal(value);
      restore(saved);
      cleanup();
      // No glGetError here: that flag is the program's (WebGL getError).
      if (!(flags & kPreserve)) clearDrawingBuffer();
      return std::make_shared<Frame>(texture, event, value, !(flags & kAlpha));
    } catch (...) {
      restore(saved);
      cleanup();
      throw;
    }
  }

  void signal(uint64_t value);

  void bindReadBuffer() {
    if (!(flags & kAntialias)) return;
    GLint previous = 0;
    api->glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &previous);
    const GLboolean scissor = api->glIsEnabled(GL_SCISSOR_TEST);
    api->glBindFramebuffer(GL_READ_FRAMEBUFFER_ANGLE, draw);
    api->glBindFramebuffer(GL_DRAW_FRAMEBUFFER_ANGLE, read);
    api->glDisable(GL_SCISSOR_TEST);
    api->blit(0, 0, width, height, 0, 0, width, height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    if (scissor) api->glEnable(GL_SCISSOR_TEST);
    api->glBindFramebuffer(GL_DRAW_FRAMEBUFFER_ANGLE, previous);
    api->glBindFramebuffer(GL_READ_FRAMEBUFFER_ANGLE, read);
  }
  void unbindReadBuffer() {
    if (!(flags & kAntialias)) return;
    GLint previous = 0;
    api->glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING_ANGLE, &previous);
    api->glBindFramebuffer(GL_READ_FRAMEBUFFER_ANGLE, previous);
  }

  void destroyContext() {
    if (context == EGL_NO_CONTEXT) return;
    TRACE("destroy GL context (surface %u)", surface);
    api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, context);
    freeBuffers();
    api->glFinish();
    api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    api->eglDestroyContext(api->display, context);
    context = EGL_NO_CONTEXT;
  }
  ~Context() { destroyContext(); }
};

void Context::signal(uint64_t value) {
  // eglCreateSyncKHR takes EGLint attributes, which cannot carry an object
  // pointer on arm64, so pass the event through EGL 1.5's EGLAttrib form.
  using CreateSync = EGLSync (*)(EGLDisplay, EGLenum, const EGLAttrib *);
  static CreateSync createSync15 =
      reinterpret_cast<CreateSync>(dlsym(api->egl, "eglCreateSync"));
  using DestroySync = EGLBoolean (*)(EGLDisplay, EGLSync);
  static DestroySync destroySync15 =
      reinterpret_cast<DestroySync>(dlsym(api->egl, "eglDestroySync"));
  require(createSync15 && destroySync15, "ANGLE lacks EGL 1.5 sync");
  const EGLAttrib syncAttrs[] = {
      EGL_SYNC_METAL_SHARED_EVENT_OBJECT_ANGLE, reinterpret_cast<EGLAttrib>((__bridge void *)event),
      EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_LO_ANGLE, EGLAttrib(value & 0xffffffffu),
      EGL_SYNC_METAL_SHARED_EVENT_SIGNAL_VALUE_HI_ANGLE, EGLAttrib(value >> 32),
      EGL_NONE};
  EGLSync sync = createSync15(api->display, EGL_SYNC_METAL_SHARED_EVENT_ANGLE, syncAttrs);
  require(sync != EGL_NO_SYNC, "ANGLE shared-event sync failed");
  // Submit the blit and the signal; the GPU, not this thread, does the waiting.
  api->glFlush();
  destroySync15(api->display, sync);
}

std::mutex mutex;
// One ANGLE display for the process, created on first use and never torn
// down: the libraries stay resident (RTLD_NODELETE), and terminating the
// display under other threads' per-thread EGL state is not safe.
std::shared_ptr<Library> library;
std::unordered_map<uint32_t, std::shared_ptr<Context>> contexts;
std::unordered_map<uint32_t, Surface> surfaces;
uint32_t nextId = 1;
std::atomic<uint32_t> liveFrames{0};
uint32_t allocateToken() {
  require(nextId != 0, "WebGL token space exhausted");
  return nextId++;
}

/** Contexts a worker thread owns. A worker that exits without closing them
 * (terminated, or failed before cleanup) destroys them here, on its own thread
 * where they are current — never on the desktop thread. */
struct ThreadContexts {
  std::vector<uint32_t> tokens;
  ~ThreadContexts() {
    if (!tokens.empty()) TRACE("worker thread exiting with %zu open context(s)", tokens.size());
    for (auto token : tokens) {
      std::shared_ptr<Context> context;
      {
        std::lock_guard lock(mutex);
        auto it = contexts.find(token);
        if (it == contexts.end()) continue;
        context = it->second;
        contexts.erase(it);
        if (auto s = surfaces.find(context->surface); s != surfaces.end()) {
          s->second.bound = false;
          if (s->second.closed) surfaces.erase(s);
        }
      }
      context.reset();
    }
    std::shared_ptr<Library> api;
    {
      std::lock_guard lock(mutex);
      api = library;
    }
    if (api) api->eglReleaseThread();
  }
};
thread_local ThreadContexts threadContexts;

std::shared_ptr<Context> get(uint32_t token) {
  std::lock_guard lock(mutex);
  auto it = contexts.find(token);
  require(it != contexts.end(), "Stale WebGL context");
  require(pthread_equal(it->second->thread, pthread_self()),
          "WebGL context belongs to another worker");
  return it->second;
}
}  // namespace

Frame::Frame(id<MTLTexture> texture, id<MTLSharedEvent> event, uint64_t value, bool opaque)
    : texture(texture), event(event), value(value), opaque(opaque) {
  ++liveFrames;
}
Frame::~Frame() { --liveFrames; }

std::shared_ptr<Frame> takeSurfaceFrame(uint32_t token) {
  std::lock_guard lock(mutex);
  auto it = surfaces.find(token);
  require(it != surfaces.end(), "Stale WebGL surface");
  require(!it->second.closed, "WebGL surface is closed");
  auto frame = std::move(it->second.latest);
  it->second.latest.reset();
  return frame;
}

EXPORT const char *yw_error() { return failure; }

EXPORT uint32_t yw_surface_open(int width, int height) {
  return boundary<uint32_t>(0, [&] {
    require(width > 0 && height > 0 && width <= 8192 && height <= 8192,
            "Invalid WebGL surface dimensions");
    std::lock_guard lock(mutex);
    require(surfaces.size() < 16, "WebGL surface budget exceeded");
    const auto token = allocateToken();
    surfaces.emplace(token, Surface{width, height});
    return token;
  });
}

/** Retire a surface (its canvas unmounted). A context still bound to it fails
 * its next commit; the worker owns closing it. */
EXPORT int yw_surface_close(uint32_t token) {
  return boundary<int>(0, [&] {
    std::shared_ptr<Frame> dropped;
    std::lock_guard lock(mutex);
    auto it = surfaces.find(token);
    require(it != surfaces.end(), "Stale WebGL surface");
    dropped = std::move(it->second.latest);
    if (it->second.bound) it->second.closed = true;
    else surfaces.erase(it);
    return 1;
  });
}

EXPORT uint32_t yw_create(const char *directory, uint32_t surface, uint32_t flags) {
  return boundary<uint32_t>(0, [&] {
    require(!pthread_main_np(), "WebGL context must be created in a worker");
    int width, height;
    std::shared_ptr<Library> api;
    {
      std::lock_guard lock(mutex);
      require(contexts.size() < 8, "WebGL context budget exceeded");
      auto it = surfaces.find(surface);
      require(it != surfaces.end() && !it->second.closed, "Stale WebGL surface");
      require(!it->second.bound, "WebGL surface already has a context");
      width = it->second.width;
      height = it->second.height;
      if (!library) library = std::make_shared<Library>(directory);
      api = library;
      require(api->directory == directory, "Cannot mix ANGLE installations");
      it->second.bound = true;
    }
    try {
      auto context = std::make_shared<Context>(api, surface, flags, width, height);
      std::lock_guard lock(mutex);
      const auto token = allocateToken();
      TRACE("create context %u on surface %u (flags %u, %dx%d)", token, surface, flags, width,
            height);
      contexts.emplace(token, context);
      threadContexts.tokens.push_back(token);
      return token;
    } catch (...) {
      std::lock_guard lock(mutex);
      if (auto it = surfaces.find(surface); it != surfaces.end()) {
        it->second.bound = false;
        if (it->second.closed) surfaces.erase(it);
      }
      throw;
    }
  });
}

EXPORT int yw_resize(uint32_t token, int width, int height) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    c->current();
    if (c->width != width || c->height != height) c->allocate(width, height);
    return 1;
  });
}

EXPORT uint32_t yw_default_framebuffer(uint32_t token) {
  return boundary<uint32_t>(0, [&] {
    auto c = get(token);
    c->current();
    return uint32_t(c->draw);
  });
}

EXPORT int yw_make_current(uint32_t token) {
  return boundary<int>(0, [&] {
    get(token)->current();
    return 1;
  });
}

/** 1: published; 2: the context is lost (nothing published). */
EXPORT int yw_commit(uint32_t token) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    if (c->lost) return 2;
    c->current();
    if (c->api->resetStatus() != GL_NO_ERROR) {
      c->lost = true;
      TRACE("context %u lost (GPU reset)", token);
      return 2;
    }
    {
      std::lock_guard lock(mutex);
      auto it = surfaces.find(c->surface);
      require(it != surfaces.end() && !it->second.closed, "WebGL surface is closed");
    }
    require(liveFrames.load() < 16, "Retained WebGL frame budget exceeded");
    auto frame = c->commit();
    std::shared_ptr<Frame> replaced;
    std::lock_guard lock(mutex);
    auto it = surfaces.find(c->surface);
    require(it != surfaces.end() && !it->second.closed, "WebGL surface is closed");
    // An unconsumed older frame is replaced, never queued: the desktop shows
    // the newest picture, and a lagging desktop costs no memory.
    replaced = std::move(it->second.latest);
    TRACE("commit context %u frame %llu%s", token, (unsigned long long)frame->value,
          replaced ? " (replaced an unconsumed frame)" : "");
    it->second.latest = std::move(frame);
    return 1;
  });
}

EXPORT int yw_read_begin(uint32_t token) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    c->current();
    c->bindReadBuffer();
    return 1;
  });
}
EXPORT int yw_read_end(uint32_t token) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    c->current();
    c->unbindReadBuffer();
    return 1;
  });
}

/** 0: usable; 1: lost (real reset, or a simulated loss). */
EXPORT int yw_status(uint32_t token) {
  return boundary<int>(-1, [&] {
    auto c = get(token);
    if (c->lost) return 1;
    c->current();
    if (c->api->resetStatus() != GL_NO_ERROR) c->lost = true;
    return c->lost ? 1 : 0;
  });
}

/** WEBGL_lose_context.loseContext(): release every GL object. */
EXPORT int yw_lose(uint32_t token) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    if (c->lost) return 1;
    c->current();
    c->api->loseContext(GL_GUILTY_CONTEXT_RESET_EXT, GL_INNOCENT_CONTEXT_RESET_EXT);
    c->destroyContext();
    c->lost = c->simulatedLoss = true;
    TRACE("context %u lost (simulated)", token);
    return 1;
  });
}

/** Restore a lost context with a fresh drawing buffer. */
EXPORT int yw_restore(uint32_t token) {
  return boundary<int>(0, [&] {
    auto c = get(token);
    require(c->lost, "WebGL context is not lost");
    c->destroyContext();
    c->draw = c->color = c->depthStencil = c->read = c->readColor = 0;
    c->open(c->width, c->height);
    TRACE("context %u restored", token);
    return 1;
  });
}

EXPORT int yw_close(uint32_t token) {
  return boundary<int>(0, [&] {
    TRACE("close %u", token);
    auto context = get(token);
    {
      std::lock_guard lock(mutex);
      contexts.erase(token);
      auto &tokens = threadContexts.tokens;
      std::erase(tokens, token);
      if (auto it = surfaces.find(context->surface); it != surfaces.end()) {
        it->second.bound = false;
        if (it->second.closed) surfaces.erase(it);
      }
    }
    context.reset();
    TRACE("closed %u", token);
    return 1;
  });
}

/** Contexts, open surfaces and frames still alive (zero after clean teardown). */
EXPORT uint32_t yw_live() {
  std::lock_guard lock(mutex);
  return uint32_t(contexts.size() + surfaces.size()) + liveFrames;
}
}  // namespace yore::webgl
