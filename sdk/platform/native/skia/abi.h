#pragma once
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
#include "include/core/SkCanvas.h"
#include "include/core/SkColorFilter.h"
#include "include/core/SkColorSpace.h"
#include "include/core/SkData.h"
#include "include/core/SkImageFilter.h"
#include "include/core/SkMaskFilter.h"
#include "include/core/SkPaint.h"
#include "include/core/SkPathBuilder.h"
#include "include/core/SkPathEffect.h"
#include "include/core/SkPicture.h"
#include "include/core/SkPictureRecorder.h"
#include "include/core/SkShader.h"
#include "include/core/SkStream.h"
#include "include/core/SkSurface.h"
#include "include/core/SkTypeface.h"
#include "include/docs/SkPDFDocument.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#include "modules/skparagraph/include/ParagraphBuilder.h"
#include "modules/skparagraph/include/TypefaceFontProvider.h"
#include <array>
#include <cmath>
#include <cstdio>
#include <limits>
#include <memory>
#include <pthread.h>
#ifndef __APPLE__
#include <sys/syscall.h>
#include <unistd.h>
#endif
#include <stdexcept>
#include <unordered_map>
#include <vector>
#include <atomic>
namespace yore::skia {
using namespace ::skia::textlayout;
extern thread_local std::array<char, 512> error;
inline void require(bool ok, const char *message) {
  if (!ok)
    throw std::runtime_error(message);
}
inline void mainThread() {
#ifdef __APPLE__
  const bool main = pthread_main_np() != 0;
#else
  const bool main = syscall(SYS_gettid) == getpid();
#endif
  require(main, "Skia/SDL handle requires OS main thread");
}
template <class R, class F> R boundary(R failed, F fn) noexcept {
  try {
    error[0] = 0;
    return fn();
  } catch (const std::exception &e) {
    snprintf(error.data(), error.size(), "%s", e.what());
  } catch (...) {
    snprintf(error.data(), error.size(), "native exception");
  }
  return failed;
}
// Windowing APIs retain their OS-main-thread requirement. Raster drawing,
// paragraphs and their resources belong to whichever thread created them.
template <class R, class F> R mainBoundary(R failed, F fn) noexcept {
  return boundary<R>(failed, [&] { mainThread(); return fn(); });
}
struct Object {
  virtual void validateRelease() {}
  virtual ~Object() = default;
};
extern std::atomic<uint32_t> liveHandles;
extern std::atomic<uint32_t> nextHandle;
// A script worker may exit without running JavaScript finally blocks. The
// native thread owns these references; TLS destruction retires them on its
// actual exit. Objects may retain other objects, but never another thread's
// registry. The global counter is diagnostic only, not a resource owner.
class ThreadHandles {
  using Entries = std::unordered_map<uint32_t, std::shared_ptr<Object>>;
  Entries entries;
public:
  ThreadHandles() = default;
  ThreadHandles(const ThreadHandles &) = delete;
  ThreadHandles &operator=(const ThreadHandles &) = delete;
  auto begin() { return entries.begin(); }
  auto end() { return entries.end(); }
  auto find(uint32_t h) { return entries.find(h); }
  size_t size() const { return entries.size(); }
  void emplace(uint32_t h, std::shared_ptr<Object> object) {
    auto count = liveHandles.load(std::memory_order_relaxed);
    do {
      require(count < 100000, "native handle budget exceeded");
    } while (!liveHandles.compare_exchange_weak(count, count + 1, std::memory_order_relaxed));
    try {
      require(entries.emplace(h, std::move(object)).second, "duplicate native handle");
    } catch (...) {
      liveHandles.fetch_sub(1, std::memory_order_relaxed);
      throw;
    }
  }
  void erase(Entries::iterator it) {
    entries.erase(it);
    liveHandles.fetch_sub(1, std::memory_order_relaxed);
  }
  size_t erase(uint32_t h) {
    const auto count = entries.erase(h);
    liveHandles.fetch_sub(uint32_t(count), std::memory_order_relaxed);
    return count;
  }
  ~ThreadHandles() {
    const auto count = entries.size();
    entries.clear();
    liveHandles.fetch_sub(uint32_t(count), std::memory_order_release);
  }
};
extern thread_local ThreadHandles handles;
template <class T> std::shared_ptr<T> get(uint32_t h) {
  auto it = handles.find(h);
  require(it != handles.end(), "stale or foreign-thread handle");
  auto p = std::dynamic_pointer_cast<T>(it->second);
  require(bool(p), "wrong handle type");
  return p;
}
template <class T> uint32_t put(std::shared_ptr<T> p) {
  auto h = nextHandle.load(std::memory_order_relaxed);
  do {
    require(h != 0, "handle space exhausted");
  } while (!nextHandle.compare_exchange_weak(h, h == UINT32_MAX ? 0 : h + 1, std::memory_order_relaxed));
  handles.emplace(h, std::move(p));
  return h;
}
struct Surface;
struct Host : Object {
  virtual GrDirectContext *gpu() = 0;
  virtual uint64_t gpuDeviceId() = 0;
  virtual void flush(SkSurface *surface) = 0;
  virtual ~Host() = default;
};
struct Surface : Object {
  std::shared_ptr<Host> host;
  sk_sp<SkSurface> surface;
  bool frame = false, ended = false, presented = false;
  virtual void end() {
    if (ended)
      return;
    ended = true;
    surface.reset();
  }
  virtual ~Surface() { end(); }
  SkCanvas *canvas() {
    require(!ended && !presented && bool(surface),
            "released or submitted surface");
    return surface->getCanvas();
  }
};
// CanvasKit's PictureRecorder. Its canvas is valid from begin to finish only:
// SkPictureRecorder owns that SkCanvas and invalidates it at finish, so each
// recording canvas handle carries the generation it was begun in.
struct Recorder : Object {
  // For a PDF: its paragraphs carry their characters (ys_recorder_keep_text).
  bool keepsText = false;
  SkPictureRecorder recorder;
  SkCanvas *active = nullptr;
  uint64_t generation = 0;
};
// An SkPicture drawn by drawPicture. It keeps what it references alive by
// Skia's own refcounts (images, typefaces, shaders). A GPU image in it holds
// its GrDirectContext, so deleting the picture after its host closed is
// memory-safe: the host abandons its context (releaseResourcesAndAbandonContext).
struct Picture : Object {
  sk_sp<SkPicture> picture;
};
// A PDF being written: text as text in subset fonts, shapes as shapes. A
// page's canvas is valid until the page ends, by generation as a recording's.
struct PdfFile : Object {
  SkDynamicMemoryWStream stream; // outlives the document, which writes to it
  sk_sp<SkDocument> document;
  SkCanvas *active = nullptr;
  uint64_t generation = 0;
};
// A canvas over a surface (owner), an open recording (recorder) or an open
// page (pdf).
struct Canvas : Object {
  std::shared_ptr<Surface> owner;
  std::shared_ptr<Recorder> recorder;
  std::shared_ptr<PdfFile> pdf;
  uint64_t generation = 0;
  SkCanvas *target() const {
    if (owner)
      return owner->canvas();
    if (pdf) {
      require(pdf->active && pdf->generation == generation, "page finished");
      return pdf->active;
    }
    require(recorder && recorder->active && recorder->generation == generation,
            "recording finished");
    return recorder->active;
  }
  bool keepsText() const { return pdf || (recorder && recorder->keepsText); }
};
struct Paint : Object {
  SkPaint paint;
  std::array<std::shared_ptr<Object>, 5> attachments;
};
struct Path : Object {
  SkPath path;
};
struct PathBuilder : Object {
  SkPathBuilder builder;
};
struct Style : Object {
  TextStyle style;
};
template <class T> struct Ref : Object {
  sk_sp<T> value;
  std::vector<std::shared_ptr<Object>> owners;
};
struct Bytes : Object {
  sk_sp<SkData> data;
};
struct Image : Object {
  std::shared_ptr<Host> host;
  sk_sp<SkImage> image;
};
struct Fonts : Object {
  bool systemFallback = false;
  sk_sp<TypefaceFontProvider> provider = sk_make_sp<TypefaceFontProvider>();
  sk_sp<FontCollection> collection = sk_make_sp<FontCollection>();
  Fonts() {
    collection->setAssetFontManager(provider);
    collection->disableFontFallback();
  }
};
sk_sp<FontCollection> isolatedFonts(const Fonts &fonts);
struct Builder : Object {
  std::unique_ptr<ParagraphBuilder> builder;
  std::shared_ptr<Fonts> fonts;
  bool pristine = true, isolated = false;
  ParagraphBuilder &active() {
    require(bool(builder), "paragraph builder was transferred to a layout job");
    return *builder;
  }
};
struct Text : Object {
  std::unique_ptr<Paragraph> paragraph;
};
inline SkCanvas *canvas(uint32_t h) { return get<Canvas>(h)->target(); }
inline SkImageInfo rgba(int w, int h) {
  require(w > 0 && h > 0 && w <= 16384 && h <= 16384, "invalid dimensions");
  return SkImageInfo::Make(w, h, kRGBA_8888_SkColorType, kUnpremul_SkAlphaType,
                           SkColorSpace::MakeSRGB());
}
inline void span(const void *data, size_t length, int w, int h, size_t stride) {
  require(data && w > 0 && h > 0, "invalid pixel span");
  require(stride >= size_t(w) * 4, "invalid row stride");
  require(size_t(h - 1) <=
              (std::numeric_limits<size_t>::max() - size_t(w) * 4) / stride,
          "pixel span overflow");
  require(length >= size_t(h - 1) * stride + size_t(w) * 4, "short pixel span");
}
} // namespace yore::skia
#define YORE_EXPORT extern "C" __attribute__((visibility("default")))
#else
#define YORE_EXPORT extern
#endif

