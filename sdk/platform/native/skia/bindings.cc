#include "include/pathops/SkPathOps.h"
#include "include/effects/SkCornerPathEffect.h"
#include "abi.h"
#include "include/utils/SkParse.h"
#include <cstring>
#include "include/core/SkFontMgr.h"
#include "include/core/SkMesh.h"
#include "include/core/SkBlender.h"
#include "include/gpu/GpuTypes.h"
#include "include/gpu/ganesh/GrBackendSemaphore.h"
#include "include/gpu/ganesh/GrBackendSurface.h"
#include "include/gpu/ganesh/SkImageGanesh.h"
#include "include/gpu/ganesh/SkMeshGanesh.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
#ifdef __APPLE__
#include "include/gpu/ganesh/mtl/GrMtlBackendContext.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSemaphore.h"
#include "include/gpu/ganesh/mtl/GrMtlBackendSurface.h"
#include "include/gpu/ganesh/mtl/GrMtlDirectContext.h"
#include "include/ports/SkFontMgr_mac_ct.h"
#else
#include "include/gpu/ganesh/gl/GrGLBackendSurface.h"
#include "include/gpu/ganesh/gl/GrGLDirectContext.h"
#include "include/gpu/ganesh/gl/GrGLInterface.h"
#include "include/gpu/ganesh/gl/GrGLTypes.h"
#include "include/gpu/ganesh/gl/egl/GrGLMakeEGLInterface.h"
#include "include/ports/SkFontMgr_fontconfig.h"
#include "include/ports/SkFontScanner_FreeType.h"
#endif
#include "include/ports/SkFontMgr_empty.h"
#include "modules/skunicode/include/SkUnicode_icu.h"
using namespace yore::skia;
namespace yore::skia {
thread_local std::array<char, 512> error{};
thread_local ThreadHandles handles;
std::atomic<uint32_t> nextHandle{1};
std::atomic<uint32_t> liveHandles{0};
} // namespace yore::skia
YORE_EXPORT const char *ys_error() noexcept { return error.data(); }
YORE_EXPORT uint32_t ys_version() noexcept { return 1; }
YORE_EXPORT uint32_t ys_live() noexcept {
  return boundary<uint32_t>(UINT32_MAX,
                            [] { return liveHandles.load(std::memory_order_acquire); });
}
YORE_EXPORT int ys_release(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto it = handles.find(h);
    if (it == handles.end())
      return 0;
    require(!std::dynamic_pointer_cast<Host>(it->second),
            "use host_close for host");
    it->second->validateRelease();
    if (auto s = std::dynamic_pointer_cast<Surface>(it->second); s && s->frame)
      s->end();
    handles.erase(it);
    return 1;
  });
}
YORE_EXPORT uint32_t ys_surface_raster(int w, int h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto s = std::make_shared<Surface>();
    s->surface = SkSurfaces::Raster(rgba(w, h));
    require(bool(s->surface), "raster allocation failed");
    return put(s);
  });
}
YORE_EXPORT uint32_t ys_surface_gpu(uint32_t h, int w, int ht) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    auto s = std::make_shared<Surface>();
    s->host = get<Host>(h);
    auto info = rgba(w, ht).makeAlphaType(kPremul_SkAlphaType);
    s->surface =
        SkSurfaces::RenderTarget(s->host->gpu(), skgpu::Budgeted::kYes, info);
    require(bool(s->surface), "GPU allocation failed");
    return put(s);
  });
}
YORE_EXPORT uint32_t ys_surface_canvas(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto c = std::make_shared<Canvas>();
    c->owner = get<Surface>(h);
    c->owner->canvas();
    return put(c);
  });
}
YORE_EXPORT uint32_t ys_surface_snapshot(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto s = get<Surface>(h);
    s->canvas();
    auto image = std::make_shared<Image>();
    image->host = s->host;
    image->image = s->surface->makeImageSnapshot();
    require(bool(image->image), "snapshot failed");
    return put(image);
  });
}
YORE_EXPORT int ys_pixels_write(uint32_t h, const uint8_t *data, size_t length,
                                int w, int ht, size_t stride) noexcept {
  return boundary<int>(-1, [&] {
    span(data, length, w, ht, stride);
    auto s = get<Surface>(h);
    s->canvas();
    require(!s->host, "exact document write requires Unpremul raster surface");
    require(s->surface->width() == w && s->surface->height() == ht,
            "pixel dimensions differ");
    s->surface->writePixels(SkPixmap(rgba(w, ht), data, stride), 0, 0);
    return 1;
  });
}
YORE_EXPORT int ys_pixels_read(uint32_t h, uint8_t *data, size_t length, int w,
                               int ht, size_t stride) noexcept {
  return boundary<int>(-1, [&] {
    span(data, length, w, ht, stride);
    auto s = get<Surface>(h);
    s->canvas();
    require(!s->host, "proof forbids GPU readback");
    require(s->surface->readPixels(rgba(w, ht), data, stride, 0, 0),
            "read failed");
    return 1;
  });
}
YORE_EXPORT uint32_t ys_paint_create() noexcept {
  return boundary<uint32_t>(0, [] { return put(std::make_shared<Paint>()); });
}
YORE_EXPORT int ys_paint_alpha(uint32_t h, float alpha) noexcept {
  return boundary<int>(-1, [&] {
    require(std::isfinite(alpha) && alpha >= 0 && alpha <= 1, "invalid alpha");
    get<Paint>(h)->paint.setAlphaf(alpha);
    return 1;
  });
}
YORE_EXPORT int ys_paint_color(uint32_t h, float r, float g, float b,
                               float a) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setColor4f({r, g, b, a}, SkColorSpace::MakeSRGB().get());
    return 1;
  });
}
YORE_EXPORT int ys_canvas_clear(uint32_t h, float r, float g, float b,
                                float a) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->clear(SkColor4f{r, g, b, a});
    return 1;
  });
}
YORE_EXPORT int ys_canvas_circle(uint32_t h, float x, float y, float radius,
                                 uint32_t p) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawCircle(x, y, radius, get<Paint>(p)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_image(uint32_t h, uint32_t image, float x,
                                float y) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawImage(get<Image>(image)->image, x, y);
    return 1;
  });
}
YORE_EXPORT int ys_builder_text(uint32_t h, const uint8_t *text,
                                size_t length) noexcept {
  return boundary<int>(-1, [&] {
    require(text || !length, "invalid text span");
    auto b = get<Builder>(h);
    b->pristine = false;
    b->active().addText(reinterpret_cast<const char *>(text),
                                      length);
    return 1;
  });
}
YORE_EXPORT uint32_t ys_builder_build(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto p = std::make_shared<Text>();
    auto b = get<Builder>(h);
    b->pristine = false;
    p->paragraph = b->active().Build();
    require(bool(p->paragraph), "paragraph build failed");
    return put(p);
  });
}
YORE_EXPORT int ys_paragraph_layout(uint32_t h, float width, double *out,
                                    size_t bytes) noexcept {
  return boundary<int>(-1, [&] {
    require(bytes >= 5 * sizeof(double), "short paragraph result");
    auto &p = get<Text>(h)->paragraph;
    p->layout(width);
    out[0] = p->getHeight();
    out[1] = p->getAlphabeticBaseline();
    out[2] = p->getLongestLine();
    out[3] = p->unresolvedCodepoints().size();
    out[4] = p->getRectsForRange(0, 4, RectHeightStyle::kTight,
                                 RectWidthStyle::kTight)
                 .size();
    return 1;
  });
}
#include "include/core/SkBlurTypes.h"
#include "include/core/SkTextBlob.h"
#include "modules/skparagraph/include/ParagraphPainter.h"
#include "modules/skparagraph/src/ParagraphImpl.h"
#include "pixel-letters.h"
#include <algorithm>
#include <map>
#include <span>
namespace {
/** Paints a paragraph with each glyph's characters beside it, which
 *  Paragraph::paint leaves out: a PDF can then say what a ligature, a joined
 *  letter or an alternate shape reads as. */
class TextKeepingPainter final : public ParagraphPainter {
public:
  TextKeepingPainter(SkCanvas *canvas, Paragraph &paragraph)
      : canvas(canvas), text(static_cast<ParagraphImpl &>(paragraph).text()) {
    // The visitor walks the very blobs that paint() draws: a run's glyphs
    // are at one address in both.
    paragraph.visit([&](int, const Paragraph::VisitorInfo *run) {
      if (!run || !run->count)
        return;
      std::vector<uint32_t> at(run->utf8Starts, run->utf8Starts + run->count);
      starts.insert(starts.end(), at.begin(), at.end());
      // Past a left-to-right run's last glyph is where its text ends.
      starts.push_back(run->utf8Starts[run->count]);
      clusters.emplace(run->glyphs, std::move(at));
    });
    starts.push_back(uint32_t(text.size()));
    std::sort(starts.begin(), starts.end());
  }
  void drawTextBlob(const sk_sp<SkTextBlob> &blob, SkScalar x, SkScalar y,
                    const SkPaintOrID &paint) override {
    // A line with nothing in it (the last of a text that ends in a line
    // break) has no blob.
    if (!blob)
      return;
    const auto &ink = std::get<SkPaint>(paint);
    SkTextBlob::Iter runs(*blob);
    SkTextBlob::Iter::ExperimentalRun run;
    while (runs.experimentalNext(&run)) {
      const size_t count = size_t(run.count);
      const SkSpan<const SkGlyphID> glyphs(run.glyphs, count);
      const SkSpan<const SkPoint> positions(run.positions, count);
      const auto found = clusters.find(run.glyphs);
      const auto [from, to] = found == clusters.end()
                                  ? std::pair{0u, 0u}
                                  : range(found->second);
      if (from >= to || to > text.size()) {
        canvas->drawGlyphs(glyphs, positions, {x, y}, run.font, ink);
        continue;
      }
      std::vector<uint32_t> own = found->second;
      for (auto &at : own)
        at -= from;
      canvas->drawGlyphs(glyphs, positions, own,
                         SkSpan<const char>(text.data() + from, to - from),
                         {x, y}, run.font, ink);
    }
  }
  void drawTextShadow(const sk_sp<SkTextBlob> &blob, SkScalar x, SkScalar y,
                      SkColor color, SkScalar blur) override {
    if (!blob)
      return;
    SkPaint paint;
    paint.setColor(color);
    paint.setAntiAlias(true);
    if (blur != 0)
      paint.setMaskFilter(
          SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, blur, false));
    // As shapes: a shadow is not read a second time.
    const SkPath shape = Paragraph::GetPath(blob.get());
    if (shape.isEmpty())
      canvas->drawTextBlob(blob, x, y, paint);
    else
      canvas->drawPath(shape.makeOffset(x, y), paint);
  }
  void drawRect(const SkRect &rect, const SkPaintOrID &paint) override {
    canvas->drawRect(rect, std::get<SkPaint>(paint));
  }
  void drawFilledRect(const SkRect &rect,
                      const DecorationStyle &style) override {
    SkPaint paint(style.skPaint());
    paint.setStroke(false);
    canvas->drawRect(rect, paint);
  }
  void drawPath(const SkPath &path, const DecorationStyle &style) override {
    canvas->drawPath(path, style.skPaint());
  }
  void drawLine(SkScalar x0, SkScalar y0, SkScalar x1, SkScalar y1,
                const DecorationStyle &style) override {
    canvas->drawLine(x0, y0, x1, y1, style.skPaint());
  }
  void clipRect(const SkRect &rect) override { canvas->clipRect(rect); }
  void translate(SkScalar dx, SkScalar dy) override {
    canvas->translate(dx, dy);
  }
  void save() override { canvas->save(); }
  void restore() override { canvas->restore(); }

private:
  /** The bytes a run's glyphs stand for: its last cluster ends where the
   *  next one of the paragraph starts. */
  std::pair<uint32_t, uint32_t>
  range(const std::vector<uint32_t> &run) const {
    const auto [first, last] = std::minmax_element(run.begin(), run.end());
    const auto end = std::upper_bound(starts.begin(), starts.end(), *last);
    return {*first, end == starts.end() ? *first : *end};
  }
  SkCanvas *canvas;
  SkSpan<const char> text;
  std::map<const SkGlyphID *, std::vector<uint32_t>> clusters;
  std::vector<uint32_t> starts;
};
} // namespace
YORE_EXPORT int ys_paragraph_paint(uint32_t h, uint32_t c, float x,
                                   float y) noexcept {
  return boundary<int>(-1, [&] {
    auto &paragraph = *get<Text>(h)->paragraph;
    if (get<Canvas>(c)->keepsText()) {
      TextKeepingPainter painter(canvas(c), paragraph);
      paragraph.paint(&painter, x, y);
    } else if (const float scale = PixelLetters::scale(*canvas(c))) {
      PixelLettersPainter painter(canvas(c), paragraph, scale);
      paragraph.paint(&painter, x, y);
    } else
      paragraph.paint(canvas(c), x, y);
    return 1;
  });
}

