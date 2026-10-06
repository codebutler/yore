// Opt-in ANGLE/Metal prototype. Only this worker-safe registry crosses threads;
// Skia's main-thread handle registry is never touched by a worker.
#import "frames.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <EGL/eglext_angle.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#include <dlfcn.h>
#include <pthread.h>
#include <atomic>
#include <cstdio>
#include <mutex>
#include <string>
#include <unordered_map>
#include <stdexcept>
#define EXPORT extern "C" __attribute__((visibility("default")))
namespace yore::webgl {
namespace {
thread_local char failure[1024]{};
void require(bool value, const char *message) { if (!value) throw std::runtime_error(message); }
template<class T, class F> T boundary(T failed, F f) noexcept {
  @autoreleasepool {
    try { failure[0] = 0; return f(); }
    catch(const std::exception &e) { snprintf(failure, sizeof(failure), "%s", e.what()); }
    catch(...) { snprintf(failure, sizeof(failure), "native WebGL failure"); }
    return failed;
  }
}
#define EGL_FUNCTIONS(F) \
 F(eglGetProcAddress) F(eglInitialize) F(eglTerminate) F(eglChooseConfig) \
 F(eglCreateContext) F(eglDestroyContext) F(eglMakeCurrent) F(eglQueryString) F(eglGetError)
#define GL_FUNCTIONS(F) \
 F(glGenTextures) F(glDeleteTextures) F(glBindTexture) \
 F(glGenFramebuffers) F(glDeleteFramebuffers) F(glBindFramebuffer) F(glFramebufferTexture2D) \
 F(glGenRenderbuffers) F(glDeleteRenderbuffers) F(glBindRenderbuffer) \
 F(glRenderbufferStorageMultisample) F(glFramebufferRenderbuffer) F(glCheckFramebufferStatus) \
 F(glBlitFramebuffer) F(glFinish) F(glGetError) F(glGetString) F(glGetIntegerv)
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
  std::string directory;
  explicit Library(const char *path) : directory(path) {
    try {
      egl = dlopen((directory + "/libEGL.dylib").c_str(), RTLD_NOW | RTLD_LOCAL);
      require(egl, dlerror() ?: "Cannot load ANGLE EGL");
      gles = dlopen((directory + "/libGLESv2.dylib").c_str(), RTLD_NOW | RTLD_LOCAL);
      require(gles, dlerror() ?: "Cannot load ANGLE GLES");
#define LOAD_EGL(name) name = reinterpret_cast<decltype(name)>(dlsym(egl, #name)); require(name, #name);
      EGL_FUNCTIONS(LOAD_EGL)
#undef LOAD_EGL
#define LOAD_GL(name) name = reinterpret_cast<decltype(name)>(dlsym(gles, #name)); require(name, #name);
      GL_FUNCTIONS(LOAD_GL)
#undef LOAD_GL
      auto platform = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
      require(platform, "Missing EGL platform selection");
      EGLint attrs[] = {EGL_PLATFORM_ANGLE_TYPE_ANGLE, EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE, EGL_NONE};
      display = platform(EGL_PLATFORM_ANGLE_ANGLE, nullptr, attrs);
      require(display != EGL_NO_DISPLAY && eglInitialize(display, nullptr, nullptr), "ANGLE Metal initialization failed");
      std::string extensions = eglQueryString(display, EGL_EXTENSIONS);
      require(extensions.find("EGL_ANGLE_metal_texture_client_buffer") != std::string::npos, "ANGLE lacks Metal texture import");
      auto queryDisplay = (PFNEGLQUERYDISPLAYATTRIBEXTPROC)eglGetProcAddress("eglQueryDisplayAttribEXT");
      auto queryDevice = (PFNEGLQUERYDEVICEATTRIBEXTPROC)eglGetProcAddress("eglQueryDeviceAttribEXT");
      require(queryDisplay && queryDevice, "ANGLE lacks device queries");
      EGLAttrib eglDevice = 0, metalDevice = 0;
      require(queryDisplay(display, EGL_DEVICE_EXT, &eglDevice) &&
          queryDevice((EGLDeviceEXT)eglDevice, EGL_METAL_DEVICE_ANGLE, &metalDevice), "Cannot query ANGLE Metal device");
      device = (__bridge id<MTLDevice>)(void *)metalDevice;
      createImage = (PFNEGLCREATEIMAGEKHRPROC)eglGetProcAddress("eglCreateImageKHR");
      destroyImage = (PFNEGLDESTROYIMAGEKHRPROC)eglGetProcAddress("eglDestroyImageKHR");
      imageTarget = (PFNGLEGLIMAGETARGETTEXTURE2DOESPROC)eglGetProcAddress("glEGLImageTargetTexture2DOES");
      require(createImage && destroyImage && imageTarget, "Missing ANGLE image functions");
    } catch(...) { close(); throw; }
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
struct Context {
  std::shared_ptr<Library> api;
  EGLContext context = EGL_NO_CONTEXT;
  pthread_t thread = pthread_self();
  id<MTLTexture> texture;
  EGLImageKHR image = EGL_NO_IMAGE_KHR;
  GLuint target = 0, resolve = 0, draw = 0, color = 0, depth = 0;
  int width = 0, height = 0;
  explicit Context(std::shared_ptr<Library> library) : api(std::move(library)) {
    EGLConfig config;
    EGLint count = 0;
    const EGLint configAttrs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE};
    require(api->eglChooseConfig(api->display, configAttrs, &config, 1, &count) && count, "No ANGLE ES3 configuration");
    const EGLint attrs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE, EGL_TRUE, EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE, EGL_TRUE, EGL_NONE};
    context = api->eglCreateContext(api->display, config, EGL_NO_CONTEXT, attrs);
    require(context != EGL_NO_CONTEXT, "ANGLE context creation failed");
    if (!api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, context)) {
      api->eglDestroyContext(api->display, context); context = EGL_NO_CONTEXT;
      throw std::runtime_error("ANGLE makeCurrent failed");
    }
  }
  void current() {
    require(pthread_equal(thread, pthread_self()), "ANGLE context belongs to another worker");
    require(api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, context), "ANGLE makeCurrent failed");
  }
  void clearTarget() {
    api->glBindFramebuffer(GL_FRAMEBUFFER, 0);
    api->glDeleteFramebuffers(1, &resolve); api->glDeleteFramebuffers(1, &draw);
    api->glDeleteRenderbuffers(1, &color); api->glDeleteRenderbuffers(1, &depth);
    api->glDeleteTextures(1, &target);
    if (image != EGL_NO_IMAGE_KHR) api->destroyImage(api->display, image);
    target = resolve = draw = color = depth = 0; image = EGL_NO_IMAGE_KHR; texture = nil;
  }
  ~Context() {
    if (context != EGL_NO_CONTEXT) {
      api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, context);
      api->glFinish(); clearTarget();
      api->eglMakeCurrent(api->display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
      api->eglDestroyContext(api->display, context);
    }
  }
};
std::mutex mutex;
std::weak_ptr<Library> library;
std::unordered_map<uint32_t, std::shared_ptr<Context>> contexts;
std::unordered_map<uint32_t, std::shared_ptr<Frame>> frames;
uint32_t nextId = 1;
std::atomic<uint32_t> liveFrames{0};
uint32_t allocateToken() { require(nextId != 0, "WebGL token space exhausted"); return nextId++; }
std::shared_ptr<Context> get(uint32_t token) {
  std::lock_guard lock(mutex);
  auto it = contexts.find(token); require(it != contexts.end(), "Stale WebGL context");
  require(pthread_equal(it->second->thread, pthread_self()), "WebGL context belongs to another worker");
  return it->second;
}
}
Frame::Frame(id<MTLTexture> value) : texture(value) { ++liveFrames; }
Frame::~Frame() { --liveFrames; }
std::shared_ptr<Frame> takeFrame(uint32_t token) {
  std::lock_guard lock(mutex);
  auto it = frames.find(token); require(it != frames.end(), "Stale WebGL frame");
  auto frame = it->second; frames.erase(it); return frame;
}
EXPORT const char *yw_error() { return failure; }
EXPORT uint32_t yw_create(const char *directory) {
  return boundary<uint32_t>(0, [&] {
    require(!pthread_main_np(), "WebGL context must be created in a worker");
    std::lock_guard lock(mutex);
    require(contexts.size() < 4, "WebGL context budget exceeded");
    for (const auto &[token, context] : contexts)
      require(!pthread_equal(context->thread, pthread_self()), "Worker already owns a WebGL context");
    auto api = library.lock();
    if (!api) { api = std::make_shared<Library>(directory); library = api; }
    require(api->directory == directory, "Cannot mix ANGLE installations");
    auto context = std::make_shared<Context>(api);
    const auto token = allocateToken(); contexts.emplace(token, context); return token;
  });
}
EXPORT int yw_begin(uint32_t token, int width, int height) {
  return boundary<int>(0, [&] {
    auto c = get(token); c->current();
    require(width > 0 && height > 0 && width <= 8192 && height <= 8192, "Invalid WebGL dimensions");
    require(!c->texture, "WebGL frame already in progress");
    require(liveFrames.load() < 8, "Retained WebGL frame budget exceeded");
    require(uint64_t(width) * uint64_t(height) <= 16777216, "WebGL pixel budget exceeded");
    c->width = width; c->height = height;
    auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:width height:height mipmapped:NO];
    desc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    desc.storageMode = MTLStorageModePrivate;
    c->texture = [c->api->device newTextureWithDescriptor:desc];
    require(c->texture, "Metal texture allocation failed");
    try {
      const EGLint attrs[] = {EGL_NONE};
      c->image = c->api->createImage(c->api->display, EGL_NO_CONTEXT, EGL_METAL_TEXTURE_ANGLE, (__bridge void *)c->texture, attrs);
      require(c->image != EGL_NO_IMAGE_KHR, "ANGLE Metal texture import failed");
      c->api->glGenTextures(1, &c->target); c->api->glBindTexture(GL_TEXTURE_2D, c->target);
      auto request = (PFNGLREQUESTEXTENSIONANGLEPROC)c->api->eglGetProcAddress("glRequestExtensionANGLE");
      if (request) request("GL_OES_EGL_image");
      c->api->imageTarget(GL_TEXTURE_2D, c->image);
      const auto importError = c->api->glGetError();
      if (importError) throw std::runtime_error("ANGLE texture binding error " + std::to_string(importError));
      c->api->glGenFramebuffers(1, &c->resolve); c->api->glBindFramebuffer(GL_FRAMEBUFFER, c->resolve);
      c->api->glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, c->target, 0);
      require(c->api->glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE, "Incomplete imported framebuffer");
      c->api->glGenFramebuffers(1, &c->draw); c->api->glBindFramebuffer(GL_FRAMEBUFFER, c->draw);
      c->api->glGenRenderbuffers(1, &c->color); c->api->glBindRenderbuffer(GL_RENDERBUFFER, c->color);
      c->api->glRenderbufferStorageMultisample(GL_RENDERBUFFER, 4, GL_RGBA8, width, height);
      c->api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, c->color);
      c->api->glGenRenderbuffers(1, &c->depth); c->api->glBindRenderbuffer(GL_RENDERBUFFER, c->depth);
      c->api->glRenderbufferStorageMultisample(GL_RENDERBUFFER, 4, GL_DEPTH_COMPONENT24, width, height);
      c->api->glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, c->depth);
      require(c->api->glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE, "Incomplete multisample framebuffer");
      require(c->api->glGetError() == GL_NO_ERROR, "WebGL frame initialization failed");
    } catch(...) { c->clearTarget(); throw; }
    return 1;
  });
}
EXPORT uint32_t yw_finish(uint32_t token) {
  return boundary<uint32_t>(0, [&] {
    auto c = get(token); c->current(); require(c->texture, "No WebGL frame in progress");
    c->api->glBindFramebuffer(GL_READ_FRAMEBUFFER, c->draw);
    c->api->glBindFramebuffer(GL_DRAW_FRAMEBUFFER, c->resolve);
    c->api->glBlitFramebuffer(0, 0, c->width, c->height, 0, 0, c->width, c->height, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    // Bounded prototype: wait on the worker, never the desktop thread. There is
    // no CPU pixel readback. Shared-event pipelining is a separate optimization.
    c->api->glFinish();
    require(c->api->glGetError() == GL_NO_ERROR, "WebGL frame rendering failed");
    auto frame = std::make_shared<Frame>(c->texture); c->clearTarget();
    std::lock_guard lock(mutex);
    require(frames.size() < 3, "Unconsumed WebGL frame budget exceeded");
    const auto result = allocateToken(); frames.emplace(result, frame); return result;
  });
}
EXPORT int yw_drop(uint32_t token) { return boundary<int>(0, [&] { takeFrame(token); return 1; }); }
EXPORT int yw_close(uint32_t token) {
  return boundary<int>(0, [&] {
    auto context = get(token);
    { std::lock_guard lock(mutex); contexts.erase(token); }
    context.reset(); return 1;
  });
}
EXPORT uint32_t yw_live() { std::lock_guard lock(mutex); return uint32_t(contexts.size()) + liveFrames; }
}
