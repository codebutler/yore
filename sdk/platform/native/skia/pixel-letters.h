// Pixel faces at 125 %, 150 % and the like.
//
// A pixel face's rows and columns are no whole number of the screen's pixels
// at such a scale, so every stroke has soft sides. Here each letter is fitted
// to the screen: every stroke begins on a whole pixel and strokes of one width
// have one width. Where letters stand, and so every line's length, is as it
// was measured.
#pragma once
#include "abi.h"
#include "include/core/SkBitmap.h"
#include "include/core/SkFont.h"
#include "include/core/SkPathBuilder.h"
#include "include/core/SkTextBlob.h"
#include "include/utils/SkCustomTypeface.h"
#include "modules/skparagraph/src/ParagraphImpl.h"
#include "modules/skparagraph/src/ParagraphPainterImpl.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <optional>
#include <tuple>
#include <vector>

namespace yore::skia {

/** How high a row of a pixel face is, in ems; 0 for any other face. In a pixel
 *  face every line of a letter is level or upright. (VT323's sides bow by
 *  0.004 em, as a tube draws them; a face of round dots begins at 0.01.) */
inline float pixelRow(SkTypeface &face) {
  constexpr float EM = 1000, BOW = 6, SHORTEST = 20;
  SkFont font(sk_ref_sp(&face), EM);
  font.setHinting(SkFontHinting::kNone);
  float row = 0;
  for (const SkUnichar letter : {'g', 'k'}) {
    const SkGlyphID glyph = face.unicharToGlyph(letter);
    const auto shape = glyph ? font.getPath(glyph) : std::nullopt;
    if (!shape || shape->isEmpty())
      return 0;
    std::vector<float> levels;
    SkPath::Iter lines(*shape, true);
    SkPoint at[4];
    for (auto verb = lines.next(at); verb != SkPath::kDone_Verb;
         verb = lines.next(at)) {
      const int count = verb == SkPath::kLine_Verb    ? 2
                        : verb == SkPath::kQuad_Verb  ? 3
                        : verb == SkPath::kConic_Verb ? 3
                        : verb == SkPath::kCubic_Verb ? 4
                                                      : 0;
      if (!count)
        continue;
      SkRect box;
      box.setBounds({at, size_t(count)});
      if (std::min(box.width(), box.height()) > BOW)
        return 0;
      if (box.height() < 1 && box.width() > SHORTEST)
        levels.push_back(box.centerY());
    }
    std::sort(levels.begin(), levels.end());
    for (size_t i = 1; i < levels.size(); ++i) {
      const float step = levels[i] - levels[i - 1];
      if (step > BOW && (row == 0 || step < row))
        row = step;
    }
  }
  return row / EM;
}

/** `shape`, a letter as large as the screen shows it, on whole pixels. `size` is
 *  its font's: an outline many times as large is no letter, and stays as it is,
 *  since any installed font comes here and its picture would take the memory. */
inline SkPath fittedLetter(const SkPath &shape, float size) {
  // The ink of each row of pixels, through the middle of it.
  struct Run {
    float left, width;
    int y;
  };
  constexpr int FINE = 32; // steps to a pixel, sideways
  const SkRect bounds = shape.getBounds();
  if (!(std::max(bounds.width(), bounds.height()) <= 4 * size))
    return shape;
  SkIRect area = bounds.roundOut();
  if (area.isEmpty())
    return SkPath();
  area.outset(1, 1);
  SkBitmap ink;
  if (!ink.tryAllocPixels(SkImageInfo::MakeA8(area.width() * FINE, area.height())))
    return shape;
  ink.eraseColor(SK_ColorTRANSPARENT);
  SkCanvas canvas(ink);
  canvas.scale(FINE, 1);
  canvas.translate(-area.left(), -area.top());
  canvas.drawPath(shape, SkPaint());
  std::vector<Run> runs;
  for (int y = 0; y < area.height(); ++y) {
    const uint8_t *row = ink.getAddr8(0, y);
    int from = -1;
    for (int x = 0; x <= ink.width(); ++x) {
      const bool on = x < ink.width() && row[x] >= 128;
      if (on && from < 0)
        from = x;
      if (!on && from >= 0) {
        runs.push_back({float(from) / FINE + area.left(), float(x - from) / FINE,
                        y + area.top()});
        from = -1;
      }
    }
  }
  // Rows that begin together stay together, bowed sides and all.
  std::vector<float> begins;
  {
    std::vector<float> lefts;
    for (const auto &run : runs)
      lefts.push_back(run.left);
    std::sort(lefts.begin(), lefts.end());
    std::map<float, float> together;
    float first = lefts.empty() ? 0 : lefts.front();
    for (const float left : lefts) {
      if (left - first >= 0.4f)
        first = left;
      together[left] = first;
    }
    for (const auto &run : runs)
      begins.push_back(together[run.left]);
  }
  // The letter may move by a third of a pixel, to where its strokes fit best.
  float best = std::numeric_limits<float>::max();
  std::vector<SkIRect> fitted;
  for (int step = 0; step <= 12; ++step) {
    const float shift = float(step % 2 ? (step + 1) / 2 : -step / 2) / 18;
    float cost = float(runs.size()) * shift * shift / 2;
    std::vector<SkIRect> tried;
    for (size_t i = 0; i < runs.size(); ++i) {
      const Run &run = runs[i];
      const int left = int(std::floor(begins[i] + shift + 0.5f));
      const int width = std::max(1, int(std::floor(run.width + 0.5f)));
      const float off =
          left + width / 2.0f - (run.left + run.width / 2 + shift);
      cost += off * off;
      tried.push_back(SkIRect::MakeXYWH(left, run.y, width, 1));
    }
    if (cost < best - 1e-6f) {
      best = cost;
      fitted = std::move(tried);
    }
  }
  SkPathBuilder letter;
  for (const auto &run : fitted)
    letter.addRect(SkRect::Make(run));
  return letter.detach();
}

/** The fitted letters of the faces this thread draws. */
class PixelLetters {
public:
  static PixelLetters &here() {
    thread_local PixelLetters letters;
    return letters;
  }
  /** The scale the letters are fitted for, or 0 where they are left alone: a
   *  scale the user can choose (whole percents by five), not one a window
   *  passes through as it grows. A PDF or a picture is drawn at 1. */
  static float scale(const SkCanvas &canvas) {
    const SkMatrix to = canvas.getLocalToDeviceAs3x3();
    const float x = to.getScaleX();
    if (to.hasPerspective() || to.getSkewX() != 0 || to.getSkewY() != 0 ||
        std::abs(x - to.getScaleY()) > 1e-4f)
      return 0;
    const float steps = x * 20;
    const bool whole = std::abs(x - std::round(x)) < 1e-3f;
    return x > 1.2f && !whole && std::abs(steps - std::round(steps)) < 2e-3f ? x : 0;
  }
  /** `distance` in whole pixels at `scale`: the fewest that show it. Bold is a
   *  letter drawn twice, and two pixels apart it closes up. */
  static float apart(float distance, float scale) {
    if (distance == 0)
      return 0;
    const float pixels = std::max(1.0f, std::floor(std::abs(distance) * scale + 1e-3f));
    return std::copysign(pixels / scale, distance);
  }
  /** Whether letters of `font` are fitted at `scale`. */
  bool fits(const SkFont &font, float scale) {
    // Under 1.15 pixels to a row a crowded letter (@, M) closes up.
    constexpr float LEAST = 1.15f, LARGEST = 64;
    const float size = font.getSize() * scale;
    if (scale == 0 || size > LARGEST || font.isEmbolden() ||
        font.getSkewX() != 0 || font.getScaleX() != 1)
      return false;
    SkTypeface *face = font.getTypeface();
    const auto [found, fresh] = rows.try_emplace(face->uniqueID(), 0);
    if (fresh)
      found->second = pixelRow(*face);
    return found->second * size >= LEAST;
  }
  void draw(SkCanvas &canvas, const SkTextBlob::Iter::ExperimentalRun &run,
            SkPoint origin, const SkPaint &paint, float scale) {
    // Neighbours mostly are of one page.
    for (int from = 0; from < run.count;) {
      const int page = run.glyphs[from] / PAGE;
      int to = from + 1;
      while (to < run.count && run.glyphs[to] / PAGE == page)
        ++to;
      const auto face = faceOf(run.font, scale, page);
      if (!face) {
        canvas.drawGlyphs(SkSpan(run.glyphs + from, size_t(to - from)),
                          SkSpan(run.positions + from, size_t(to - from)),
                          origin, run.font, paint);
        from = to;
        continue;
      }
      SkFont font(run.font);
      font.setTypeface(face);
      font.setSubpixel(false);
      font.setHinting(SkFontHinting::kNone);
      const size_t count = size_t(to - from);
      inPage.clear();
      for (int i = from; i < to; ++i)
        inPage.push_back(SkGlyphID(run.glyphs[i] % PAGE));
      canvas.drawGlyphs(SkSpan(inPage.data(), count),
                        SkSpan(run.positions + from, count), origin, font, paint);
      from = to;
    }
  }

private:
  // The letters of a page are a face of their own, numbered from 0: a face's
  // table goes up to its highest number, and a large font has 65,535.
  static constexpr int PAGE = 64;
  using Key = std::tuple<SkTypefaceID, float, int>;