#include "include/codec/SkCodec.h"
#include "include/core/SkAnnotation.h"
#include "include/core/SkFontArguments.h"
#include "include/core/SkMatrix.h"
#include "include/core/SkStream.h"
#include "include/effects/SkColorMatrix.h"
#include "include/effects/SkDashPathEffect.h"
#include "include/effects/SkGradient.h"
#include "include/effects/SkImageFilters.h"
#include "include/effects/SkLumaColorFilter.h"
#include "include/encode/SkJpegEncoder.h"
#include "include/encode/SkPngEncoder.h"
#include "include/docs/SkPDFJpegHelpers.h"
#include "include/utils/SkParsePath.h"
#include <cstring>
namespace {
void floats(const float *p, size_t bytes, size_t count) {
  require(p && bytes >= count * sizeof(float), "short float span");
  for (size_t i = 0; i < count; i++)
    require(std::isfinite(p[i]), "nonfinite drawing value");
}
SkRect rect(const float *p, size_t n) {
  floats(p, n, 4);
  return SkRect::MakeLTRB(p[0], p[1], p[2], p[3]);
}
SkRRect rrect(const float *p, size_t n) {
  floats(p, n, 12);
  SkRRect out;
  SkVector radii[4] = {
      {p[4], p[5]}, {p[6], p[7]}, {p[8], p[9]}, {p[10], p[11]}};
  out.setRectRadii(rect(p, n), radii);
  return out;
}
SkMatrix matrix(const float *p, size_t n) {
  floats(p, n, 9);
  SkMatrix out;
  out.set9(p);
  return out;
}
SkColor4f color(const float *p, size_t n) {
  floats(p, n, 4);
  return {p[0], p[1], p[2], p[3]};
}
template <class T>
uint32_t reference(sk_sp<T> value,
                   std::vector<std::shared_ptr<Object>> owners = {}) {
  require(bool(value), "Skia factory returned null");
  auto p = std::make_shared<Ref<T>>();
  p->value = std::move(value);
  p->owners = std::move(owners);
  return put(p);
}
template <class T> sk_sp<T> ref(uint32_t h) {
  return h ? get<Ref<T>>(h)->value : nullptr;
}
const SkPaint *optionalPaint(uint32_t h) {
  return h ? &get<Paint>(h)->paint : nullptr;
}
std::vector<SkString> families(const uint8_t *bytes, size_t length) {
  std::vector<SkString> result;
  size_t start = 0;
  for (size_t i = 0; i < length; i++)
    if (bytes[i] == 0) {
      result.emplace_back(reinterpret_cast<const char *>(bytes + start),
                          i - start);
      start = i + 1;
    }
  require(start == length, "unterminated font family span");
  return result;
}
} // namespace
YORE_EXPORT double ys_surface_width(uint32_t h) noexcept {
  return boundary<double>(NAN, [&] {
    auto s = get<Surface>(h);
    s->canvas();
    return double(s->surface->width());
  });
}
YORE_EXPORT double ys_surface_height(uint32_t h) noexcept {
  return boundary<double>(NAN, [&] {
    auto s = get<Surface>(h);
    s->canvas();
    return double(s->surface->height());
  });
}
// 1 when a GPU draws into the surface, 0 for a software raster.
YORE_EXPORT int ys_surface_gpu_backed(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto s = get<Surface>(h);
    s->canvas();
    return s->surface->recordingContext() ? 1 : 0;
  });
}
YORE_EXPORT int ys_surface_flush(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto s = get<Surface>(h);
    s->canvas();
    if (s->host)
      s->host->flush(s->surface.get());
    return 1;
  });
}
YORE_EXPORT int ys_canvas_write(uint32_t h, int x, int y, int w, int ht,
                                const uint8_t *pixels, size_t length) noexcept {
  return boundary<int>(-1, [&] {
    span(pixels, length, w, ht, size_t(w) * 4);
    return canvas(h)->writePixels(rgba(w, ht), pixels, size_t(w) * 4, x, y) ? 1
                                                                            : 0;
  });
}
YORE_EXPORT int ys_paint_get_color(uint32_t h, float *values,
                                   size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(n >= 16, "short color result");
    auto c = get<Paint>(h)->paint.getColor4f();
    values[0] = c.fR;
    values[1] = c.fG;
    values[2] = c.fB;
    values[3] = c.fA;
    return 1;
  });
}
YORE_EXPORT int ys_paint_antialias(uint32_t h, int v) noexcept {
  return boundary<int>(-1, [&] {
    get<Paint>(h)->paint.setAntiAlias(v != 0);
    return 1;
  });
}
YORE_EXPORT int ys_paint_style(uint32_t h, int v) noexcept {
  return boundary<int>(-1, [&] {
    require(v >= 0 && v <= 2, "invalid paint style");
    get<Paint>(h)->paint.setStyle(SkPaint::Style(v));
    return 1;
  });
}
YORE_EXPORT int ys_paint_stroke_width(uint32_t h, float v) noexcept {
  return boundary<int>(-1, [&] {
    require(std::isfinite(v) && v >= 0, "invalid stroke width");
    get<Paint>(h)->paint.setStrokeWidth(v);
    return 1;
  });
}
YORE_EXPORT int ys_paint_stroke_miter(uint32_t h, float v) noexcept {
  return boundary<int>(-1, [&] {
    require(std::isfinite(v) && v >= 0, "invalid stroke miter");
    get<Paint>(h)->paint.setStrokeMiter(v);
    return 1;
  });
}
YORE_EXPORT int ys_paint_cap(uint32_t h, int v) noexcept {
  return boundary<int>(-1, [&] {
    require(v >= 0 && v <= 2, "invalid cap");
    get<Paint>(h)->paint.setStrokeCap(SkPaint::Cap(v));
    return 1;
  });
}
YORE_EXPORT int ys_paint_join(uint32_t h, int v) noexcept {
  return boundary<int>(-1, [&] {
    require(v >= 0 && v <= 2, "invalid join");
    get<Paint>(h)->paint.setStrokeJoin(SkPaint::Join(v));
    return 1;
  });
}
YORE_EXPORT int ys_paint_shader(uint32_t h, uint32_t v) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setShader(ref<SkShader>(v));
    p->attachments[0] = v ? get<Ref<SkShader>>(v) : nullptr;
    return 1;
  });
}
YORE_EXPORT int ys_paint_color_filter(uint32_t h, uint32_t v) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setColorFilter(ref<SkColorFilter>(v));
    p->attachments[1] = v ? get<Ref<SkColorFilter>>(v) : nullptr;
    return 1;
  });
}
YORE_EXPORT int ys_paint_image_filter(uint32_t h, uint32_t v) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setImageFilter(ref<SkImageFilter>(v));
    p->attachments[2] = v ? get<Ref<SkImageFilter>>(v) : nullptr;
    return 1;
  });
}
YORE_EXPORT int ys_paint_mask_filter(uint32_t h, uint32_t v) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setMaskFilter(ref<SkMaskFilter>(v));
    p->attachments[3] = v ? get<Ref<SkMaskFilter>>(v) : nullptr;
    return 1;
  });
}
YORE_EXPORT int ys_paint_path_effect(uint32_t h, uint32_t v) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Paint>(h);
    p->paint.setPathEffect(ref<SkPathEffect>(v));
    p->attachments[4] = v ? get<Ref<SkPathEffect>>(v) : nullptr;
    return 1;
  });
}
YORE_EXPORT int ys_canvas_save(uint32_t h) noexcept {
  return boundary<int>(-1, [&] { return canvas(h)->save(); });
}
YORE_EXPORT int ys_canvas_restore(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->restore();
    return 1;
  });
}
YORE_EXPORT int ys_canvas_save_layer(uint32_t h, uint32_t p,
                                     const float *bounds, size_t n,
                                     uint32_t backdrop, uint32_t flags,
                                     int tile) noexcept {
  return boundary<int>(-1, [&] {
    SkRect b;
    if (n)
      b = rect(bounds, n);
    auto filter = ref<SkImageFilter>(backdrop);
    SkCanvas::SaveLayerRec rec(n ? &b : nullptr, optionalPaint(p), filter.get(),
                               flags);
    rec.fBackdropTileMode = SkTileMode(tile);
    return canvas(h)->saveLayer(rec);
  });
}
YORE_EXPORT int ys_canvas_translate(uint32_t h, float x, float y) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->translate(x, y);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_scale(uint32_t h, float x, float y) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->scale(x, y);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_rotate(uint32_t h, float angle, float x,
                                 float y) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->rotate(angle, x, y);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_concat(uint32_t h, const float *p,
                                 size_t n) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->concat(matrix(p, n));
    return 1;
  });
}
YORE_EXPORT int ys_canvas_rect(uint32_t h, const float *p, size_t n,
                               uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawRect(rect(p, n), get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_oval(uint32_t h, const float *p, size_t n,
                               uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawOval(rect(p, n), get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_rrect(uint32_t h, const float *p, size_t n,
                                uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawRRect(rrect(p, n), get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_drrect(uint32_t h, const float *o, size_t on,
                                 const float *i, size_t in,
                                 uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawDRRect(rrect(o, on), rrect(i, in), get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_line(uint32_t h, float x, float y, float x2, float y2,
                               uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawLine(x, y, x2, y2, get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_path(uint32_t h, uint32_t path,
                               uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawPath(get<Path>(path)->path, get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_clip_rect(uint32_t h, const float *p, size_t n, int op,
                             int aa) noexcept {
  return boundary<int>(-1, [&] {
    require(op == 0 || op == 1, "invalid clip operation");
    canvas(h)->clipRect(rect(p, n), SkClipOp(op), aa);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_quick_reject(uint32_t h, const float *p,
                                       size_t n) noexcept {
  return boundary<int>(
      -1, [&] { return canvas(h)->quickReject(rect(p, n)) ? 1 : 0; });
}
YORE_EXPORT int ys_clip_rrect(uint32_t h, const float *p, size_t n, int op,
                              int aa) noexcept {
  return boundary<int>(-1, [&] {
    require(op == 0 || op == 1, "invalid clip operation");
    canvas(h)->clipRRect(rrect(p, n), SkClipOp(op), aa);
    return 1;
  });
}
YORE_EXPORT int ys_clip_path(uint32_t h, uint32_t p, int op, int aa) noexcept {
  return boundary<int>(-1, [&] {
    require(op == 0 || op == 1, "invalid clip operation");
    canvas(h)->clipPath(get<Path>(p)->path, SkClipOp(op), aa);
    return 1;
  });
}
YORE_EXPORT uint32_t ys_path_svg(const char *svg) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(svg, "missing SVG path");
    auto path = std::make_shared<Path>();
    auto parsed = SkParsePath::FromSVGString(svg);
    require(bool(parsed), "invalid SVG path");
    path->path = *parsed;
    return put(path);
  });
}
YORE_EXPORT int ys_path_fill(uint32_t h, int type) noexcept {
  return boundary<int>(-1, [&] {
    require(type >= 0 && type <= 3, "invalid fill type");
    get<Path>(h)->path.setFillType(SkPathFillType(type));
    return 1;
  });
}
YORE_EXPORT uint32_t ys_path_builder() noexcept {
  return boundary<uint32_t>(
      0, [] { return put(std::make_shared<PathBuilder>()); });
}
YORE_EXPORT int ys_path_move(uint32_t h, float x, float y) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.moveTo(x, y);
    return 1;
  });
}
YORE_EXPORT int ys_path_line(uint32_t h, float x, float y) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.lineTo(x, y);
    return 1;
  });
}
YORE_EXPORT int ys_path_close(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.close();
    return 1;
  });
}
YORE_EXPORT uint32_t ys_path_detach(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto p = std::make_shared<Path>();
    p->path = get<PathBuilder>(h)->builder.detach();
    return put(p);
  });
}
YORE_EXPORT uint32_t ys_filter_luma() noexcept {
  return boundary<uint32_t>(
      0, [] { return reference(SkLumaColorFilter::Make()); });
}
YORE_EXPORT uint32_t ys_filter_matrix(const float *p, size_t n) noexcept {
  return boundary<uint32_t>(0, [&] {
    floats(p, n, 20);
    return reference(SkColorFilters::Matrix(p));
  });
}
YORE_EXPORT uint32_t ys_filter_blend(const float *p, size_t n,
                                     int mode) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(mode >= 0 && mode <= int(SkBlendMode::kLastMode),
            "invalid blend mode");
    return reference(SkColorFilters::Blend(
        color(p, n), SkColorSpace::MakeSRGB(), SkBlendMode(mode)));
  });
}
YORE_EXPORT uint32_t ys_filter_compose(uint32_t outer,
                                       uint32_t inner) noexcept {
  return boundary<uint32_t>(0, [&] {
    return reference(SkColorFilters::Compose(ref<SkColorFilter>(outer),
                                             ref<SkColorFilter>(inner)));
  });
}
YORE_EXPORT uint32_t ys_filter_blur(float sx, float sy, int tile,
                                    uint32_t input) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(std::isfinite(sx) && std::isfinite(sy) && sx >= 0 && sy >= 0,
            "invalid blur sigma");
    require(tile >= 0 && tile <= 3, "invalid tile mode");
    return reference(SkImageFilters::Blur(sx, sy, SkTileMode(tile),
                                          ref<SkImageFilter>(input)));
  });
}
YORE_EXPORT uint32_t ys_filter_shadow(float x, float y, float sx, float sy,
                                      const float *p, size_t n,
                                      uint32_t input) noexcept {
  return boundary<uint32_t>(0, [&] {
    return reference(SkImageFilters::DropShadow(x, y, sx, sy, color(p, n),
                                                SkColorSpace::MakeSRGB(),
                                                ref<SkImageFilter>(input)));
  });
}
YORE_EXPORT uint32_t ys_mask_blur(int style, float sigma,
                                  int respect) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(style >= 0 && style <= 3, "invalid blur style");
    return reference(
        SkMaskFilter::MakeBlur(SkBlurStyle(style), sigma, respect));
  });
}
YORE_EXPORT uint32_t ys_dash(const float *p, size_t n, float phase) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(n % sizeof(float) == 0, "invalid dash span");
    floats(p, n, n / sizeof(float));
    return reference(SkDashPathEffect::Make(
        SkSpan<const float>(p, n / sizeof(float)), phase));
  });
}
YORE_EXPORT uint32_t ys_gradient_linear(const float *xy, size_t xyn,
                                        const float *colors, size_t cn,
                                        const float *positions, size_t pn,
                                        int mode, const float *transform,
                                        size_t tn, int flags) noexcept {
  return boundary<uint32_t>(0, [&] {
    floats(xy, xyn, 4);
    require(cn >= 32 && cn % 16 == 0, "invalid gradient colors");
    floats(colors, cn, cn / 4);
    const int count = int(cn / 16);
    require(pn == 0 || pn == size_t(count) * 4, "gradient stop mismatch");
    if (pn)
      floats(positions, pn, count);
    auto m = matrix(transform, tn);
    SkPoint points[2] = {{xy[0], xy[1]}, {xy[2], xy[3]}};
    return reference(SkShaders::LinearGradient(
        points,
        SkGradient(
            SkGradient::Colors(
                SkSpan(reinterpret_cast<const SkColor4f *>(colors), count),
                SkSpan(positions, pn / 4), SkTileMode(mode),
                SkColorSpace::MakeSRGB()),
            SkGradient::Interpolation::FromFlags(flags)),
        &m));
  });
}
YORE_EXPORT uint32_t ys_gradient_radial(float x, float y, float radius,
                                        const float *colors, size_t cn,
                                        const float *positions, size_t pn,
                                        int mode, const float *transform,
                                        size_t tn, int flags) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(cn >= 32 && cn % 16 == 0, "invalid gradient colors");
    floats(colors, cn, cn / 4);
    const int count = int(cn / 16);
    require(pn == 0 || pn == size_t(count) * 4, "gradient stop mismatch");
    if (pn)
      floats(positions, pn, count);
    auto m = matrix(transform, tn);
    return reference(SkShaders::RadialGradient(
        {x, y}, radius,
        SkGradient(
            SkGradient::Colors(
                SkSpan(reinterpret_cast<const SkColor4f *>(colors), count),
                SkSpan(positions, pn / 4), SkTileMode(mode),
                SkColorSpace::MakeSRGB()),
            SkGradient::Interpolation::FromFlags(flags)),
        &m));
  });
}
YORE_EXPORT uint32_t ys_image_decode(const uint8_t *bytes, size_t n) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(bytes && n, "empty image");
    auto p = std::make_shared<Image>();
    p->image =
        SkImages::DeferredFromEncodedData(SkData::MakeWithCopy(bytes, n));
    require(bool(p->image), "image decode failed");
    rgba(p->image->width(), p->image->height());
    return put(p);
  });
}
YORE_EXPORT uint32_t ys_image_pixels(int w, int h, const uint8_t *bytes,
                                     size_t n, size_t stride) noexcept {
  return boundary<uint32_t>(0, [&] {
    span(bytes, n, w, h, stride);
    auto p = std::make_shared<Image>();
    p->image =
        SkImages::RasterFromPixmapCopy(SkPixmap(rgba(w, h), bytes, stride));
    require(bool(p->image), "image copy failed");
    return put(p);
  });
}
YORE_EXPORT double ys_image_width(uint32_t h) noexcept {
  return boundary<double>(
      NAN, [&] { return double(get<Image>(h)->image->width()); });
}
YORE_EXPORT double ys_image_height(uint32_t h) noexcept {
  return boundary<double>(
      NAN, [&] { return double(get<Image>(h)->image->height()); });
}
YORE_EXPORT uint32_t ys_image_png(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto image = get<Image>(h);
    auto data = SkPngEncoder::Encode(image->host ? image->host->gpu() : nullptr,
                                     image->image.get(), {});
    require(bool(data), "PNG encoding failed");
    auto b = std::make_shared<Bytes>();
    b->data = std::move(data);
    return put(b);
  });
}
// quality: 0–100. An image with alpha is composited onto black, as JPEG has
// no alpha; callers draw onto an opaque background first.
YORE_EXPORT uint32_t ys_image_jpeg(uint32_t h, int quality) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(quality >= 0 && quality <= 100, "invalid JPEG quality");
    auto image = get<Image>(h);
    SkJpegEncoder::Options options;
    options.fQuality = quality;
    options.fAlphaOption = SkJpegEncoder::AlphaOption::kBlendOnBlack;
    auto data = SkJpegEncoder::Encode(image->host ? image->host->gpu() : nullptr,
                                      image->image.get(), options);
    require(bool(data), "JPEG encoding failed");
    auto b = std::make_shared<Bytes>();
    b->data = std::move(data);
    return put(b);
  });
}
YORE_EXPORT double ys_bytes_size(uint32_t h) noexcept {
  return boundary<double>(NAN,
                          [&] { return double(get<Bytes>(h)->data->size()); });
}
YORE_EXPORT int ys_bytes_copy(uint32_t h, uint8_t *bytes, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    auto d = get<Bytes>(h)->data;
    require(bytes && n >= d->size(), "short byte result");
    memcpy(bytes, d->data(), d->size());
    return 1;
  });
}
YORE_EXPORT uint32_t ys_image_shader(uint32_t h, int tx, int ty, int filter,
                                     int mip, const float *transform,
                                     size_t tn) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto image = get<Image>(h);
    auto m = matrix(transform, tn);
    return reference(
        image->image->makeShader(
            SkTileMode(tx), SkTileMode(ty),
            SkSamplingOptions(SkFilterMode(filter), SkMipmapMode(mip)), &m),
        {image});
  });
}
YORE_EXPORT int ys_canvas_draw_image(uint32_t h, uint32_t image, float x,
                                     float y, uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawImage(get<Image>(image)->image, x, y, SkSamplingOptions(),
                         optionalPaint(paint));
    return 1;
  });
}
YORE_EXPORT int ys_canvas_image_rect(uint32_t h, uint32_t image,
                                     const float *source, size_t sn,
                                     const float *dest, size_t dn, int filter,
                                     int mip, uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawImageRect(
        get<Image>(image)->image, rect(source, sn), rect(dest, dn),
        SkSamplingOptions(SkFilterMode(filter), SkMipmapMode(mip)),
        optionalPaint(paint), SkCanvas::kFast_SrcRectConstraint);
    return 1;
  });
}

