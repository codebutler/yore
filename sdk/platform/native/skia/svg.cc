// SVG documents through Skia's SVG module, for the rich-text editor's
// embedded art (FancyText and Clipart). Text in an SVG is set in the same
// font provider the paragraphs use, shaped with HarfBuzz; the document is
// parsed once and drawn into a box the caller lays out.
#define SK_SHAPER_UNICODE_AVAILABLE
#define SK_SHAPER_HARFBUZZ_AVAILABLE
#include "abi.h"
#include "include/core/SkFontMetrics.h"
#include "include/core/SkStream.h"
#include "modules/skshaper/utils/FactoryHelpers.h"
#include "modules/svg/include/SkSVGDOM.h"
#include "modules/svg/include/SkSVGRenderContext.h"
#include "modules/svg/include/SkSVGSVG.h"

namespace yore::skia {
struct Svg : Object {
  std::shared_ptr<Fonts> fonts;
  sk_sp<SkSVGDOM> dom;
};
} // namespace yore::skia

using namespace yore::skia;

YORE_EXPORT uint32_t ys_svg_make(uint32_t fonts, const uint8_t *bytes,
                                 size_t n) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(bytes && n, "missing SVG document");
    auto owner = get<Fonts>(fonts);
    SkMemoryStream stream(bytes, n, false);
    auto dom = SkSVGDOM::Builder()
                   .setFontManager(owner->provider)
                   .setTextShapingFactory(
                       sk_make_sp<SkShapers::HarfbuzzFactory>())
                   .make(stream);
    require(bool(dom) && dom->getRoot(), "invalid SVG document");
    auto svg = std::make_shared<Svg>();
    svg->fonts = owner;
    svg->dom = dom;
    return put(svg);
  });
}

// out: the root's width and height as authored (-1 when absent or relative).
YORE_EXPORT int ys_svg_size(uint32_t h, float *out, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(out && n == 2 * sizeof(float), "invalid SVG size output");
    auto root = get<Svg>(h)->dom->getRoot();
    const auto absolute = [](const SkSVGLength &length) {
      return length.unit() == SkSVGLength::Unit::kNumber ||
                     length.unit() == SkSVGLength::Unit::kPX
                 ? length.value()
                 : -1.f;
    };
    out[0] = absolute(root->getWidth());
    out[1] = absolute(root->getHeight());
    return 1;
  });
}

YORE_EXPORT int ys_svg_render(uint32_t c, uint32_t h, float x, float y,
                              float w, float height) noexcept {
  return boundary<int>(-1, [&] {
    require(std::isfinite(x) && std::isfinite(y) && w >= 0 && height >= 0,
            "invalid SVG box");
    auto svg = get<Svg>(h);
    auto *target = canvas(c);
    svg->dom->setContainerSize(SkSize::Make(w, height));
    // The root's own width and height would override the box: the caller has
    // already resolved the size the document is drawn at.
    auto root = svg->dom->getRoot();
    root->setWidth(SkSVGLength(w));
    root->setHeight(SkSVGLength(height));
    SkAutoCanvasRestore restore(target, true);
    target->translate(x, y);
    target->clipRect(SkRect::MakeWH(w, height));
    svg->dom->render(target);
    return 1;
  });
}

// out: ascent, descent and x-height (positive, in pixels) of a family's
// primary face at a size, weight and slant (CSS `vertical-align: middle`
// centres on the x-height).
YORE_EXPORT int ys_font_metrics(uint32_t fonts, const char *family,
                                double size, double weight, double slant,
                                float *out, size_t n) noexcept {
  return boundary<int>(-1, [&] {
    require(family && out && n == 3 * sizeof(float), "invalid font metrics");
    auto owner = get<Fonts>(fonts);
    auto typeface = owner->provider->matchFamilyStyle(
        family, SkFontStyle(int(weight), SkFontStyle::kNormal_Width,
                            SkFontStyle::Slant(int(slant))));
    require(bool(typeface), "unknown font family");
    SkFont font(typeface, size);
    SkFontMetrics metrics;
    font.getMetrics(&metrics);
    out[0] = -metrics.fAscent;
    out[1] = metrics.fDescent;
    out[2] = metrics.fXHeight;
    return 1;
  });
}