#ifdef __cplusplus
#define YORE_NOEXCEPT noexcept
#else
#define YORE_NOEXCEPT
#endif
YORE_EXPORT const char *ys_error(void) YORE_NOEXCEPT;
YORE_EXPORT int ys_color_named(const char *name, uint8_t *rgba, size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_version(void) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_live(void) YORE_NOEXCEPT;
YORE_EXPORT int ys_release(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_surface_raster(int w, int h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_surface_gpu(uint32_t h, int w, int ht) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_surface_canvas(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_surface_snapshot(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_pixels_write(uint32_t h, const uint8_t *data, size_t length,
                                int w, int ht, size_t stride) YORE_NOEXCEPT;
YORE_EXPORT int ys_pixels_read(uint32_t h, uint8_t *data, size_t length, int w,
                               int ht, size_t stride) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_paint_create(void) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_alpha(uint32_t h, float alpha) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_color(uint32_t h, float r, float g, float b,
                               float a) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_clear(uint32_t h, float r, float g, float b,
                                float a) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_circle(uint32_t h, float x, float y, float radius,
                                 uint32_t p) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_image(uint32_t h, uint32_t image, float x,
                                float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_text(uint32_t h, const uint8_t *text,
                                size_t length) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_builder_build(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_async_prepare(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_builder_layout_job(uint32_t h, float width, int mode) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_job_ready(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_paragraph_job_take(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_layout(uint32_t h, float width, double *out,
                                    size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_paint(uint32_t h, uint32_t c, float x,
                                   float y) YORE_NOEXCEPT;
YORE_EXPORT double ys_surface_width(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT double ys_surface_height(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_surface_gpu_backed(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_surface_flush(uint32_t h) YORE_NOEXCEPT;
/* alpha: 3 Unpremul (documents), 2 Premul (yore.skia.damageVerify's scratch
   comparisons). */
YORE_EXPORT int ys_canvas_read(uint32_t h, int x, int y, int w, int ht,
                               uint8_t *pixels, size_t length,
                               int alpha) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_write(uint32_t h, int x, int y, int w, int ht,
                                const uint8_t *pixels,
                                size_t length) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_get_color(uint32_t h, float *values,
                                   size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_antialias(uint32_t h, int v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_style(uint32_t h, int v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_stroke_width(uint32_t h, float v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_stroke_miter(uint32_t h, float v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_cap(uint32_t h, int v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_join(uint32_t h, int v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_shader(uint32_t h, uint32_t v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_color_filter(uint32_t h, uint32_t v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_image_filter(uint32_t h, uint32_t v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_mask_filter(uint32_t h, uint32_t v) YORE_NOEXCEPT;
YORE_EXPORT int ys_paint_path_effect(uint32_t h, uint32_t v) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_save(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_restore(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_save_layer(uint32_t h, uint32_t p,
                                     const float *bounds, size_t n,
                                     uint32_t backdrop, uint32_t flags,
                                     int tile) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_translate(uint32_t h, float x, float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_scale(uint32_t h, float x, float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_rotate(uint32_t h, float angle, float x,
                                 float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_concat(uint32_t h, const float *p,
                                 size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_rect(uint32_t h, const float *p, size_t n,
                               uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_oval(uint32_t h, const float *p, size_t n,
                               uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_rrect(uint32_t h, const float *p, size_t n,
                                uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_drrect(uint32_t h, const float *o, size_t on,
                                 const float *i, size_t in,
                                 uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_line(uint32_t h, float x, float y, float x2, float y2,
                               uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_path(uint32_t h, uint32_t path,
                               uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_clip_rect(uint32_t h, const float *p, size_t n, int op,
                             int aa) YORE_NOEXCEPT;
YORE_EXPORT int ys_clip_rrect(uint32_t h, const float *p, size_t n, int op,
                              int aa) YORE_NOEXCEPT;
YORE_EXPORT int ys_clip_path(uint32_t h, uint32_t p, int op,
                             int aa) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_path_svg(const char *svg) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_fill(uint32_t h, int type) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_path_builder(void) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_move(uint32_t h, float x, float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_line(uint32_t h, float x, float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_close(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_path_detach(uint32_t h) YORE_NOEXCEPT;
/* Many path verbs in one call (CanvasKit's addVerbsPointsWeights): SkPath
   verb codes 0-5, two floats a point, one weight a conic. */
YORE_EXPORT int ys_path_add_verbs(uint32_t h, const uint8_t *verbs,
                                  size_t verb_bytes, const float *points,
                                  size_t point_bytes, const float *weights,
                                  size_t weight_bytes) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_luma(void) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_matrix(const float *p, size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_blend(const float *p, size_t n,
                                     int mode) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_compose(uint32_t outer,
                                       uint32_t inner) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_blur(float sx, float sy, int tile,
                                    uint32_t input) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_filter_shadow(float x, float y, float sx, float sy,
                                      const float *p, size_t n,
                                      uint32_t input) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_mask_blur(int style, float sigma,
                                  int respect) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_dash(const float *p, size_t n,
                             float phase) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_gradient_linear(const float *xy, size_t xyn,
                                        const float *colors, size_t cn,
                                        const float *positions, size_t pn,
                                        int mode, const float *transform,
                                        size_t tn, int flags) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_gradient_radial(float x, float y, float radius,
                                        const float *colors, size_t cn,
                                        const float *positions, size_t pn,
                                        int mode, const float *transform,
                                        size_t tn, int flags) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_image_decode(const uint8_t *bytes,
                                     size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_image_pixels(int w, int h, const uint8_t *bytes,
                                     size_t n, size_t stride) YORE_NOEXCEPT;
YORE_EXPORT double ys_image_width(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT double ys_image_height(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_image_png(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT double ys_bytes_size(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_bytes_copy(uint32_t h, uint8_t *bytes,
                              size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_image_shader(uint32_t h, int tx, int ty, int filter,
                                     int mip, const float *transform,
                                     size_t tn) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_draw_image(uint32_t h, uint32_t image, float x,
                                     float y, uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_image_rect(uint32_t h, uint32_t image,
                                     const float *source, size_t sn,
                                     const float *dest, size_t dn, int filter,
                                     int mip, uint32_t paint) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_text_style(const double *v, size_t vn,
                                   const uint8_t *names, size_t nn,
                                   const double *variations,
                                   size_t an) YORE_NOEXCEPT;
YORE_EXPORT int ys_font_metrics(uint32_t fonts, const char *family, double size, double weight, double slant, float *out, size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_fonts_create(void) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_fonts_create_system(void) YORE_NOEXCEPT;
YORE_EXPORT int ys_fonts_register(uint32_t h, const uint8_t *bytes, size_t n,
                                  const char *family) YORE_NOEXCEPT;
YORE_EXPORT int ys_fonts_register_system(uint32_t h, const char *family,
                                         const char *alias) YORE_NOEXCEPT;
YORE_EXPORT int ys_fonts_count(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_builder_create(uint32_t fonts, uint32_t text,
                                       const double *v, size_t n,
                                       const uint8_t *names, size_t nn,
                                       const uint8_t *ellipsis,
                                       size_t en) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_push(uint32_t h, uint32_t style) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_push_paint(uint32_t h, uint32_t style, uint32_t foreground,
                                      uint32_t background) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_pop(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_builder_placeholder(uint32_t h, float width, float height,
                                       int alignment, int baseline,
                                       float offset) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_metrics(uint32_t h, double *v,
                                     size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_missing(uint32_t h, uint32_t *values,
                                     size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_glyph(uint32_t h, float x, float y,
                                 uint32_t *values, size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_glyph_info(uint32_t h, float x, float y,
                                      double *values, size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_paragraph_rects(uint32_t h, int placeholders, uint32_t start,
                                   uint32_t end, int heightStyle,
                                   int widthStyle, float *values,
                                   size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_surface_snapshot_rect(uint32_t h, const int32_t *bounds,
                                              size_t n) YORE_NOEXCEPT;
// flags, OR-ed (ffi.ts builds them):
//   1  the GPU-time instrument (YORE_SKIA_GPU_TIME=1)
//   2  force the persistent output texture on (YORE_METAL_OUTPUT_TEXTURE=1)
//   4  force it off, drawing straight into the drawable (YORE_METAL_OUTPUT_TEXTURE=0)
// With neither 2 nor 4 the host's build-time default decides (kOutputTextureDefault).
// failStage, for tests (0 in production): 1-3 fail creation at SDL, window and
// Metal initialization; 4 fails the first poll; 5 creates the host with its
// test hooks (ys_host_test) on.
YORE_EXPORT uint32_t ys_host_create(int w, int h, int failStage, int flags) YORE_NOEXCEPT;
/* An app with many windows (yore-native/src/skia/metal.rs MetalApp): SDL, the Metal device and the
   Skia context they share, and one event queue. failStage as ys_host_create's,
   applied to each window. flags: 1, the GPU-time instrument for every window
   (YORE_SKIA_GPU_TIME=1), as in ys_host_create's flags; each window chooses
   its output texture (ys_window_create). ys_host_create is a one-window
   app. */
YORE_EXPORT uint32_t ys_app_create(int failStage, int flags) YORE_NOEXCEPT;
YORE_EXPORT int ys_app_close(uint32_t app) YORE_NOEXCEPT;
/* Answers the quit requests (app event 37: the Dock's Quit, logout) waiting
   now: allow != 0 lets the quit go on, 0 cancels it (a logout stops).
   Returns how many were waiting. */
YORE_EXPORT int ys_app_reply_terminate(uint32_t app, int allow) YORE_NOEXCEPT;
/* The app's menu bar (yore-native/src/macos/menu_bar.rs) from a JSON description
   (sdk/platform/native/macos/menu-bar.ts). Choosing an item queues app event
   38 with its command id as the text; a key-down the menu bar takes is not
   also queued as a window's key. A many-window app's only. */
YORE_EXPORT int ys_app_set_menu(uint32_t app, const uint8_t *json, size_t bytes) YORE_NOEXCEPT;
/* Test-only, stage-5 apps (yore-native/src/skia/metal.rs): op 1 writes the main menu as JSON to
   out, 2 chooses the item at the JSON index path in `in`, 3 delivers the JSON
   key press in `in` as the system would. */
YORE_EXPORT int ys_app_menu_test(uint32_t app, int op, const uint8_t *in, size_t inBytes,
                                 uint8_t *out, size_t outBytes) YORE_NOEXCEPT;
/* out: dark, reducedMotion, active (frontmost). Drains SDL's queue too. */
YORE_EXPORT int ys_app_poll(uint32_t app, double *out, size_t bytes) YORE_NOEXCEPT;
/* Drains SDL's queue like ys_app_poll; returns how many events wait for
   ys_app_event (an idle run loop's check before running a turn). */
YORE_EXPORT int ys_app_pending(uint32_t app) YORE_NOEXCEPT;
/* The display's newest vsyncs from a passive display link on a thread of its
   own (yore-native/src/skia/native_loop.rs): (timestamp, targetTimestamp)
   pairs in ms on the CACurrentMediaTime clock, oldest first; returns how many
   pairs it wrote. The first call starts the link and returns 0; -1 when the
   link cannot start (ys_error says why). */
YORE_EXPORT int ys_loop_vsyncs(double *out, size_t bytes) YORE_NOEXCEPT;
/* Moves the presents recorded since the last call (any window's, while the
   vsync link runs) into out as (committed, shown) pairs, ms on the same clock,
   oldest first; returns how many pairs it wrote. shown is 0 for a frame that
   never reached the screen. */
YORE_EXPORT int ys_loop_presents(double *out, size_t bytes) YORE_NOEXCEPT;
/* CACurrentMediaTime in ms: the clock of the vsync and present rings. */
YORE_EXPORT double ys_loop_now(void) YORE_NOEXCEPT;
/* The idle wait (YORE_NATIVE_LOOP=appkit): the main thread sleeps in the main
   CFRunLoop until `fd` is readable (< 0: no descriptor), `timeout_ms` passes
   (< 0: none) or input JavaScript has not read waits for the app, reported
   once per input. Returns 1 for input, 0 otherwise, -1 off the main thread.
   JavaScript must not run during it. */
YORE_EXPORT int ys_loop_wait(int fd, double timeout_ms) YORE_NOEXCEPT;
/* Makes ys_loop_wait the runtime's main-thread idle wait through the
   runtime's us_loop_set_idle_wait_v2 hook (the calling thread's own loop);
   the runtime calls `wake` where JavaScript may run after a wait that ended
   for input. Returns 1, or 0 with the error set when the runtime has no hook
   of that version. A wait that fails gives the idle wait back to the
   runtime (the stats' `installed` turns 0). */
YORE_EXPORT int ys_loop_install(void (*wake)(void)) YORE_NOEXCEPT;
/* Gives the idle wait back to the runtime and removes the wait's run-loop
   source, observer and SDL event watch. Returns 1, or 0 with the error set. */
YORE_EXPORT int ys_loop_uninstall(void) YORE_NOEXCEPT;
/* The idle wait's counters as doubles: waits, ended by the descriptor, by the
   timeout, by input, wakes slept through, ms asleep, calls into JavaScript
   refused inside the wait, waits that ended before sleeping for input already
   queued, 1 while the runtime's idle wait is ys_loop_wait, display-link ticks
   received, and waits that ended for a tick. Returns how many it wrote. */
YORE_EXPORT int ys_loop_stats(double *out, size_t bytes) YORE_NOEXCEPT;
/* The newest tick of the windows' display links (ys_window_frame_rate) as
   doubles: its generation (it moves once per new vsync), its vsync and its
   target (ms, CACurrentMediaTime clock), and 1 while a window owes the frame
   of a held resize (no tick comes until it is drawn). The idle wait returns
   for each new generation once. Returns how many it wrote. */
YORE_EXPORT int ys_loop_frame(double *out, size_t bytes) YORE_NOEXCEPT;
/* The app's pointer cursor: SDL_SystemCursor `system` (-1 hides it) when
 * `bytes` is 0, else a width x height RGBA colour cursor with its hotspot.
 * Returns 1 once SDL shows it, -1 on failure. */
YORE_EXPORT int ys_app_cursor(uint32_t app, int system, const uint8_t *rgba, size_t bytes,
                              int width, int height, int hotX, int hotY) YORE_NOEXCEPT;
/* As ys_host_event, for the whole app: values[15] is the window's handle
   (0 for app-wide events: quit, gamepads, 35 a file the system opens with
   the app (text: its path), 36 a URL it opens (text: the URL), 37 a quit
   request to answer with ys_app_reply_terminate, 38 a menu bar item chosen (text:
   its command id)). Drains SDL's queue first when the
   app's is empty. */
YORE_EXPORT int ys_app_event(uint32_t app, double *out, size_t n, uint8_t *text,
                             size_t length) YORE_NOEXCEPT;
/* flags: 1 borderless, 2 resizable, 4 utility, 8 popup menu, 16 tooltip,
   32 hidden. A popup menu or tooltip is a child of `parent` at (offsetX,
   offsetY) in its points; any other window with a parent stays above it. The
   result is a host handle (ys_host_poll, ys_frame_acquire, ...). */
YORE_EXPORT uint32_t ys_window_create(uint32_t app, int w, int h, int flags, uint32_t parent,
                                      int offsetX, int offsetY) YORE_NOEXCEPT;
YORE_EXPORT int ys_window_destroy(uint32_t window) YORE_NOEXCEPT;
/* Test-only, stage-5 hosts: op 1 drops the next present's drawable, 2 fails the
   next acquire after its output handle, 3 abandons the Skia context, 4 reads
   the RGBA of (x, y) in the last presented drawable into out; 8 queues a
   native event for the window now and 9 from a main run-loop timer x ms
   later; 10 asks the window's first accessibility element for its frame
   from such a timer and 11 reads the answer (four doubles) into out (the
   idle wait's tests); the rest: yore-native/src/skia/metal.rs. */
YORE_EXPORT int ys_host_test(uint32_t h, int op, int x, int y, uint8_t *out,
                             size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_poll(uint32_t h, double *out,
                             size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_event(uint32_t h, double *out, size_t n, uint8_t *text,
                              size_t length) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_resize(uint32_t h, int w, int height) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_capture(uint32_t h, int capture) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_relative_mouse(uint32_t h, int enabled) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_close(uint32_t h) YORE_NOEXCEPT;
/* info: [buffer age 0|1, output surface handle or 0] (yore-native/src/skia/metal.rs). */
YORE_EXPORT uint32_t ys_frame_acquire(uint32_t h, uint32_t revision,
                                      int32_t *info, size_t bytes) YORE_NOEXCEPT;
/* rects: count x [left, top, right, bottom] device px; count -1 = full,
   0 = nothing changed (no present). 1 presented, 2 skipped (no drawable). */
YORE_EXPORT int ys_frame_present(uint32_t h, const int32_t *rects, size_t bytes,
                                 int32_t count) YORE_NOEXCEPT;

YORE_EXPORT uint32_t ys_canvas_surface(uint32_t h, int w, int height,
                                       int alpha) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_quad(uint32_t h, float x1, float y1, float x2,
                             float y2) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_cubic(uint32_t h, float x1, float y1, float x2,
                              float y2, float x, float y) YORE_NOEXCEPT;
YORE_EXPORT int ys_path_arc(uint32_t h, const float *oval, size_t n,
                            float start, float sweep, int move) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_gradient_sweep(float x, float y, const float *colors,
                                       size_t cn, const float *positions,
                                       size_t pn, int mode,
                                       const float *transform, size_t tn,
                                       int flags, float start,
                                       float end) YORE_NOEXCEPT;

YORE_EXPORT uint32_t ys_host_clipboard_read(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_clipboard_write(uint32_t h, const uint8_t *text,
                                        size_t n) YORE_NOEXCEPT;
/* The clipboard's HTML (text/html), or 0 when it holds none. */
YORE_EXPORT uint32_t ys_host_clipboard_read_png(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_camera_open(int idealWidth, int idealHeight) YORE_NOEXCEPT;
YORE_EXPORT int ys_camera_state(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_camera_frame(uint32_t h, double *info, size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_camera_segment(uint32_t h, int on) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_camera_mask(uint32_t h, double *info, size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_clipboard_write_png(uint32_t h, const uint8_t *bytes, size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_host_clipboard_read_html(uint32_t h) YORE_NOEXCEPT;
/* Offer the same content as plain text and HTML, both NUL-terminated. */
YORE_EXPORT int ys_host_clipboard_write_rich(uint32_t h, const uint8_t *text,
                                             size_t n, const uint8_t *html,
                                             size_t m) YORE_NOEXCEPT;
/* NUL-terminated text, with a password manager's hint that nobody keeps it. */
YORE_EXPORT int ys_host_clipboard_write_secret(uint32_t h, const uint8_t *text,
                                               size_t n) YORE_NOEXCEPT;
/* Takes that text off the clipboard, unless something else was copied since. */
YORE_EXPORT int ys_host_clipboard_forget_secret(uint32_t h) YORE_NOEXCEPT;
/* 1 while the clipboard's content, whoever copied it, has that hint. */
YORE_EXPORT int ys_host_clipboard_holds_secret(uint32_t h) YORE_NOEXCEPT;

/* out: window number, left, top (screen points), title byte length; the
   OS window's title goes to `title` when it fits. */
YORE_EXPORT int ys_host_window_info(uint32_t h, double *out, size_t n, uint8_t *title,
                                    size_t titleBytes) YORE_NOEXCEPT;
/* rects: count x [x, y, width, height] window points; kinds: count int32
   SDL_HitTestResult values (0 normal, 1 drag, 2-9 resize top-left clockwise
   to left). First match wins; none clears. */
YORE_EXPORT int ys_window_set_hit_regions(uint32_t w, const float *rects, size_t rectBytes,
                                          const int32_t *kinds, size_t kindBytes) YORE_NOEXCEPT;
/* op: 0 minimize, 1 maximize, 2 restore, 3 raise, 4 show, 5 hide, 6 focus,
   7 full screen, 8 no full screen. */
YORE_EXPORT int ys_window_op(uint32_t w, int op) YORE_NOEXCEPT;
/* The window's display link: level 0 pauses it, 1 runs it at the screen's
   fastest rate. The first call makes it. Returns 1, or 0 when the window can
   have no link (before macOS 14, or one already closed natively). */
YORE_EXPORT int ys_window_frame_rate(uint32_t w, int level) YORE_NOEXCEPT;
/* The window's own display-link tick and frame as doubles: the vsync its link
   last ticked for and the target a frame drawn now is shown at (ms,
   CACurrentMediaTime clock; zeros before its first tick or with no link), when
   its newest frame was committed (ms; 0 before the first), and 1 while it owes
   the frame of a held resize. Windows on different screens tick for vsyncs of
   their own. Returns how many it wrote. */
YORE_EXPORT int ys_window_frame(uint32_t w, double *out, size_t bytes) YORE_NOEXCEPT;
/* Screen points, top-left origin. */
YORE_EXPORT int ys_window_set_rect(uint32_t w, int x, int y, int width, int height) YORE_NOEXCEPT;
YORE_EXPORT int ys_window_animate_rect(uint32_t w, int x, int y, int width, int height) YORE_NOEXCEPT;
/* out: x, y, width, height (screen points). */
YORE_EXPORT int ys_window_rect(uint32_t w, double *out, size_t bytes) YORE_NOEXCEPT;
/* out: display bounds x, y, w, h; usable bounds x, y, w, h; window scale. */
YORE_EXPORT int ys_window_display(uint32_t w, double *out, size_t bytes) YORE_NOEXCEPT;
YORE_EXPORT int ys_window_set_title(uint32_t w, const uint8_t *title, size_t bytes) YORE_NOEXCEPT;
/* parent 0: none. modal needs a parent. */
YORE_EXPORT int ys_window_set_parent(uint32_t w, uint32_t parent, int modal) YORE_NOEXCEPT;

YORE_EXPORT uint32_t ys_effect_program(const char *vertex, const char *fragment) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_effect_buffer(uint32_t canvas, const float *vertices, size_t n) YORE_NOEXCEPT;
YORE_EXPORT int ys_effect_draw(uint32_t canvas, uint32_t program, uint32_t buffer,
                                const float *parameters, size_t n, uint32_t image,
                                uint32_t noise, int additive) YORE_NOEXCEPT;

YORE_EXPORT int ys_host_text_input_active(uint32_t h) YORE_NOEXCEPT;
/* `enabled` is 0 to stop text input, or a traits word to start it: bit 0
 * set, bit 1 autocorrect off, bits 2-3 capitalization (0 sentences, 1 none,
 * 2 words, 3 characters), bit 4 a hidden password. A plain 1 is prose (the
 * OS defaults). A changed word restarts an active input with the new traits.
 * `packTextEntry` in renderer/text-entry.ts packs it. */
YORE_EXPORT int ys_host_text_input(uint32_t h, int enabled, const double *rect, size_t n) YORE_NOEXCEPT;

YORE_EXPORT int ys_host_text_accessibility(uint32_t h, const uint8_t *json, size_t count) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_accessibility_tree(uint32_t h, const uint8_t *json, size_t count) YORE_NOEXCEPT;
/* Whether anything reads the window's tree: 0 while nothing does, else a
   number that is another one each time a reader begins, who has seen none of
   it. Where the system does not say (macOS) it is 1. */
YORE_EXPORT int ys_host_accessibility_wanted(uint32_t h) YORE_NOEXCEPT;
typedef int (*YoreAccessibleFrame)(double root, double widget, double *out);
YORE_EXPORT int ys_host_accessibility_frames(uint32_t h, YoreAccessibleFrame query) YORE_NOEXCEPT;
typedef int (*YoreTextGeometry)(double kind, double token, double revision, double first, double second, double *result);
YORE_EXPORT int ys_host_text_geometry(uint32_t h, YoreTextGeometry query) YORE_NOEXCEPT;
/* Context-bearing equivalents for runtimes that share one code trampoline
   between retained closures. Each window owns its callback/context pair.
   Replacing/clearing a query or closing the host retires the previous pair
   synchronously; the caller may then release that closure's registration. */
typedef int (*YoreAccessibleFrameContext)(double root, double widget, double *out, void *context);
typedef int (*YoreTextGeometryContext)(double kind, double token, double revision, double first, double second, double *result, void *context);
YORE_EXPORT int ys_host_accessibility_frames_context(uint32_t h, YoreAccessibleFrameContext query, void *context) YORE_NOEXCEPT;
YORE_EXPORT int ys_host_text_geometry_context(uint32_t h, YoreTextGeometryContext query, void *context) YORE_NOEXCEPT;


YORE_EXPORT int ys_paragraph_lines(uint32_t h, double *values, size_t bytes) YORE_NOEXCEPT;

/* CanvasKit's PictureRecorder/SkPicture. begin returns a canvas handle valid
   until finish; finish returns a picture handle (release with ys_release). */
YORE_EXPORT uint32_t ys_recorder_create(void) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_recorder_begin(uint32_t h, const float *bounds,
                                       size_t n) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_recorder_finish(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_recorder_keep_text(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_pdf_create(const char *title) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_pdf_page(uint32_t h, float width,
                                 float height) YORE_NOEXCEPT;
YORE_EXPORT int ys_pdf_link(uint32_t h, const float *bounds, size_t n,
                            const char *url) YORE_NOEXCEPT;
YORE_EXPORT int ys_pdf_end_page(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT uint32_t ys_pdf_finish(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT double ys_picture_bytes(uint32_t h) YORE_NOEXCEPT;
YORE_EXPORT int ys_canvas_picture(uint32_t h, uint32_t picture) YORE_NOEXCEPT;
/* The canvas's total matrix, 9 floats row-major (CanvasKit's getTotalMatrix). */
YORE_EXPORT int ys_canvas_matrix(uint32_t h, float *values,
                                 size_t n) YORE_NOEXCEPT;