// Text-style record: size,weight,width,slant,height-or-NaN,halfLeading,
// letterSpacing,decoration,decorationStyle,thickness,hasBackground,
// color[4],decorationColor[4],backgroundColor[4],baselineShift (positive
// lowers the run, as CSS vertical-align sub does), then optionally
// shadowCount and per shadow color[4],offsetX,offsetY,blurSigma (CanvasKit's
// TextShadow: faux bold is a one-pixel unblurred copy). Families are NUL-delimited
// UTF-8; variations are pairs [big-endian 4-byte axis tag, numeric value] in
// doubles.
YORE_EXPORT uint32_t ys_text_style(const double *v, size_t vn,
                                   const uint8_t *names, size_t nn,
                                   const double *variations,
                                   size_t an) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(v && vn >= 24 * sizeof(double) && std::isfinite(v[23]),
            "invalid text-style record");
    size_t shadows = 0;
    if (vn != 24 * sizeof(double)) {
      require(vn >= 25 * sizeof(double) && v[24] >= 0 && v[24] <= 64,
              "invalid text-style record");
      shadows = size_t(v[24]);
      require(v[24] == double(shadows) &&
                  vn == (25 + 7 * shadows) * sizeof(double),
              "invalid text-style record");
    }
    require(an % (2 * sizeof(double)) == 0, "invalid variation span");
    auto p = std::make_shared<yore::skia::Style>();
    auto &t = p->style;
    t.setFontSize(v[0]);
    t.setFontStyle(
        SkFontStyle(int(v[1]), int(v[2]), SkFontStyle::Slant(int(v[3]))));
    t.setFontFamilies(families(names, nn));
    if (std::isfinite(v[4])) {
      t.setHeight(v[4]);
      t.setHeightOverride(true);
    }
    t.setHalfLeading(v[5]);
    t.setLetterSpacing(v[6]);
    t.setDecoration(TextDecoration(int(v[7])));
    t.setDecorationStyle(TextDecorationStyle(int(v[8])));
    t.setDecorationThicknessMultiplier(v[9]);
    t.setColor(SkColor4f{float(v[11]), float(v[12]), float(v[13]), float(v[14])}
                   .toSkColor());
    t.setDecorationColor(
        SkColor4f{float(v[15]), float(v[16]), float(v[17]), float(v[18])}
            .toSkColor());
    if (v[10]) {
      SkPaint paint;
      paint.setColor4f(
          {float(v[19]), float(v[20]), float(v[21]), float(v[22])});
      t.setBackgroundPaint(paint);
    }
    t.setBaselineShift(v[23]);
    for (size_t i = 0; i < shadows; ++i) {
      const double *d = v + 25 + 7 * i;
      require(std::isfinite(d[4]) && std::isfinite(d[5]) &&
                  std::isfinite(d[6]) && d[6] >= 0,
              "invalid text shadow");
      t.addShadow(TextShadow(
          SkColor4f{float(d[0]), float(d[1]), float(d[2]), float(d[3])}
              .toSkColor(),
          SkPoint::Make(float(d[4]), float(d[5])), d[6]));
    }
    std::vector<SkFontArguments::VariationPosition::Coordinate> axes;
    for (size_t i = 0; i < an / sizeof(double); i += 2)
      axes.push_back({uint32_t(variations[i]), float(variations[i + 1])});
    if (!axes.empty()) {
      SkFontArguments args;
      args.setVariationDesignPosition({axes.data(), int(axes.size())});
      t.setFontArguments(args);
    }
    return put(p);
  });
}
YORE_EXPORT uint32_t ys_fonts_create() noexcept {
  return boundary<uint32_t>(0, [] { return put(std::make_shared<Fonts>()); });
}
YORE_EXPORT int ys_fonts_register(uint32_t h, const uint8_t *bytes, size_t n,
                                  const char *family) noexcept {
  return boundary<int>(-1, [&] {
    require(bytes && n && family && *family, "invalid font input");
    auto ft = SkFontMgr_New_Custom_Empty();
    auto face = ft->makeFromData(SkData::MakeWithCopy(bytes, n));
    require(bool(face), "FreeType font decode failed");
    get<Fonts>(h)->provider->registerTypeface(face, SkString(family));
    return 1;
  });
}
YORE_EXPORT int ys_fonts_count(uint32_t h) noexcept {
  return boundary<int>(
      -1, [&] { return get<Fonts>(h)->provider->countFamilies(); });
}
// Paragraph record: disableHinting,rounding,maxLines
// (negative=unlimited),align,
// strutEnabled,forceStrut,size,weight,width,slant,height-or-NaN,cssHeight-or-NaN.
YORE_EXPORT uint32_t ys_builder_create(uint32_t fonts, uint32_t text,
                                       const double *v, size_t n,
                                       const uint8_t *names, size_t nn,
                                       const uint8_t *ellipsis,
                                       size_t en) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(v && (n == 12 * sizeof(double) || n == 13 * sizeof(double) ||
                  n == 14 * sizeof(double) || n == 15 * sizeof(double)),
            "invalid paragraph-style record");
    ParagraphStyle style;
    style.setTextStyle(get<yore::skia::Style>(text)->style);
    if (v[0])
      style.turnHintingOff();
    style.setApplyRoundingHack(v[1]);
    if (v[2] >= 0)
      style.setMaxLines(size_t(v[2]));
    style.setTextAlign(TextAlign(int(v[3])));
    if (en)
      style.setEllipsis(SkString(reinterpret_cast<const char *>(ellipsis), en));
    StrutStyle strut;
    strut.setStrutEnabled(v[4]);
    strut.setForceStrutHeight(v[5]);
    strut.setFontSize(v[6]);
    strut.setFontStyle(
        SkFontStyle(int(v[7]), int(v[8]), SkFontStyle::Slant(int(v[9]))));
    strut.setFontFamilies(families(names, nn));
    if (std::isfinite(v[10])) {
      strut.setHeight(v[10]);
      strut.setHeightOverride(true);
    }
    if (std::isfinite(v[11]))
      strut.setCSSLineHeight(v[11]);
    strut.setCSSMetrics(n >= 13 * sizeof(double) && v[12]);
    if (n >= 14 * sizeof(double)) {
      require(v[13] == 0 || v[13] == 1, "invalid paragraph base direction");
      style.setTextDirection(TextDirection(int(v[13])));
    }
    if (n == 15 * sizeof(double)) {
      require(v[14] == 0 || v[14] == 1, "invalid paragraph emergency wrap policy");
      style.setAllowEmergencyWrap(v[14]);
    }
    style.setStrutStyle(strut);
    auto b = std::make_shared<Builder>();
    b->fonts = get<Fonts>(fonts);
    b->builder = ParagraphBuilder::make(style, b->fonts->collection,
                                        SkUnicodes::ICU::Make());
    require(bool(b->builder), "paragraph builder failed");
    return put(b);
  });
}
YORE_EXPORT int ys_builder_push(uint32_t h, uint32_t style) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    b->pristine = false;
    b->active().pushStyle(get<yore::skia::Style>(style)->style);
    return 1;
  });
}
YORE_EXPORT int ys_builder_push_paint(uint32_t h, uint32_t style,
                                      uint32_t foreground,
                                      uint32_t background) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    b->pristine = false;
    TextStyle text = get<yore::skia::Style>(style)->style;
    text.setForegroundPaint(get<Paint>(foreground)->paint);
    text.setBackgroundPaint(get<Paint>(background)->paint);
    b->active().pushStyle(text);
    return 1;
  });
}
YORE_EXPORT int ys_builder_pop(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    b->pristine = false;
    b->active().pop();
    return 1;
  });
}
YORE_EXPORT int ys_builder_placeholder(uint32_t h, float width, float height,
                                       int alignment, int baseline,
                                       float offset) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    b->pristine = false;
    b->active().addPlaceholder(
        PlaceholderStyle(width, height, PlaceholderAlignment(alignment),
                         TextBaseline(baseline), offset));
    return 1;
  });
}
YORE_EXPORT int ys_paragraph_metrics(uint32_t h, double *v, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(v && n >= 7 * sizeof(double), "short paragraph metrics");
    auto &p = get<Text>(h)->paragraph;
    v[0] = p->getHeight();
    v[1] = p->getAlphabeticBaseline();
    v[2] = p->getLongestLine();
    v[3] = p->getMinIntrinsicWidth();
    v[4] = p->getMaxIntrinsicWidth();
    std::vector<LineMetrics> lines;
    p->getLineMetrics(lines);
    v[5] = lines.size();
    v[6] = p->unresolvedCodepoints().size();
    return 1;
  });
}
YORE_EXPORT int ys_paragraph_missing(uint32_t h, uint32_t *values,
                                     size_t n) noexcept {
  return boundary<int>(-1, [&] {
    auto missing = get<Text>(h)->paragraph->unresolvedCodepoints();
    if (!n)
      return int(missing.size());
    require(values && n >= missing.size() * sizeof(uint32_t),
            "short missing glyph result");
    size_t i = 0;
    for (auto c : missing)
      values[i++] = c;
    return int(i);
  });
}
YORE_EXPORT int ys_paragraph_glyph(uint32_t h, float x, float y,
                                   uint32_t *values, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(values && n >= 2 * sizeof(uint32_t), "short glyph result");
    auto pos = get<Text>(h)->paragraph->getGlyphPositionAtCoordinate(x, y);
    values[0] = pos.position;
    values[1] = uint32_t(pos.affinity);
    return 1;
  });
}
YORE_EXPORT int ys_paragraph_glyph_info(uint32_t h, float x, float y,
                                      double *values, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(values && n >= 8 * sizeof(double), "short glyph info result");
    Paragraph::GlyphInfo info{};
    if (!get<Text>(h)->paragraph->getClosestUTF16GlyphInfoAt(x, y, &info)) return 0;
    values[0] = info.fGraphemeClusterTextRange.start;
    values[1] = info.fGraphemeClusterTextRange.end;
    values[2] = info.fGraphemeLayoutBounds.fLeft;
    values[3] = info.fGraphemeLayoutBounds.fTop;
    values[4] = info.fGraphemeLayoutBounds.fRight;
    values[5] = info.fGraphemeLayoutBounds.fBottom;
    values[6] = int(info.fDirection);
    values[7] = info.fIsEllipsis;
    return 1;
  });
}
YORE_EXPORT int ys_paragraph_rects(uint32_t h, int placeholders, uint32_t start,
                                   uint32_t end, int heightStyle,
                                   int widthStyle, float *values,
                                   size_t n) noexcept {
  return boundary<int>(-1, [&] {
    auto &p = get<Text>(h)->paragraph;
    auto boxes =
        placeholders
            ? p->getRectsForPlaceholders()
            : p->getRectsForRange(start, end, RectHeightStyle(heightStyle),
                                  RectWidthStyle(widthStyle));
    if (!n)
      return int(boxes.size());
    require(values && n >= boxes.size() * 5 * sizeof(float),
            "short paragraph rect result");
    size_t i = 0;
    for (const auto &box : boxes) {
      values[i++] = box.rect.fLeft;
      values[i++] = box.rect.fTop;
      values[i++] = box.rect.fRight;
      values[i++] = box.rect.fBottom;
      values[i++] = int(box.direction);
    }
    return int(boxes.size());
  });
}

