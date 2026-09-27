#pragma once

#include <memory>
#include <string>
#include <stdexcept>
#include <utility>

#include <jsi/jsi.h>

#include "JsiSkConverters.h"
#include "JsiSkFont.h"
#include "JsiSkFontMgr.h"
#include "JsiSkFontMgrFactory.h"
#include "JsiSkNativeObjects.h"
#include "JsiSkParagraph.h"
#include "JsiSkParagraphStyle.h"
#include "JsiSkTextStyle.h"
#include "JsiSkTypefaceFontProvider.h"

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdocumentation"

#include "modules/skparagraph/include/ParagraphBuilder.h"

#ifdef __APPLE__
#include "modules/skunicode/include/SkUnicode_libgrapheme.h"
#endif
#if !defined(__APPLE__) || defined(SK_UNICODE_ICU_IMPLEMENTATION)
#include "modules/skunicode/include/SkUnicode_icu.h"
#endif

#pragma clang diagnostic pop

namespace RNSkia {

namespace jsi = facebook::jsi;

namespace para = skia::textlayout;

// Opt-in host policy. PlatformDefault preserves existing hosts' font and
// Unicode selection; ICUSuppliedFonts requires ICU and an explicit font provider.
enum class ParagraphBuilderPolicy { PlatformDefault, ICUSuppliedFonts };

/**
 Implementation of the ParagraphBuilder object in JSI
 */
class JsiSkParagraphBuilder : public JsiSkNativeObject<JsiSkParagraphBuilder> {
public:
  static constexpr const char *CLASS_NAME = "ParagraphBuilder";

  std::shared_ptr<JsiSkParagraph> build() {
    return std::make_shared<JsiSkParagraph>(getContext(), builder());
  }

  void reset() { builder()->Reset(); }

  void addText(std::string text) { builder()->addText(text.c_str()); }

  void addPlaceholder(JsiOptional<double> width, JsiOptional<double> height,
                      JsiOptional<double> alignmentParam,
                      JsiOptional<double> baselineParam,
                      JsiOptional<double> offset) {
    auto alignment = alignmentParam.has_value()
                         ? static_cast<para::PlaceholderAlignment>(
                               *alignmentParam)
                         : para::PlaceholderAlignment::kBaseline;
    auto baseline = baselineParam.has_value()
                        ? static_cast<para::TextBaseline>(*baselineParam)
                        : para::TextBaseline::kAlphabetic;
    para::PlaceholderStyle style(width.value_or(0), height.value_or(0),
                                 alignment, baseline, offset.value_or(0));
    builder()->addPlaceholder(style);
  }

  void pushStyle(para::TextStyle textStyle,
                 JsiOptional<std::shared_ptr<SkPaint>> foreground,
                 JsiOptional<std::shared_ptr<SkPaint>> background) {
    if (foreground.has_value()) {
      textStyle.setForegroundPaint(**foreground);
    }
    if (background.has_value()) {
      textStyle.setBackgroundPaint(**background);
    }
    builder()->pushStyle(textStyle);
  }

  void pop() { builder()->pop(); }

  JSI_HOST_FUNCTION(dispose) {
    _builder.reset();
    _fontCollection.reset();
    return jsi::Value::undefined();
  }

  static void definePrototype(jsi::Runtime &runtime, jsi::Object &prototype) {
    installHostMethod(runtime, prototype, "dispose", &JsiSkParagraphBuilder::dispose);
    installMethod(runtime, prototype, "build", &JsiSkParagraphBuilder::build);
    installMethod(runtime, prototype, "reset", &JsiSkParagraphBuilder::reset);
    installChainableMethod(runtime, prototype, "addText",
                           &JsiSkParagraphBuilder::addText);
    installChainableMethod(runtime, prototype, "addPlaceholder",
                           &JsiSkParagraphBuilder::addPlaceholder);
    installChainableMethod(runtime, prototype, "pushStyle",
                           &JsiSkParagraphBuilder::pushStyle);
    installChainableMethod(runtime, prototype, "pop",
                           &JsiSkParagraphBuilder::pop);
  }

  size_t getMemoryPressure() override { return 1024 * 1024; }

  explicit JsiSkParagraphBuilder(std::shared_ptr<RNSkPlatformContext> context,
                                 para::ParagraphStyle paragraphStyle,
                                 sk_sp<SkFontMgr> fontManager,
                                 ParagraphBuilderPolicy policy =
                                     ParagraphBuilderPolicy::PlatformDefault)
      : JsiSkNativeObject<JsiSkParagraphBuilder>(std::move(context)) {
    _fontCollection = sk_make_sp<para::FontCollection>();
    sk_sp<SkUnicode> unicode;
    if (policy == ParagraphBuilderPolicy::ICUSuppliedFonts) {
      if (fontManager == nullptr) {
        throw std::runtime_error("ICUSuppliedFonts requires a font provider.");
      }
#if !defined(__APPLE__) || defined(SK_UNICODE_ICU_IMPLEMENTATION)
      unicode = SkUnicodes::ICU::Make();
      if (!unicode) {
        throw std::runtime_error("ICUSuppliedFonts could not initialize ICU.");
      }
#else
      throw std::runtime_error("ICUSuppliedFonts requires ICU at build time.");
#endif
      // Match CanvasKit's supplied-provider-only FontCollection; fallback
      // remains enabled within that provider, without system-font injection.
      _fontCollection->setDefaultFontManager(fontManager);
    } else {
      auto fontMgr = JsiSkFontMgrFactory::getFontMgr(getContext());
      _fontCollection->setDefaultFontManager(fontMgr);
      if (fontManager != nullptr) {
        _fontCollection->setAssetFontManager(fontManager);
      }
#ifdef __APPLE__
      unicode = SkUnicodes::Libgrapheme::Make();
#else
      unicode = SkUnicodes::ICU::Make();
#endif
    }
    _fontCollection->enableFontFallback();
    _builder =
        para::ParagraphBuilder::make(paragraphStyle, _fontCollection, unicode);
  }

private:
  para::ParagraphBuilder *builder() const {
    if (!_builder) {
      throw std::runtime_error("Attempted to access a disposed ParagraphBuilder.");
    }
    return _builder.get();
  }

  std::unique_ptr<para::ParagraphBuilder> _builder;
  sk_sp<para::FontCollection> _fontCollection;
};
} // namespace RNSkia
