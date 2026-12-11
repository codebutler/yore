#include "include/pathops/SkPathOps.h"
#include "include/effects/SkCornerPathEffect.h"
#include "abi.h"
#include "include/utils/SkParse.h"
#include <cstring>
#include "include/core/SkMesh.h"
#include "include/core/SkBlender.h"
#include "include/gpu/ganesh/SkMeshGanesh.h"
#include "include/gpu/ganesh/SkSurfaceGanesh.h"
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
YORE_EXPORT int ys_paragraph_paint(uint32_t h, uint32_t c, float x,
                                   float y) noexcept {
  return boundary<int>(-1, [&] {
    get<Text>(h)->paragraph->paint(canvas(c), x, y);
    return 1;
  });
}

#include "include/codec/SkCodec.h"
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
    auto p = std::make_shared<Style>();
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
    style.setTextStyle(get<Style>(text)->style);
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
    b->active().pushStyle(get<Style>(style)->style);
    return 1;
  });
}
YORE_EXPORT int ys_builder_push_paint(uint32_t h, uint32_t style,
                                      uint32_t foreground,
                                      uint32_t background) noexcept {
  return boundary<int>(-1, [&] {
    auto b = get<Builder>(h);
    b->pristine = false;
    TextStyle text = get<Style>(style)->style;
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
    auto p = std::make_shared<Picture>();
    // The recording canvas is invalid from here, whatever happens next.
    r->active = nullptr;
    p->picture = r->recorder.finishRecordingAsPicture();
    require(bool(p->picture), "recording produced no picture");
    return put(p);
  });
}
YORE_EXPORT double ys_picture_bytes(uint32_t h) noexcept {
  return boundary<double>(NAN, [&] {
    return double(get<Picture>(h)->picture->approximateBytesUsed());
  });
}
YORE_EXPORT int ys_canvas_picture(uint32_t h, uint32_t picture) noexcept {
  return boundary<int>(-1, [&] {
    auto p = get<Picture>(picture);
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