YORE_EXPORT uint32_t ys_surface_snapshot_rect(uint32_t h, const int32_t *bounds,
                                              size_t n) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(bounds && n == 16, "invalid snapshot bounds");
    auto s = get<Surface>(h);
    s->canvas();
    auto p = std::make_shared<Image>();
    p->host = s->host;
    p->image = s->surface->makeImageSnapshot(
        SkIRect::MakeLTRB(bounds[0], bounds[1], bounds[2], bounds[3]));
    require(bool(p->image), "snapshot failed");
    return put(p);
  });
}
YORE_EXPORT uint32_t ys_canvas_surface(uint32_t h, int w, int height,
                                       int alpha) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(alpha == 2 || alpha == 3, "invalid alpha type");
    auto parent = get<Canvas>(h);
    auto result = std::make_shared<Surface>();
    // A recording canvas has no device; like CanvasKit it makes no surface.
    result->host = parent->owner ? parent->owner->host : nullptr;
    result->surface = parent->target()->makeSurface(
        rgba(w, height).makeAlphaType(SkAlphaType(alpha)));
    require(bool(result->surface), "compatible surface allocation failed");
    return put(result);
  });
}
YORE_EXPORT int ys_path_quad(uint32_t h, float x1, float y1, float x2,
                             float y2) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.quadTo(x1, y1, x2, y2);
    return 1;
  });
}
YORE_EXPORT int ys_path_cubic(uint32_t h, float x1, float y1, float x2,
                              float y2, float x, float y) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.cubicTo(x1, y1, x2, y2, x, y);
    return 1;
  });
}
YORE_EXPORT int ys_path_arc(uint32_t h, const float *oval, size_t n,
                            float start, float sweep, int move) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.arcTo(rect(oval, n), start, sweep, move);
    return 1;
  });
}
YORE_EXPORT uint32_t ys_gradient_sweep(float x, float y, const float *colors,
                                       size_t cn, const float *positions,
                                       size_t pn, int mode,
                                       const float *transform, size_t tn,
                                       int flags, float start,
                                       float end) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(cn >= 32 && cn % 16 == 0, "invalid gradient colors");
    floats(colors, cn, cn / 4);
    const int count = int(cn / 16);
    require(pn == 0 || pn == size_t(count) * 4, "gradient stop mismatch");
    if (pn)
      floats(positions, pn, count);
    auto m = matrix(transform, tn);
    return reference(SkShaders::SweepGradient(
        {x, y}, start, end,
        SkGradient(
            SkGradient::Colors(
                SkSpan(reinterpret_cast<const SkColor4f *>(colors), count),
                SkSpan(positions, pn / 4), SkTileMode(mode),
                SkColorSpace::MakeSRGB()),
            SkGradient::Interpolation::FromFlags(flags)),
        &m));
  });
}

// Window effects use Skia's GPU mesh programs; shader policy is supplied by
// the shared renderer. Seed buffers persist across frames, including dust's
// full grid. No raster surface or CPU image readback is involved.
namespace {
struct EffectProgram : Object {
  sk_sp<SkMeshSpecification> specification;
};
struct EffectBuffer : Object {
  std::shared_ptr<Host> host;
  sk_sp<SkMesh::VertexBuffer> buffer;
  size_t count;
};
} // namespace
YORE_EXPORT uint32_t ys_effect_program(const char *vertex,
                                       const char *fragment) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    require(vertex && fragment, "missing mesh source");
    using A = SkMeshSpecification::Attribute;
    using V = SkMeshSpecification::Varying;
    const A attributes[] = {{A::Type::kFloat4, 0, SkString("seed")},
                            {A::Type::kFloat2, 16, SkString("corner")}};
    const V varyings[] = {{V::Type::kFloat2, SkString("uv")},
                          {V::Type::kFloat2, SkString("span")},
                          {V::Type::kFloat, SkString("life")},
                          {V::Type::kFloat2, SkString("point")},
                          {V::Type::kFloat, SkString("invW")}};
    auto result = SkMeshSpecification::Make(
        attributes, 24, varyings, SkString(vertex), SkString(fragment),
        SkColorSpace::MakeSRGB(), kPremul_SkAlphaType);
    require(bool(result.specification), result.error.c_str());
    require(result.specification->uniformSize() <= 128,
            "effect uniform budget exceeded");
    for (const auto &child : result.specification->children())
      require(child.name == "u_tex" || child.name == "u_noise",
              "unknown effect child");
    auto program = std::make_shared<EffectProgram>();
    program->specification = std::move(result.specification);
    return put(program);
  });
}
YORE_EXPORT uint32_t ys_effect_buffer(uint32_t h, const float *vertices,
                                      size_t n) noexcept {
  return mainBoundary<uint32_t>(0, [&] {
    auto canvas = get<Canvas>(h);
    require(bool(canvas->owner), "effect meshes cannot be recorded");
    canvas->owner->canvas();
    require(bool(canvas->owner->host), "effect meshes require a GPU surface");
    require(vertices && n >= 72 && n % 72 == 0 && n <= 24 * 6 * 100000,
            "invalid effect vertex span");
    for (size_t i = 0; i < n / sizeof(float); ++i)
      require(std::isfinite(vertices[i]), "nonfinite effect vertex");
    auto buffer = std::make_shared<EffectBuffer>();
    buffer->host = canvas->owner->host;
    buffer->count = n / 24;
    buffer->buffer =
        SkMeshes::MakeVertexBuffer(buffer->host->gpu(), vertices, n);
    require(bool(buffer->buffer), "GPU effect buffer allocation failed");
    return put(buffer);
  });
}
YORE_EXPORT int ys_effect_draw(uint32_t h, uint32_t p, uint32_t b,
                               const float *parameters, size_t n,
                               uint32_t image, uint32_t noise,
                               int additive) noexcept {
  return mainBoundary<int>(-1, [&] {
    auto owner = get<Canvas>(h)->owner;
    require(bool(owner), "effect meshes cannot be recorded");
    auto canvas = owner->canvas();
    auto spec = get<EffectProgram>(p)->specification;
    auto buffer = get<EffectBuffer>(b);
    require(owner->host && buffer->host == owner->host,
            "foreign GPU effect buffer");
    require(parameters && n == 128, "invalid effect uniform span");
    for (int i = 0; i < 32; ++i)
      require(std::isfinite(parameters[i]), "nonfinite effect uniform");
    require(parameters[2] > 0 && parameters[3] > 0, "invalid effect viewport");
    std::vector<SkMesh::ChildPtr> children;
    for (const auto &child : spec->children()) {
      uint32_t value = child.name == "u_tex" ? image : noise;
      require(value != 0, "missing effect shader child");
      auto shader = get<Ref<SkShader>>(value);
      for (const auto &attachment : shader->owners) {
        auto img = std::dynamic_pointer_cast<Image>(attachment);
        require(!img || !img->host || img->host == owner->host,
                "foreign GPU effect image");
      }
      children.emplace_back(shader->value);
    }
    auto data = SkData::MakeWithCopy(parameters, spec->uniformSize());
    auto result = SkMesh::Make(spec, SkMesh::Mode::kTriangles, buffer->buffer,
                               buffer->count, 0, data, children,
                               SkRect::MakeWH(parameters[2], parameters[3]));
    require(result.mesh.isValid(), result.error.c_str());
    SkPaint paint;
    paint.setBlendMode(additive ? SkBlendMode::kPlus : SkBlendMode::kSrcOver);
    canvas->drawMesh(result.mesh, SkBlender::Mode(SkBlendMode::kDst), paint);
    return 1;
  });
}

YORE_EXPORT int ys_paragraph_lines(uint32_t h, double *values, size_t bytes) noexcept {
  return boundary<int>(-1, [&] {
    std::vector<LineMetrics> lines;
    get<Text>(h)->paragraph->getLineMetrics(lines);
    if (!bytes) return int(lines.size());
    require(values && bytes >= lines.size() * 12 * sizeof(double), "short line metrics result");
    size_t i = 0;
    for (const auto &line : lines) {
      // SkParagraph's public LineMetrics already use UTF-16 indices.
      values[i++] = line.fStartIndex;
      values[i++] = line.fEndIndex;
      values[i++] = line.fEndExcludingWhitespaces;
      values[i++] = line.fEndIncludingNewline;
      values[i++] = line.fHardBreak;
      values[i++] = line.fAscent;
      values[i++] = line.fDescent;
      values[i++] = line.fHeight;
      values[i++] = line.fWidth;
      values[i++] = line.fLeft;
      values[i++] = line.fBaseline;
      values[i++] = line.fLineNumber;
    }
    return int(lines.size());
  });
}

YORE_EXPORT int ys_color_named(const char *name, uint8_t *rgba, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(name && rgba && n == 4, "invalid named color input");
    SkColor color;
    if (!SkParse::FindNamedColor(name, std::strlen(name), &color)) return 0;
    rgba[0] = SkColorGetR(color); rgba[1] = SkColorGetG(color);
    rgba[2] = SkColorGetB(color); rgba[3] = SkColorGetA(color);
    return 1;
  });
}