  /** Null where it could not be made. */
  sk_sp<SkTypeface> faceOf(const SkFont &of, float scale, int page) {
    const float size = of.getSize() * scale;
    const Key key{of.getTypeface()->uniqueID(), size, page};
    if (const auto found = faces.find(key); found != faces.end())
      return found->second;
    // More sizes than a desktop shows.
    if (faces.size() >= 128)
      faces.clear();
    SkFont font(sk_ref_sp(of.getTypeface()), size);
    font.setHinting(SkFontHinting::kNone);
    SkCustomTypefaceBuilder builder;
    // All of a page has its place: a broken font names letters past its last,
    // and a made face is asked for them without a look at how many it has.
    const int count = of.getTypeface()->countGlyphs();
    for (int place = 0; place < PAGE; ++place) {
      const int glyph = page * PAGE + place;
      const auto shape =
          glyph < count ? font.getPath(SkGlyphID(glyph)) : std::nullopt;
      // A letter of this face is one em large, and is drawn `size` large.
      builder.setGlyph(SkGlyphID(place), 0,
                       (shape ? fittedLetter(*shape, size) : SkPath())
                           .makeTransform(SkMatrix::Scale(1 / size, 1 / size)));
    }
    auto made = builder.detach();
    faces.emplace(key, made);
    return made;
  }

