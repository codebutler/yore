#include "abi.h"
#include "include/ports/SkFontMgr_mac_ct.h"

namespace yore::skia {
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
    auto system = SkFontMgr_New_CoreText(nullptr);
    require(bool(system), "CoreText font manager unavailable");
    collection->setDefaultFontManager(std::move(system));
    collection->enableFontFallback();
  } else collection->disableFontFallback();
  return collection;
}
}

// Private host font service. Registered asset families retain precedence;
// CoreText supplies only characters absent from those authored stacks.
YORE_EXPORT uint32_t ys_fonts_create_system() noexcept {
  using namespace yore::skia;
  return boundary<uint32_t>(0, [] {
    auto fonts = std::make_shared<Fonts>();
    auto system = SkFontMgr_New_CoreText(nullptr);
    require(bool(system), "CoreText font manager unavailable");
    fonts->collection->setDefaultFontManager(std::move(system));
    fonts->collection->enableFontFallback();
    fonts->systemFallback = true;
    return put(fonts);
  });
}