// Painter command streams use the same Skia primitives as transferred canvases.
YORE_EXPORT int ys_paint_blend(uint32_t h, int mode) noexcept {
  return boundary<int>(-1, [&] {
    require(mode >= 0 && mode <= 28, "invalid blend mode");
    get<Paint>(h)->paint.setBlendMode(SkBlendMode(mode));
    return 1;
  });
}
YORE_EXPORT int ys_canvas_paint(uint32_t h, uint32_t p) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawPaint(get<Paint>(p)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_arc(uint32_t h, const float *p, size_t n, float start,
                              float sweep, int center,
                              uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->drawArc(rect(p, n), start, sweep, center,
                       get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_points(uint32_t h, int mode, const float *p, size_t n,
                                 uint32_t paint) noexcept {
  return boundary<int>(-1, [&] {
    require(mode >= 0 && mode <= 2 && n % 8 == 0, "invalid points");
    floats(p, n, n / 4);
    canvas(h)->drawPoints(SkCanvas::PointMode(mode),
                          SkSpan(reinterpret_cast<const SkPoint *>(p), n / 8),
                          get<Paint>(paint)->paint);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_restore_count(uint32_t h, int count) noexcept {
  return boundary<int>(-1, [&] {
    canvas(h)->restoreToCount(count);
    return 1;
  });
}
YORE_EXPORT int ys_path_conic(uint32_t h, float x1, float y1, float x, float y,
                              float w) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.conicTo(x1, y1, x, y, w);
    return 1;
  });
}
YORE_EXPORT int ys_path_tangent(uint32_t h, float x1, float y1, float x,
                                float y, float r) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.arcTo({x1, y1}, {x, y}, r);
    return 1;
  });
}
YORE_EXPORT int ys_path_add_rect(uint32_t h, const float *p, size_t n,
                                 int kind) noexcept {
  return boundary<int>(-1, [&] {
    auto &b = get<PathBuilder>(h)->builder;
    if (kind == 0)
      b.addRect(rect(p, n));
    else if (kind == 1)
      b.addOval(rect(p, n));
    else {
      require(kind == 2, "invalid path rect");
      b.addRRect(rrect(p, n));
    }
    return 1;
  });
}
YORE_EXPORT int ys_path_add_verbs(uint32_t h, const uint8_t *verbs,
                                  size_t verb_bytes, const float *points,
                                  size_t point_bytes, const float *weights,
                                  size_t weight_bytes) noexcept {
  return boundary<int>(-1, [&] {
    auto &b = get<PathBuilder>(h)->builder;
    size_t needPoints = 0, needWeights = 0;
    for (size_t i = 0; i < verb_bytes; i++) {
      const uint8_t v = verbs[i];
      require(v <= 5, "invalid path verb");
      needPoints += v == 0 || v == 1 ? 2 : v == 2 || v == 3 ? 4 : v == 4 ? 6 : 0;
      if (v == 3) needWeights++;
    }
    floats(points, point_bytes, needPoints);
    if (needWeights) floats(weights, weight_bytes, needWeights);
    const float *p = points;
    const float *w = weights;
    for (size_t i = 0; i < verb_bytes; i++) {
      switch (verbs[i]) {
      case 0: b.moveTo(p[0], p[1]); p += 2; break;
      case 1: b.lineTo(p[0], p[1]); p += 2; break;
      case 2: b.quadTo(p[0], p[1], p[2], p[3]); p += 4; break;
      case 3: b.conicTo(p[0], p[1], p[2], p[3], *w++); p += 4; break;
      case 4: b.cubicTo(p[0], p[1], p[2], p[3], p[4], p[5]); p += 6; break;
      default: b.close(); break;
      }
    }
    return 1;
  });
}
YORE_EXPORT int ys_path_add_circle(uint32_t h, float x, float y,
                                   float r) noexcept {
  return boundary<int>(-1, [&] {
    get<PathBuilder>(h)->builder.addCircle(x, y, r);
    return 1;
  });
}
YORE_EXPORT uint32_t ys_path_op(uint32_t a, uint32_t b, int op) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(op >= 0 && op <= 3, "invalid path operation");
    auto result = Op(get<Path>(a)->path, get<Path>(b)->path, SkPathOp(op));
    require(result.has_value(), "path operation failed");
    auto out = std::make_shared<Path>();
    out->path = *result;
    return put(out);
  });
}
YORE_EXPORT uint32_t ys_corner(float radius) noexcept {
  return boundary<uint32_t>(
      0, [&] { return reference(SkCornerPathEffect::Make(radius)); });
}
YORE_EXPORT uint32_t ys_filter_shadow_only(float x, float y, float sx, float sy,
                                           const float *p, size_t n,
                                           uint32_t input) noexcept {
  return boundary<uint32_t>(0, [&] {
    return reference(SkImageFilters::DropShadowOnly(x, y, sx, sy, color(p, n),
                                                    SkColorSpace::MakeSRGB(),
                                                    ref<SkImageFilter>(input)));
  });
}
YORE_EXPORT uint32_t ys_gradient_conical(const float *xy, size_t xyn,
                                         const float *colors, size_t cn,
                                         const float *positions, size_t pn,
                                         int mode) noexcept {
  return boundary<uint32_t>(0, [&] {
    floats(xy, xyn, 6);
    require(cn >= 32 && cn % 16 == 0, "invalid gradient colors");
    floats(colors, cn, cn / 4);
    int count = int(cn / 16);
    require(pn == 0 || pn == size_t(count) * 4, "gradient stop mismatch");
    if (pn)
      floats(positions, pn, count);
    return reference(SkShaders::TwoPointConicalGradient(
        {xy[0], xy[1]}, xy[2], {xy[3], xy[4]}, xy[5],
        SkGradient(
            SkGradient::Colors(
                SkSpan(reinterpret_cast<const SkColor4f *>(colors), count),
                SkSpan(positions, pn / 4), SkTileMode(mode),
                SkColorSpace::MakeSRGB()),
            SkGradient::Interpolation::FromFlags(0))));
  });
}

YORE_EXPORT uint32_t ys_recorder_create() noexcept {
  return boundary<uint32_t>(0, [] { return put(std::make_shared<Recorder>()); });
}
YORE_EXPORT uint32_t ys_recorder_begin(uint32_t h, const float *bounds,
                                       size_t n) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto r = get<Recorder>(h);
    require(!r->active, "recording already begun");
    // The cull rect only bounds what may be drawn (the renderer passes a
    // desktop-wide ±1e6 box); it is not a size.
    auto cull = rect(bounds, n);
    auto c = std::make_shared<Canvas>();
    c->recorder = r;
    c->generation = ++r->generation;
    r->active = r->recorder.beginRecording(cull);
    require(r->active, "recording failed to begin");
    try {
      return put(c);
    } catch (...) {
      r->recorder.finishRecordingAsPicture();
      r->active = nullptr;
      throw;
    }
  });
}
YORE_EXPORT uint32_t ys_recorder_finish(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto r = get<Recorder>(h);
    require(r->active, "recording not begun");
    auto p = std::make_shared<yore::skia::Picture>();
    // The recording canvas is invalid from here, whatever happens next.
    r->active = nullptr;
    p->picture = r->recorder.finishRecordingAsPicture();
    require(bool(p->picture), "recording produced no picture");
    return put(p);
  });
}
YORE_EXPORT double ys_picture_bytes(uint32_t h) noexcept {
  return boundary<double>(NAN, [&] {
    return double(get<yore::skia::Picture>(h)->picture->approximateBytesUsed());
  });
}
YORE_EXPORT int ys_recorder_keep_text(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    get<Recorder>(h)->keepsText = true;
    return 1;
  });
}
YORE_EXPORT uint32_t ys_pdf_create(const char *title) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(title, "a PDF needs a title");
    auto file = std::make_shared<PdfFile>();
    auto metadata = SkPDF::JPEG::MetadataWithCallbacks();
    metadata.fTitle = SkString(title);
    // What has no PDF form (a blur, some blends) is drawn as a picture.
    metadata.fRasterDPI = 300;
    file->document = SkPDF::MakeDocument(&file->stream, metadata);
    require(bool(file->document), "PDF export is not available: this Skia library was built without it");
    return put(file);
  });
}
YORE_EXPORT uint32_t ys_pdf_page(uint32_t h, float width,
                                 float height) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto file = get<PdfFile>(h);
    require(bool(file->document), "the PDF is finished");
    require(!file->active, "a page is already open");
    require(std::isfinite(width) && std::isfinite(height) && width > 0 &&
                height > 0,
            "invalid page size");
    auto c = std::make_shared<Canvas>();
    c->pdf = file;
    c->generation = ++file->generation;
    file->active = file->document->beginPage(width, height);
    require(file->active, "the page failed to begin");
    return put(c);
  });
}
YORE_EXPORT int ys_pdf_link(uint32_t h, const float *bounds, size_t n,
                            const char *url) noexcept {
  return boundary<int>(-1, [&] {
    auto file = get<PdfFile>(h);
    require(file->active, "no page is open");
    require(url, "a link needs an address");
    auto address = SkData::MakeWithCString(url);
    SkAnnotateRectWithURL(file->active, rect(bounds, n), address.get());
    return 1;
  });
}
YORE_EXPORT int ys_pdf_end_page(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto file = get<PdfFile>(h);
    require(file->active, "no page is open");
    file->active = nullptr;
    file->document->endPage();
    return 1;
  });
}
YORE_EXPORT uint32_t ys_pdf_finish(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto file = get<PdfFile>(h);
    require(bool(file->document), "the PDF is finished");
    require(!file->active, "a page is still open");
    file->document->close();
    file->document.reset();
    auto b = std::make_shared<Bytes>();
    b->data = file->stream.detachAsData();
    return put(b);
  });
}
YORE_EXPORT int ys_canvas_picture(uint32_t h, uint32_t picture) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<yore::skia::Picture>(picture);
    canvas(h)->drawPicture(p->picture);
    return 1;
  });
}
YORE_EXPORT int ys_canvas_matrix(uint32_t h, float *values, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(values && n >= 9 * sizeof(float), "short matrix span");
    // Row-major [scaleX, skewX, transX, skewY, scaleY, transY, p0, p1, p2],
    // CanvasKit's getTotalMatrix order.
    canvas(h)->getLocalToDeviceAs3x3().get9(values);
    return 1;
  });
}

// ---------------------------------------------------------------------------
// The host's own fonts: CoreText on Apple systems, fontconfig on Linux.
// ---------------------------------------------------------------------------
namespace yore::skia {
sk_sp<SkFontMgr> systemFontManager() {
#ifdef __APPLE__
  auto system = SkFontMgr_New_CoreText(nullptr);
  require(bool(system), "CoreText font manager unavailable");
#else
  auto system = SkFontMgr_New_FontConfig(nullptr, SkFontScanner_Make_FreeType());
  require(bool(system), "fontconfig font manager unavailable");
#endif
  return system;
}

sk_sp<FontCollection> isolatedFonts(const Fonts &fonts) {
  // Typeface is immutable/shareable; provider registries and paragraph caches
  // are not. Each job gets its own registry, collection and fallback manager.
  auto provider = sk_make_sp<TypefaceFontProvider>();
  for (int i = 0; i < fonts.provider->countFamilies(); ++i) {
    SkString family;
    fonts.provider->getFamilyName(i, &family);
    auto styles = fonts.provider->createStyleSet(i);
    for (int j = 0; j < styles->count(); ++j)
      provider->registerTypeface(styles->createTypeface(j), family);
  }
  auto collection = sk_make_sp<FontCollection>();
  collection->setAssetFontManager(provider);
  if (fonts.systemFallback) {
    auto system = systemFontManager();
    collection->setDefaultFontManager(std::move(system));
    collection->enableFontFallback();
  } else collection->disableFontFallback();
  return collection;
}
} // namespace yore::skia

// Private host font service. Registered asset families retain precedence;
// The system manager supplies only characters absent from those authored stacks.
YORE_EXPORT uint32_t ys_fonts_create_system() noexcept {
  return boundary<uint32_t>(0, [] {
    auto fonts = std::make_shared<Fonts>();
    auto system = systemFontManager();
    fonts->collection->setDefaultFontManager(std::move(system));
    fonts->collection->enableFontFallback();
    fonts->systemFallback = true;
    return put(fonts);
  });
}

// Named document fonts are explicitly admitted under a private alias. Never let
// the system manager's missing-name fallback masquerade as a successfully resolved family.
YORE_EXPORT int ys_fonts_register_system(uint32_t h, const char *family,
                                         const char *alias) noexcept {
  return boundary<int>(-1, [&] {
    require(family && *family && alias && *alias, "invalid system font family or alias");
    auto fonts = get<Fonts>(h);
    require(fonts->systemFallback, "system font registration requires opt-in");
    require(fonts->provider->matchFamily(alias)->count() == 0,
            "font alias already registered");
    auto system = systemFontManager();
    auto styles = system->matchFamily(family);
    if (styles->count() == 0) return 0;
    // Prepare a replacement registry before publishing any newly admitted face.
    auto provider = sk_make_sp<TypefaceFontProvider>();
    for (int i = 0; i < fonts->provider->countFamilies(); ++i) {
      SkString name;
      fonts->provider->getFamilyName(i, &name);
      auto existing = fonts->provider->createStyleSet(i);
      for (int j = 0; j < existing->count(); ++j)
        provider->registerTypeface(existing->createTypeface(j), name);
    }
    for (int i = 0; i < styles->count(); ++i) {
      auto face = styles->createTypeface(i);
      require(bool(face), "system family face unavailable");
      provider->registerTypeface(std::move(face), SkString(alias));
    }
    fonts->collection->clearCaches();
    fonts->collection->setAssetFontManager(provider);
    fonts->provider = std::move(provider);
    return 1;
  });
}