  std::map<SkTypefaceID, float> rows;
  std::map<Key, sk_sp<SkTypeface>> faces;
  std::vector<SkGlyphID> inPage;
};

/** Paints a paragraph with its pixel faces fitted to the screen. */
class PixelLettersPainter final
    : public CanvasParagraphPainter {
public:
  PixelLettersPainter(SkCanvas *canvas, Paragraph &paragraph, float scale)
      : CanvasParagraphPainter(canvas), canvas(canvas), scale(scale) {
    // A second drawing beside the first makes a pixel face bold. It stands as
    // many whole pixels away for every letter, where the paragraph has one
    // such distance: the painter is told where a shadow stands, not of what.
    std::optional<SkPoint> only;
    for (const auto &block :
         static_cast<ParagraphImpl &>(paragraph).styles())
      for (const auto &shadow : block.fStyle.getShadows()) {
        if (shadow.fBlurSigma != 0)
          continue;
        if (only && *only != shadow.fOffset)
          return;
        only = shadow.fOffset;
      }
    if (only)
      moved = {PixelLetters::apart(only->x(), scale) - only->x(),
               PixelLetters::apart(only->y(), scale) - only->y()};
  }

  void drawTextBlob(const sk_sp<SkTextBlob> &blob, SkScalar x, SkScalar y,
                    const SkPaintOrID &paint) override {
    // The last line of a text that ends in a line break has none.
    if (blob)
      draw(*blob, {x, y}, {0, 0}, std::get<SkPaint>(paint));
  }
  void drawTextShadow(const sk_sp<SkTextBlob> &blob, SkScalar x, SkScalar y,
                      SkColor color, SkScalar blur) override {
    if (!blob)
      return;
    if (blur != 0) {
      CanvasParagraphPainter::drawTextShadow(blob, x, y, color, blur);
      return;
    }
    SkPaint ink;
    ink.setColor(color);
    draw(*blob, {x, y}, moved, ink);
  }

private:
  /** Draws `blob`; its fitted letters stand `aside` of there. */
  void draw(const SkTextBlob &blob, SkPoint at, SkPoint aside,
            const SkPaint &paint) {
    auto &letters = PixelLetters::here();
    SkTextBlob::Iter runs(blob);
    SkTextBlob::Iter::ExperimentalRun run;
    while (runs.experimentalNext(&run)) {
      if (letters.fits(run.font, scale))
        letters.draw(*canvas, run, at + aside, paint, scale);
      else
        canvas->drawGlyphs(SkSpan(run.glyphs, size_t(run.count)),
                           SkSpan(run.positions, size_t(run.count)), at,
                           run.font, paint);
    }
  }
  SkCanvas *canvas;
  const float scale;
  SkPoint moved = {0, 0};
};

} // namespace yore::skia
