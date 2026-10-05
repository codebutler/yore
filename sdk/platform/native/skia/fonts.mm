#include "abi.h"
#include "include/ports/SkFontMgr_mac_ct.h"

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
    return put(fonts);
  });
}