// ---------------------------------------------------------------------------
// Internal C ABI bridge for yore-native Rust modules (hidden visibility)
// ---------------------------------------------------------------------------
namespace {
struct ForeignObject : Object {
  uint32_t tag = 0;
  void *ptr = nullptr;
  void (*dropFn)(void *) = nullptr;
  const char *(*validateReleaseFn)(void *) = nullptr;

  void validateRelease() override {
    if (validateReleaseFn) {
      if (const char *msg = validateReleaseFn(ptr)) require(false, msg);
    }
  }
  ~ForeignObject() override {
    if (dropFn && ptr) dropFn(ptr);
  }
};

struct RustHost : Host {
  void *rustHost = nullptr;
  void (*dropFn)(void *) = nullptr;
  GrDirectContext *grCtx = nullptr;
  uint64_t deviceId = 0;
  void (*flushFn)(void *rustHost, void *skSurface) = nullptr;

  GrDirectContext *gpu() override { return grCtx; }
  uint64_t gpuDeviceId() override { return deviceId; }
  void flush(SkSurface *surface) override {
    if (flushFn) flushFn(rustHost, surface);
  }
  ~RustHost() override {
    if (dropFn && rustHost) dropFn(rustHost);
  }
};

struct RustSurface : Surface {
  void *frameCtx = nullptr;
  void (*onEnd)(void *) = nullptr;
  void (*onDrop)(void *) = nullptr;

  void end() override {
    if (ended) return;
    Surface::end();
    if (onEnd && frameCtx) onEnd(frameCtx);
  }
  ~RustSurface() override {
    end();
    if (onDrop && frameCtx) onDrop(frameCtx);
  }
};
} // namespace

// --- Compiled-program cache (#2905) -----------------------------------------
//
// Ganesh compiles a GPU program the first time a frame draws something that
// needs it: on Metal, an MSL library and a render pipeline, synchronously in
// the flush. The OS caches those compiles per executable, so after an install
// or an update the first window, the first scroll and every new kind of draw
// stall the frame that meets them (macOS, real Metal: a 360–410 ms first
// frame and 88–99 ms scroll frames; warm, 8–29 and 6 ms).
//
// This keeps every program Ganesh compiles in a file in the app's cache
// directory (kept across updates), and precompiles the stored ones a few at a
// time while the loop is idle (`yore_skia_mtl_context_precompile`, called by
// the idle wait), so they are ready before an interactive frame needs them.
// `YORE_SKIA_PROGRAM_CACHE_DEBUG=1` logs loads, stores and precompiles as
// `[skia-programs]`.
#include "include/core/SkMilestone.h"
#include "include/gpu/ganesh/GrContextOptions.h"
#include "include/gpu/ganesh/GrDirectContext.h"
#ifdef __APPLE__
#include "src/core/SkReadBuffer.h"
#include "src/gpu/ganesh/GrPersistentCacheUtils.h"
#include "src/sksl/SkSLProgramSettings.h"
#include "src/sksl/codegen/SkSLNativeShader.h"
#include "src/sksl/ir/SkSLProgram.h"
#include <objc/message.h>
#include <objc/runtime.h>
#include <TargetConditionals.h>
#endif
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <deque>
#include <memory>
#include <mutex>
#include <pthread.h>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

// Metal only: GL has no such cache here yet, and the driver keeps its own.
#ifdef __APPLE__
extern "C" void *objc_autoreleasePoolPush(void);
extern "C" void objc_autoreleasePoolPop(void *pool);

namespace {

// --- Program files -----------------------------------------------------------
//
// The app's cache and the linked seed have the same form: this header, then
// `[key length][data length][checksum][key][data]` records. A file another
// build wrote is refused whole, since a key means nothing to another Skia, and
// reading stops at a damaged record: Metal ends the process on a pipeline
// description it finds wrong.
constexpr uint32_t kProgramFileMagic = 0x43505359;  // "YSPC"
constexpr uint32_t kProgramFileFormat = 2;
// The first four bytes of vendor/skia/manifest.json's commit
// (program-seed.test.ts holds them together): two Skia commits can share a
// milestone and still build other programs for a key.
constexpr uint32_t kSkiaRevision = 0xe2def78f;
constexpr size_t kProgramFileHeader = 16;
constexpr size_t kProgramRecordHeader = 12;

using Program = std::pair<sk_sp<SkData>, sk_sp<SkData>>;

struct ProgramFile {
  bool found = false;
  bool valid = false;  // this build's header
  size_t size = 0;     // of the file
  size_t bytes = 0;    // of the whole records read
  std::vector<Program> records;
};

// FNV-1a over the key and the data.
uint32_t programChecksum(const SkData &key, const SkData &data) {
  uint32_t hash = 0x811c9dc5;
  for (const SkData *part : {&key, &data})
    for (size_t i = 0; i < part->size(); i++) hash = (hash ^ part->bytes()[i]) * 0x01000193;
  return hash;
}

// The records of a program file's bytes, copied out of them.
ProgramFile parsePrograms(const std::string &bytes) {
  ProgramFile result;
  result.found = true;
  result.size = bytes.size();
  size_t at = 0;
  auto take = [&](void *out, size_t size) {
    if (bytes.size() - at < size) return false;
    memcpy(out, bytes.data() + at, size);
    at += size;
    return true;
  };
  uint32_t header[4] = {0, 0, 0, 0};
  result.valid = take(header, sizeof header) && header[0] == kProgramFileMagic &&
                 header[1] == kProgramFileFormat && header[2] == SK_MILESTONE &&
                 header[3] == kSkiaRevision;
  uint32_t record[3];  // key length, data length, checksum
  while (result.valid && take(record, sizeof record)) {
    auto [keyLen, dataLen, checksum] = record;
    if (keyLen == 0 || keyLen > (1u << 20) || dataLen > (8u << 20)) break;
    if (bytes.size() - at < size_t{keyLen} + dataLen) break;
    auto key = SkData::MakeWithCopy(bytes.data() + at, keyLen);
    auto data = SkData::MakeWithCopy(bytes.data() + at + keyLen, dataLen);
    at += size_t{keyLen} + dataLen;
    if (programChecksum(*key, *data) != checksum) break;
    result.records.emplace_back(std::move(key), std::move(data));
    result.bytes += kProgramRecordHeader + keyLen + dataLen;
  }
  return result;
}

ProgramFile readProgramFile(const std::string &path) {
  FILE *f = fopen(path.c_str(), "rb");
  if (!f) return {};
  std::string bytes;
  char chunk[1 << 16];
  while (size_t read = fread(chunk, 1, sizeof chunk, f)) bytes.append(chunk, read);
  fclose(f);
  return parsePrograms(bytes);
}

std::string programKey(const SkData &key) {
  return std::string(static_cast<const char *>(key.data()), key.size());
}

bool programDebug() {
  const char *debug = getenv("YORE_SKIA_PROGRAM_CACHE_DEBUG");
  return debug && strcmp(debug, "1") == 0;
}

// --- Warming the OS's Metal cache at launch (#2927) --------------------------
//
// The idle precompile below runs only once the loop is idle, and a launch has
// no idle time before its first frames: they compiled every program cold.
// Metal keeps what it compiles per executable, keyed by the source and the
// pipeline description, so a compile any thread made answers the same compile
// on another at once. So at launch, background threads each make a Ganesh
// context of their own on the app's device and precompile programs into it,
// as the idle step does (the MSL libraries, then the pipeline build that
// Ganesh starts and does not wait for). Those contexts are thrown away;
// Metal's cache is what they leave. A context is never shared across threads.
//
// What they compile: the programs this app stored in an earlier run, then the
// ones linked into this library (the seed, programs.bin beside this file)
// that it has not stored, so a fresh install warms up too. A seed is only
// ever warmed, never given to a frame as its program: Ganesh still builds the
// frame's own source, so a seed can cost a wasted compile and nothing else.
//
// The first program goes alone. Metal's compiler sets itself up on its first
// compile (hundreds of milliseconds with a cold cache), and threads that all
// start there make the frame wait behind each of them. On the iPad Simulator
// four such threads made a cold first frame 1.1-1.6 s, against 0.7 s with no
// warm-up at all.
//
// The records go in file order, which is the order a run first drew with
// them. The iOS executable starts this before UIKit (entry.c), so it runs
// beside the whole launch; elsewhere the first Metal app does.
// `YORE_SKIA_PROGRAM_WARM=<threads>` sets the thread count (0 turns the
// warm-up off); `YORE_SKIA_PROGRAM_CACHE_DEBUG=1` logs it.

// Wall-clock milliseconds, to line debug lines up with the launch trace's
// `wallMs` (YORE_NATIVE_LAUNCH_TRACE).
double wallMs() {
  return std::chrono::duration<double, std::milli>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

struct WarmJob {
  std::string cachePath;
  std::string seed;  // a program file's bytes
  void *device = nullptr;  // retained for the job
  int threads = 0;
  std::vector<Program> records;  // the first thread's, before it starts others
  std::atomic<size_t> next{0};
  std::atomic<size_t> warmed{0};
  std::atomic<int> running{0};
  std::atomic<bool> cancelled{false};
  std::chrono::steady_clock::time_point start;
  bool debug = false;
  ~WarmJob() { SkCFSafeRelease(device); }
};

// `[device newCommandQueue]` (+1), from C++.
void *newCommandQueue(void *device) {
  using Send = void *(*)(void *, SEL);
  return reinterpret_cast<Send>(objc_msgSend)(device, sel_registerName("newCommandQueue"));
}

// Whether this device's compiler builds `source`'s function `name`, with the
// options Skia compiles it with (GrCompileMtlShaderLibrary), so Skia's own
// compile after it is Metal's cached one.
bool compilesShader(void *device, const std::string &source, const char *name) {
  auto send = [](void *to, const char *selector, auto... args) {
    using Send = void *(*)(void *, SEL, decltype(args)...);
    return reinterpret_cast<Send>(objc_msgSend)(to, sel_registerName(selector), args...);
  };
  void *string = objc_getClass("NSString");
  void *options = send(send(objc_getClass("MTLCompileOptions"), "alloc"), "init");
  send(options, "setLanguageVersion:", static_cast<unsigned long>(2 << 16));  // MSL 2.0
  void *library = send(device, "newLibraryWithSource:options:error:",
                       send(string, "stringWithUTF8String:", source.c_str()), options,
                       static_cast<void **>(nullptr));
  void *function = library ? send(library, "newFunctionWithName:",
                                  send(string, "stringWithUTF8String:", name))
                           : nullptr;
  bool compiled = function != nullptr;
  if (function) send(function, "release");
  if (library) send(library, "release");
  send(options, "release");
  return compiled;
}

// Whether both of a stored program's shaders compile here. Skia builds the
// pipeline without asking, and Metal ends the process on one that has no
// function; a seed comes from another machine.
bool compilesProgram(void *device, const SkData &data) {
  SkReadBuffer reader(data.data(), data.size());
  if (GrPersistentCacheUtils::GetType(&reader) != SkSetFourByteTag('M', 'S', 'L', ' '))
    return false;
  SkSL::NativeShader shaders[kGrShaderTypeCount];
  SkSL::Program::Interface interfaces[kGrShaderTypeCount];
  SkSL::ProgramSettings settings;
  GrPersistentCacheUtils::ShaderMetadata meta;
  meta.fSettings = &settings;
  return GrPersistentCacheUtils::UnpackCachedShaders(&reader, shaders, /*areShadersBinary=*/false,
                                                     interfaces, kGrShaderTypeCount, &meta) &&
         compilesShader(device, shaders[kVertex_GrShaderType].fText, "vertexMain") &&
         compilesShader(device, shaders[kFragment_GrShaderType].fText, "fragmentMain");
}

void readWarmPrograms(WarmJob &job) {
  ProgramFile stored = readProgramFile(job.cachePath);
  size_t mine = stored.records.size();
  job.records = std::move(stored.records);
  ProgramFile seed = job.seed.empty() ? ProgramFile{} : parsePrograms(job.seed);
  job.seed = {};
  std::unordered_set<std::string> known;
  for (const Program &program : job.records) known.insert(programKey(*program.first));
  for (Program &program : seed.records)
    if (known.insert(programKey(*program.first)).second) job.records.push_back(std::move(program));
  if (!job.debug) return;
  if (seed.found && !seed.valid)
    fprintf(stderr, "[skia-programs] another build's seed: ignored\n");
  fprintf(stderr, "[skia-programs] warming %zu programs (%zu from the seed) on %d threads (wall %.0f)\n",
          job.records.size(), job.records.size() - mine, job.threads, wallMs());
}

void warmPrograms(std::shared_ptr<WarmJob> job, int thread) {
  // The first frame waits for these.
  pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0);
  if (thread == 0) readWarmPrograms(*job);
  size_t mine = 0;
  if (!job->records.empty()) {
    GrMtlBackendContext backend;
    backend.fDevice.reset(SkCFSafeRetain(job->device));
    backend.fQueue.reset(newCommandQueue(job->device));
    sk_sp<GrDirectContext> ctx =
        backend.fQueue ? GrDirectContexts::MakeMetal(backend) : nullptr;
    while (ctx && !job->cancelled.load(std::memory_order_acquire)) {
      size_t index = job->next.fetch_add(1, std::memory_order_acq_rel);
      if (index >= job->records.size()) break;
      void *pool = objc_autoreleasePoolPush();
      const Program &program = job->records[index];
      if (compilesProgram(job->device, *program.second))
        ctx->precompileShader(*program.first, *program.second);
      else if (job->debug)
        fprintf(stderr, "[skia-programs] program %zu does not compile here: skipped\n", index);
      objc_autoreleasePoolPop(pool);
      job->warmed.fetch_add(1, std::memory_order_acq_rel);
      mine++;
      if (thread == 0 && index == 0) {
        int others = std::min(job->threads, static_cast<int>(job->records.size())) - 1;
        for (int i = 1; i <= others; i++) {
          job->running.fetch_add(1, std::memory_order_acq_rel);
          std::thread(warmPrograms, job, i).detach();
        }
      }
    }
    if (ctx) ctx->releaseResourcesAndAbandonContext();
  }
  bool last = job->running.fetch_sub(1, std::memory_order_acq_rel) == 1;
  if (job->debug) {
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() -
                                                          job->start)
                    .count();
    fprintf(stderr,
            "[skia-programs] warm thread %d: %zu programs, done at %.1f ms%s (wall %.0f)\n",
            thread, mine, ms, last ? " (the last)" : "", wallMs());
  }
}

