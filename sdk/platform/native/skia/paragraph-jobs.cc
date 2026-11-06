#include "abi.h"
#include "modules/skunicode/include/SkUnicode_icu.h"
#include <atomic>
#include <exception>
#include <thread>

using namespace yore::skia;
namespace {
// Registry and count belong to the initiating thread. Jobs touch only their
// isolated builder/result, publishing readiness with release/acquire ordering.
thread_local size_t jobCount = 0;
struct TextJob : Object {
  std::thread worker;
  std::atomic<bool> ready{false};
  std::unique_ptr<Paragraph> paragraph;
  std::exception_ptr failure;
  TextJob() { ++jobCount; }
  void validateRelease() override {
    require(ready.load(std::memory_order_acquire), "paragraph job must be awaited before release");
  }
  ~TextJob() override {
    if (worker.joinable()) worker.join();
    --jobCount;
  }
};
}

YORE_EXPORT int ys_builder_async_prepare(uint32_t h) noexcept {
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

YORE_EXPORT uint32_t ys_builder_layout_job(uint32_t h, float width, int mode) noexcept {
  return boundary<uint32_t>(0, [&] {
    require(std::isfinite(width) && width >= 0 && mode >= 0 && mode <= 2, "invalid paragraph job layout");
    require(jobCount < 4, "native paragraph job budget exceeded");
    auto b = get<Builder>(h);
    require(b->isolated, "paragraph job requires isolated font state");
    b->active();
    auto job = std::make_shared<TextJob>();
    const auto handle = put(job);
    try {
      job->worker = std::thread([state = job.get(), builder = std::move(b->builder), width, mode]() mutable {
        try {
          auto paragraph = builder->Build();
          require(bool(paragraph), "paragraph build failed");
          paragraph->layout(1e6);
          const float intrinsic = paragraph->getMaxIntrinsicWidth();
          paragraph->layout(mode == 1 ? intrinsic : mode == 2 ? std::max(width, intrinsic) : width);
          // Force UTF-16 discovery in the job, not on the first main-thread query.
          std::vector<LineMetrics> lines;
          paragraph->getLineMetrics(lines);
          state->paragraph = std::move(paragraph);
        } catch (...) { state->failure = std::current_exception(); }
        builder.reset();
        state->ready.store(true, std::memory_order_release);
      });
    } catch (...) {
      handles.erase(handle);
      throw;
    }
    return handle;
  });
}

YORE_EXPORT int ys_paragraph_job_ready(uint32_t h) noexcept {
  return boundary<int>(-1, [&] { return get<TextJob>(h)->ready.load(std::memory_order_acquire) ? 1 : 0; });
}

YORE_EXPORT uint32_t ys_paragraph_job_take(uint32_t h) noexcept {
  return boundary<uint32_t>(0, [&] {
    auto job = get<TextJob>(h);
    require(job->ready.load(std::memory_order_acquire), "paragraph job is not ready");
    if (job->failure) std::rethrow_exception(job->failure);
    require(bool(job->paragraph), "paragraph job result already adopted");
    auto text = std::make_shared<Text>();
    const auto handle = put(text);
    text->paragraph = std::move(job->paragraph);
    return handle;
  });
}
