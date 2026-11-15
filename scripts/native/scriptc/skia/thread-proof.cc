// Real raster work and thread retirement without JavaScript finalizers.
#include "../../../../sdk/platform/native/skia/abi.h"
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <mutex>
#include <set>
#include <fstream>
#include <iterator>

static void check(bool value, const char *message) {
  if (!value) { std::fprintf(stderr, "%s: %s\n", message, ys_error()); std::abort(); }
}
int main(int argc, char **argv) {
  check(argc == 2, "font path argument");
  std::ifstream input(argv[1], std::ios::binary);
  std::vector<uint8_t> font((std::istreambuf_iterator<char>(input)), {});
  check(!font.empty(), "font bytes");
  check(ys_live() == 0, "initial handles");
  const auto mainSurface = ys_surface_raster(2, 2);
  check(mainSurface != 0, "main raster");
  std::mutex lock;
  std::set<uint32_t> ids;
  std::vector<std::thread> threads;
  for (int index = 0; index < 4; ++index) threads.emplace_back([&, index] {
    check(ys_surface_canvas(mainSurface) == 0, "foreign-thread lookup refusal");
    check(ys_release(mainSurface) == 0, "foreign-thread release preserves owner");
    check(ys_host_create(10, 10, 0, 0) == 0, "worker window refusal");
    for (int n = 0; n < 128; ++n) {
      const auto surface = ys_surface_raster(2, 2);
      const auto canvas = ys_surface_canvas(surface);
      check(surface && canvas, "worker raster/canvas");
      { std::lock_guard guard(lock); check(ids.insert(surface).second && ids.insert(canvas).second, "unique handles"); }
      check(ys_canvas_clear(canvas, 1, 0, 0, 1) == 1, "worker drawing");
      uint8_t pixels[16]{};
      check(ys_canvas_read(canvas, 0, 0, 2, 2, pixels, sizeof(pixels), 3) == 1, "worker canvas readback");
      check(pixels[0] == 255 && pixels[1] == 0 && pixels[3] == 255, "worker exact pixels");
      if (n % 2) { check(ys_release(canvas) == 1 && ys_release(surface) == 1, "explicit release"); }
      // Remaining handles deliberately survive to native thread exit.
    }
    const auto fonts = ys_fonts_create();
    check(ys_fonts_register(fonts, font.data(), font.size(), "VT323") == 1, "worker font");
    const uint8_t name[] = {'V','T','3','2','3',0};
    const double textStyle[] = {14,400,5,0,NAN,0,0,0,0,1,0,0,0,0,1,0,0,0,1,0,0,0,1,0};
    const auto style = ys_text_style(textStyle,sizeof(textStyle),name,sizeof(name),nullptr,0);
    const double paragraphStyle[] = {0,1,-1,0,0,0,14,400,5,0,NAN,NAN};
    const auto builder = ys_builder_create(fonts,style,paragraphStyle,sizeof(paragraphStyle),nullptr,0,nullptr,0);
    check(builder != 0 && ys_builder_async_prepare(builder) == 1, "worker paragraph isolation");
    const std::string content(200000, char('A' + index));
    check(ys_builder_text(builder,reinterpret_cast<const uint8_t *>(content.data()),content.size()) == 1, "worker paragraph text");
    const auto job = ys_builder_layout_job(builder,100,0);
    check(job != 0, "worker paragraph job");
    // The parent thread ends without awaiting or releasing the job. Its TLS
    // registry must join the native child before destroying state it borrows.
  });
  for (auto &thread : threads) thread.join();
  check(ys_live() == 1, "TLS raster/font/job retirement before join returns");
  check(ys_surface_canvas(mainSurface) != 0, "main handle remains owned");
  // Release the canvas just created, as well as the original main surface.
  for (auto it = yore::skia::handles.begin(); it != yore::skia::handles.end();) {
    const auto id = (it++)->first;
    check(ys_release(id) == 1, "main cleanup");
  }
  check(ys_live() == 0, "all handles retired");
  // Exhaustion must be permanent, not wrap into another thread's identity.
  yore::skia::nextHandle.store(UINT32_MAX, std::memory_order_relaxed);
  const auto last = ys_surface_raster(1,1);
  check(last == UINT32_MAX, "last valid identity");
  check(ys_surface_raster(1,1) == 0 && ys_surface_raster(1,1) == 0, "no handle wraparound");
  check(ys_release(last) == 1 && ys_live() == 0, "exhaustion cleanup");
  std::puts("native Skia concurrent pixels, foreign handles, paragraph joins and TLS retirement: pass");
}