// The process's warm-up: one, whichever asks first (the executable's entry or
// the first Metal app). A cancelled one can be followed by another.
std::mutex warmLock;
std::shared_ptr<WarmJob> warmJob;

std::shared_ptr<WarmJob> currentWarmJob() {
  std::lock_guard<std::mutex> guard(warmLock);
  return warmJob;
}

void startWarmJob(const void *device, const char *cachePath, const void *seed, size_t seedSize) {
  std::lock_guard<std::mutex> guard(warmLock);
  if (!device || !cachePath || !*cachePath) return;
  if (warmJob && !warmJob->cancelled.load(std::memory_order_acquire)) return;
  unsigned cores = std::max(1u, std::thread::hardware_concurrency());
#if TARGET_OS_IPHONE
  // More threads finish sooner but keep the frame's own compiles waiting:
  // four made the Simulator's first frame half as long again as two did.
  constexpr unsigned kMostThreads = 2;
#else
  constexpr unsigned kMostThreads = 4;
#endif
  int threads = static_cast<int>(std::clamp(cores / 2, 1u, kMostThreads));
  if (const char *value = getenv("YORE_SKIA_PROGRAM_WARM")) threads = atoi(value);
  if (threads <= 0) return;
  auto job = std::make_shared<WarmJob>();
  job->cachePath = cachePath;
  if (seed) job->seed.assign(static_cast<const char *>(seed), seedSize);
  job->device = const_cast<void *>(SkCFSafeRetain(device));
  job->threads = threads;
  job->start = std::chrono::steady_clock::now();
  job->debug = programDebug();
  job->running.store(1, std::memory_order_release);
  std::thread(warmPrograms, job, 0).detach();
  warmJob = job;
}

class ProgramCache final : public GrContextOptions::PersistentCache {
 public:
  // A full file stops growing: what it holds still precompiles.
  static constexpr size_t kMaxBytes = 16u << 20;

  explicit ProgramCache(std::string path) : path_(std::move(path)) {
    debug_ = programDebug();
    warm_ = currentWarmJob();
    read();
  }

  ~ProgramCache() override {
    if (warm_) warm_->cancelled.store(true, std::memory_order_release);
  }

  // Skia asks only when a frame needs a program its context has not
  // compiled: a hit is a stored program compiled inside that frame.
  sk_sp<SkData> load(const SkData &key) override {
    auto it = entries_.find(programKey(key));
    if (it == entries_.end()) return nullptr;
    if (debug_) {
      loaded_++;
      size_t warmed = warm_ ? warm_->warmed.load(std::memory_order_acquire) : 0;
      fprintf(stderr,
              "[skia-programs] a frame compiled stored program %zu (warmed %zu, wall %.0f)\n",
              loaded_, warmed, wallMs());
    }
    return it->second;
  }

  void store(const SkData &key, const SkData &data, const SkString &description) override {
    std::string k = programKey(key);
    if (entries_.count(k)) return;
    entries_[k] = SkData::MakeWithCopy(data.data(), data.size());
    stored_++;
    if (debug_) {
      std::string first(description.c_str());
      first = first.substr(0, first.find('\n'));
      fprintf(stderr, "[skia-programs] stored #%zu (%zu bytes): %s\n", stored_, data.size(),
              first.c_str());
    }
    append(key, data);
  }

  /** Precompiles stored programs until `budgetMs` passes; returns how many
   *  are left. */
  int precompile(GrDirectContext *ctx, double budgetMs) {
    if (pending_.empty()) return 0;
    // While the warm-up threads compile, this would only compile the same
    // programs again on the main thread: the idle step waits for them, and
    // then costs little.
    if (warm_ && warm_->running.load(std::memory_order_acquire) > 0) return 0;
    auto start = std::chrono::steady_clock::now();
    size_t done = 0;
    while (!pending_.empty()) {
      auto [key, data] = pending_.front();
      pending_.pop_front();
      ctx->precompileShader(*key, *data);
      done++;
      double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() -
                                                            start)
                      .count();
      if (ms >= budgetMs) break;
    }
    if (debug_) {
      double ms =
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start)
              .count();
      fprintf(stderr, "[skia-programs] precompiled %zu in %.1f ms, %zu left\n", done, ms,
              pending_.size());
    }
    return static_cast<int>(pending_.size());
  }

 private:
  void read() {
    ProgramFile file = readProgramFile(path_);
    if (!file.found) {
      if (debug_) fprintf(stderr, "[skia-programs] no cache at %s\n", path_.c_str());
      return;
    }
    for (Program &program : file.records) {
      if (!entries_.emplace(programKey(*program.first), program.second).second) continue;
      pending_.push_back(std::move(program));
    }
    bytes_ = file.bytes;
    // A file from another build starts again; a torn last record goes, so
    // appends follow whole ones.
    if (!file.valid)
      remove(path_.c_str());
    else if (file.size != kProgramFileHeader + bytes_)
      rewrite();
    if (debug_)
      fprintf(stderr, "[skia-programs] loaded %zu from %s%s\n", pending_.size(), path_.c_str(),
              file.valid ? "" : " (another build's file: dropped)");
  }

  // A record cut short by an ended process: rewrite what was read whole.
  void rewrite() {
    std::string tmp = path_ + ".tmp";
    FILE *out = fopen(tmp.c_str(), "wb");
    if (!out) return;
    writeHeader(out);
    for (auto &[key, data] : pending_) writeRecord(out, *key, *data);
    fclose(out);
    rename(tmp.c_str(), path_.c_str());
    if (debug_) fprintf(stderr, "[skia-programs] rewrote %zu whole records\n", pending_.size());
  }

  static void writeHeader(FILE *f) {
    uint32_t header[4] = {kProgramFileMagic, kProgramFileFormat, SK_MILESTONE, kSkiaRevision};
    fwrite(header, 4, 4, f);
  }

  static void writeRecord(FILE *f, const SkData &key, const SkData &data) {
    uint32_t header[3] = {static_cast<uint32_t>(key.size()), static_cast<uint32_t>(data.size()),
                          programChecksum(key, data)};
    fwrite(header, 4, 3, f);
    fwrite(key.data(), 1, key.size(), f);
    fwrite(data.data(), 1, data.size(), f);
  }

  void append(const SkData &key, const SkData &data) {
    size_t record = kProgramRecordHeader + key.size() + data.size();
    if (bytes_ + record > kMaxBytes) return;
    bool fresh = bytes_ == 0;
    FILE *f = fopen(path_.c_str(), fresh ? "wb" : "ab");
    if (!f) return;
    if (fresh) writeHeader(f);
    writeRecord(f, key, data);
    fclose(f);
    bytes_ += record;
  }

  std::string path_;
  bool debug_ = false;
  size_t bytes_ = 0;
  size_t stored_ = 0;
  std::unordered_map<std::string, sk_sp<SkData>> entries_;
  std::deque<std::pair<sk_sp<SkData>, sk_sp<SkData>>> pending_;
  std::shared_ptr<WarmJob> warm_;
  size_t loaded_ = 0;
};

// Each context's cache, deleted when Skia destroys the context.
std::unordered_map<const GrDirectContext *, ProgramCache *> programCaches;

void deleteProgramCache(GrDirectContextDestroyedContext cache) {
  auto *owned = static_cast<ProgramCache *>(cache);
  for (auto it = programCaches.begin(); it != programCaches.end(); ++it) {
    if (it->second == owned) {
      programCaches.erase(it);
      break;
    }
  }
  delete owned;
}

}  // namespace
#endif

extern "C" {

void yore_skia_clear_error(void) noexcept { error[0] = 0; }

void yore_skia_set_error(const char *msg) noexcept {
  snprintf(error.data(), error.size(), "%s", msg ? msg : "native error");
}

uint32_t yore_skia_bytes_put(const uint8_t *data, size_t len, const char *failMsg) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto result = std::make_shared<Bytes>();
    result->data = SkData::MakeWithCopy(data, len);
    require(bool(result->data), failMsg ? failMsg : "bytes copy failed");
    return put(result);
  });
}

uint32_t yore_skia_foreign_put(uint32_t tag, void *ptr, void (*dropFn)(void *),
                               const char *(*validateReleaseFn)(void *)) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto obj = std::make_shared<ForeignObject>();
    obj->tag = tag;
    obj->ptr = ptr;
    obj->dropFn = dropFn;
    obj->validateReleaseFn = validateReleaseFn;
    return put(obj);
  });
}

void *yore_skia_foreign_get(uint32_t h, uint32_t expectedTag) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto obj = get<ForeignObject>(h);
    require(obj->tag == expectedTag, "wrong handle type");
    return obj->ptr;
  });
}

int yore_skia_handle_erase(uint32_t h) noexcept {
  return static_cast<int>(handles.erase(h));
}

uint32_t yore_skia_host_put(void *rustHost, void (*dropFn)(void *), void *grCtx,
                            uint64_t gpuDeviceId,
                            void (*flushFn)(void *, void *)) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto obj = std::make_shared<RustHost>();
    obj->rustHost = rustHost;
    obj->dropFn = dropFn;
    obj->grCtx = static_cast<GrDirectContext *>(grCtx);
    obj->deviceId = gpuDeviceId;
    obj->flushFn = flushFn;
    return put(obj);
  });
}

void *yore_skia_host_get(uint32_t h) noexcept {
  return boundary<void *>(nullptr, [&] { return get<RustHost>(h)->rustHost; });
}

size_t yore_skia_host_use_count(uint32_t h) noexcept {
  auto it = handles.find(h);
  if (it == handles.end()) return 0;
  return static_cast<size_t>(it->second.use_count());
}

void yore_skia_host_detach_ctx(uint32_t h) noexcept {
  auto it = handles.find(h);
  if (it == handles.end()) return;
  if (auto host = std::dynamic_pointer_cast<RustHost>(it->second)) {
    host->grCtx = nullptr;
  }
}

#ifdef __APPLE__
void yore_skia_mtl_programs_warm(const void *mtlDevice, const char *cachePath, const void *seed,
                                 size_t seedSize) noexcept {
  boundary<int>(0, [&] {
    startWarmJob(mtlDevice, cachePath, seed, seedSize);
    return 0;
  });
}

void *yore_skia_mtl_context_create(const void *mtlDevice, const void *mtlQueue,
                                   const char *programCachePath) noexcept {
  return boundary<void *>(nullptr, [&] {
    GrMtlBackendContext backend;
    backend.fDevice.reset(SkCFSafeRetain(mtlDevice));
    backend.fQueue.reset(SkCFSafeRetain(mtlQueue));
    GrContextOptions options;
    ProgramCache *cache = nullptr;
    if (programCachePath && *programCachePath) {
      cache = new ProgramCache(programCachePath);
      options.fPersistentCache = cache;
      options.fContextDeleteContext = cache;
      options.fContextDeleteProc = deleteProgramCache;
    }
    auto ctx = GrDirectContexts::MakeMetal(backend, options);
    // A context that failed to start never calls the delete proc.
    if (!ctx) delete cache;
    require(bool(ctx), "Skia Metal unavailable");
    ctx->setResourceCacheLimit(256 * 1024 * 1024);
    if (cache) programCaches[ctx.get()] = cache;
    return static_cast<void *>(ctx.release());
  });
}
#else
void *yore_skia_gl_context_create() noexcept {
  return boundary<void *>(nullptr, [&] {
    // The caller made its EGL context current on this thread.
    auto interface = GrGLInterfaces::MakeEGL();
    require(bool(interface), "Skia GL interface unavailable");
    auto ctx = GrDirectContexts::MakeGL(std::move(interface));
    require(bool(ctx), "Skia GL unavailable");
    ctx->setResourceCacheLimit(256 * 1024 * 1024);
    return static_cast<void *>(ctx.release());
  });
}
#endif

#ifdef __APPLE__
int yore_skia_mtl_context_precompile(void *rawCtx, double budgetMs) noexcept {
  if (!rawCtx) return 0;
  auto *ctx = static_cast<GrDirectContext *>(rawCtx);
  auto it = programCaches.find(ctx);
  if (it == programCaches.end() || ctx->abandoned()) return 0;
  return boundary<int>(0, [&] { return it->second->precompile(ctx, budgetMs); });
}
#endif

void yore_skia_gpu_context_destroy(void *rawCtx) noexcept {
  if (!rawCtx) return;
  sk_sp<GrDirectContext> ctx(static_cast<GrDirectContext *>(rawCtx));
  ctx->flushAndSubmit(GrSyncCpu::kYes);
  ctx->releaseResourcesAndAbandonContext();
}

void yore_skia_gpu_context_flush_sync(void *rawCtx) noexcept {
  if (!rawCtx) return;
  auto *ctx = static_cast<GrDirectContext *>(rawCtx);
  if (!ctx->abandoned()) ctx->flushAndSubmit(GrSyncCpu::kYes);
}

void yore_skia_gpu_context_flush_surface(void *rawCtx, void *rawSurface) noexcept {
  if (!rawCtx) return;
  static_cast<GrDirectContext *>(rawCtx)->flushAndSubmit(static_cast<SkSurface *>(rawSurface));
}

int yore_skia_gpu_context_abandoned(void *rawCtx) noexcept {
  if (!rawCtx) return 1;
  return static_cast<GrDirectContext *>(rawCtx)->abandoned() ? 1 : 0;
}

void yore_skia_gpu_context_abandon(void *rawCtx) noexcept {
  if (!rawCtx) return;
  static_cast<GrDirectContext *>(rawCtx)->abandonContext();
}

#ifdef __APPLE__
void *yore_skia_mtl_wrap_texture(void *rawCtx, const void *mtlTexture, int width,
                                 int height) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto *ctx = static_cast<GrDirectContext *>(rawCtx);
    GrMtlTextureInfo texture;
    texture.fTexture.reset(SkCFSafeRetain(mtlTexture));
    auto backend = GrBackendTextures::MakeMtl(width, height, skgpu::Mipmapped::kNo, texture);
    auto surface = SkSurfaces::WrapBackendTexture(
        ctx, backend, kTopLeft_GrSurfaceOrigin, 1, kBGRA_8888_SkColorType,
        SkColorSpace::MakeSRGB(), nullptr);
    require(bool(surface), "output texture wrapping failed");
    return static_cast<void *>(surface.release());
  });
}

void *yore_skia_mtl_wrap_drawable(void *rawCtx, const void *mtlTexture, int width,
                                  int height) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto *ctx = static_cast<GrDirectContext *>(rawCtx);
    GrMtlTextureInfo texture;
    texture.fTexture.reset(SkCFSafeRetain(mtlTexture));
    auto target = GrBackendRenderTargets::MakeMtl(width, height, texture);
    auto surface = SkSurfaces::WrapBackendRenderTarget(
        ctx, target, kTopLeft_GrSurfaceOrigin, kBGRA_8888_SkColorType,
        SkColorSpace::MakeSRGB(), nullptr);
    require(bool(surface), "drawable wrapping failed");
    return static_cast<void *>(surface.release());
  });
}
#else
/** The caller changed GL state behind Skia's back (its own blit, an import). */
void yore_skia_gl_reset_state(void *rawCtx) noexcept {
  if (rawCtx) static_cast<GrDirectContext *>(rawCtx)->resetContext();
}

/** A render target over framebuffer `fbo` (0: the window's own), whose rows
 *  run bottom-up as GL's do unless `topLeft`. */
void *yore_skia_gl_wrap_framebuffer(void *rawCtx, uint32_t fbo, uint32_t format, int width,
                                    int height, int topLeft) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto *ctx = static_cast<GrDirectContext *>(rawCtx);
    GrGLFramebufferInfo info;
    info.fFBOID = fbo;
    info.fFormat = format;
    auto target = GrBackendRenderTargets::MakeGL(width, height, 0, 8, info);
    auto surface = SkSurfaces::WrapBackendRenderTarget(
        ctx, target, topLeft ? kTopLeft_GrSurfaceOrigin : kBottomLeft_GrSurfaceOrigin,
        kRGBA_8888_SkColorType, SkColorSpace::MakeSRGB(), nullptr);
    require(bool(surface), "framebuffer wrapping failed");
    return static_cast<void *>(surface.release());
  });
}

/** A surface drawing into the caller's GL_TEXTURE_2D `texture` (RGBA8). */
void *yore_skia_gl_wrap_texture(void *rawCtx, uint32_t texture, int width, int height) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto *ctx = static_cast<GrDirectContext *>(rawCtx);
    GrGLTextureInfo info;
    info.fTarget = 0x0DE1; // GL_TEXTURE_2D
    info.fID = texture;
    info.fFormat = 0x8058; // GL_RGBA8
    auto backend = GrBackendTextures::MakeGL(width, height, skgpu::Mipmapped::kNo, info);
    auto surface = SkSurfaces::WrapBackendTexture(ctx, backend, kBottomLeft_GrSurfaceOrigin, 0,
                                                  kRGBA_8888_SkColorType,
                                                  SkColorSpace::MakeSRGB(), nullptr);
    require(bool(surface), "output texture wrapping failed");
    return static_cast<void *>(surface.release());
  });
}
#endif

void yore_skia_surface_unref(void *rawSurface) noexcept {
  SkSafeUnref(static_cast<SkSurface *>(rawSurface));
}

uint32_t yore_skia_surface_put(uint32_t hostH, void *rawSurface, int isFrame, void *frameCtx,
                               void (*onEnd)(void *), void (*onDrop)(void *)) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto s = std::make_shared<RustSurface>();
    s->frameCtx = frameCtx;
    s->onEnd = onEnd;
    s->onDrop = onDrop;
    s->host = get<Host>(hostH);
    s->surface = sk_ref_sp(static_cast<SkSurface *>(rawSurface));
    s->frame = isFrame != 0;
    return put(s);
  });
}

int yore_skia_surface_is_live(uint32_t surfaceH, const void *expectedRawSurface) noexcept {
  auto it = handles.find(surfaceH);
  if (it == handles.end()) return 0;
  auto current = std::dynamic_pointer_cast<Surface>(it->second);
  if (!current || current->ended || !expectedRawSurface) return 0;
  return current->surface.get() == expectedRawSurface ? 1 : 0;
}

void yore_skia_surface_end_if_present(uint32_t surfaceH) noexcept {
  auto it = handles.find(surfaceH);
  if (it == handles.end()) return;
  if (auto current = std::dynamic_pointer_cast<Surface>(it->second)) current->end();
}

int yore_skia_frame_inspect(uint32_t frameH, void **outFrameCtx, void **outSkSurface,
                            int *outEnded, int *outPresented) noexcept {
  return boundary<int>(0, [&] {
    auto s = get<RustSurface>(frameH);
    require(s->frame, "wrong handle type");
    if (outFrameCtx) *outFrameCtx = s->frameCtx;
    if (outSkSurface) *outSkSurface = s->surface.get();
    if (outEnded) *outEnded = s->ended ? 1 : 0;
    if (outPresented) *outPresented = s->presented ? 1 : 0;
    return 1;
  });
}

void yore_skia_frame_set_presented(uint32_t frameH) noexcept {
  auto it = handles.find(frameH);
  if (it == handles.end()) return;
  if (auto s = std::dynamic_pointer_cast<RustSurface>(it->second)) s->presented = true;
}

int yore_skia_canvas_read_raw(uint32_t h, int x, int y, int w, int ht, uint8_t *pixels,
                              size_t length, int alpha) noexcept {
  return boundary<int>(-1, [&] {
    const auto target = get<Canvas>(h);
    if (target->owner && target->owner->host) mainThread();
    require(alpha == 2 || alpha == 3, "invalid alpha type");
    span(pixels, length, w, ht, size_t(w) * 4);
    return target->target()->readPixels(rgba(w, ht).makeAlphaType(SkAlphaType(alpha)), pixels,
                                        size_t(w) * 4, x, y)
               ? 1
               : 0;
  });
}

int yore_skia_builder_isolate(uint32_t h) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    require(b->pristine, "async isolation must precede builder commands");
    const auto style = b->active().getParagraphStyle();
    auto next = ParagraphBuilder::make(style, isolatedFonts(*b->fonts), SkUnicodes::ICU::Make());
    require(bool(next), "isolated paragraph builder failed");
    b->builder = std::move(next);
    b->isolated = true;
    return 1;
  });
}

void *yore_skia_builder_take_raw(uint32_t h) noexcept {
  return boundary<void *>(nullptr, [&] {
    auto b = get<Builder>(h);
    require(b->isolated, "paragraph job requires isolated font state");
    b->active();
    return static_cast<void *>(b->builder.release());
  });
}

void yore_skia_builder_destroy_raw(void *rawBuilder) noexcept {
  delete static_cast<ParagraphBuilder *>(rawBuilder);
}

void *yore_skia_paragraph_run_job(void *rawBuilder, float width, int mode, char *errBuf,
                                  size_t errCap) noexcept {
  std::unique_ptr<ParagraphBuilder> builder(static_cast<ParagraphBuilder *>(rawBuilder));
  try {
    auto paragraph = builder->Build();
    require(bool(paragraph), "paragraph build failed");
    paragraph->layout(1e6);
    const float intrinsic = paragraph->getMaxIntrinsicWidth();
    paragraph->layout(mode == 1 ? intrinsic : mode == 2 ? std::max(width, intrinsic) : width);
    // Force UTF-16 discovery in the job, not on the first main-thread query.
    std::vector<LineMetrics> lines;
    paragraph->getLineMetrics(lines);
    return static_cast<void *>(paragraph.release());
  } catch (const std::exception &e) {
    if (errBuf && errCap > 0) snprintf(errBuf, errCap, "%s", e.what());
  } catch (...) {
    if (errBuf && errCap > 0) snprintf(errBuf, errCap, "native exception");
  }
  return nullptr;
}

uint32_t yore_skia_paragraph_put_raw(void *rawParagraph) noexcept {
  std::unique_ptr<Paragraph> paragraph(static_cast<Paragraph *>(rawParagraph));
  return boundary<uint32_t>(0, [&] {
    auto text = std::make_shared<Text>();
    const auto handle = put(text);
    text->paragraph = std::move(paragraph);
    return handle;
  });
}

void yore_skia_paragraph_destroy_raw(void *rawParagraph) noexcept {
  delete static_cast<Paragraph *>(rawParagraph);
}

#ifdef __APPLE__
uint32_t yore_skia_borrow_metal_texture(uint32_t hostH, const void *mtlTexture, int width,
                                        int height, const void *retainedMtlEvent,
                                        uint64_t eventValue, int opaque,
                                        void (*releaseFn)(void *), void *releaseCtx,
                                        int *ownershipTransferred) noexcept {
  if (ownershipTransferred) *ownershipTransferred = 0;
  struct EventGuard {
    const void *event;
    ~EventGuard() {
      if (event) CFRelease(event);
    }
  } eventGuard{retainedMtlEvent};
  return boundary<uint32_t>(0, [&]() -> uint32_t {
    auto host = get<Host>(hostH);
    auto semaphore = GrBackendSemaphores::MakeMtl(eventGuard.event, eventValue);
    if (!host->gpu()->wait(1, &semaphore, /*deleteSemaphoresAfterWait=*/false)) {
      // Not waited: Skia did not take the reference; EventGuard releases it.
      throw std::runtime_error("Skia cannot wait on the worker frame");
    }
    // Skia took the retained reference on successful wait.
    eventGuard.event = nullptr;
    GrMtlTextureInfo info;
    info.fTexture.retain(mtlTexture);
    auto backend = GrBackendTextures::MakeMtl(width, height, skgpu::Mipmapped::kNo, info);
    if (ownershipTransferred) *ownershipTransferred = 1;
    auto image = SkImages::BorrowTextureFrom(
        host->gpu(), backend, kBottomLeft_GrSurfaceOrigin, kRGBA_8888_SkColorType,
        opaque ? kOpaque_SkAlphaType : kPremul_SkAlphaType, SkColorSpace::MakeSRGB(),
        releaseFn, releaseCtx);
    // Skia invokes the release callback even when the import fails.
    require(bool(image), "Skia cannot borrow the worker texture");
    auto result = std::make_shared<Image>();
    result->host = std::move(host);
    result->image = std::move(image);
    return put(result);
  });
}
#else
/** An image over a texture the caller owns (a client's dma-buf imported as an
 *  EGLImage). `releaseFn` runs once Skia no longer reads it, and also when
 *  the import fails. `target` is GL_TEXTURE_2D or GL_TEXTURE_EXTERNAL_OES. */
uint32_t yore_skia_borrow_gl_texture(uint32_t hostH, uint32_t texture, uint32_t target,
                                     uint32_t format, int width, int height, int opaque,
                                     int bottomUp, void (*releaseFn)(void *),
                                     void *releaseCtx) noexcept {
  return boundary<uint32_t>(0, [&]() -> uint32_t {
    auto host = get<Host>(hostH);
    GrGLTextureInfo info;
    info.fTarget = target;
    info.fID = texture;
    info.fFormat = format;
    auto backend = GrBackendTextures::MakeGL(width, height, skgpu::Mipmapped::kNo, info);
    auto image = SkImages::BorrowTextureFrom(
        host->gpu(), backend, bottomUp ? kBottomLeft_GrSurfaceOrigin : kTopLeft_GrSurfaceOrigin,
        // One with no alpha channel to Skia: what is in it would be drawn on.
        format == 0x93A1 /* GL_BGRA8_EXT */ ? kBGRA_8888_SkColorType
        : opaque                            ? kRGB_888x_SkColorType
                                            : kRGBA_8888_SkColorType,
        opaque ? kOpaque_SkAlphaType : kPremul_SkAlphaType, SkColorSpace::MakeSRGB(), releaseFn,
        releaseCtx);
    require(bool(image), "Skia cannot borrow the client texture");
    auto result = std::make_shared<Image>();
    result->host = std::move(host);
    result->image = std::move(image);
    return put(result);
  });
}
#endif

} // extern "C"
