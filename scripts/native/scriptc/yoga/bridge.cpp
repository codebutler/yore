#include <yoga/Yoga.h>
#include <cmath>

// A callback is borrowed only for this synchronous calculate call. No scriptc
// pointer or closure survives it. All Yoga objects live on the caller's thread.
using Callback = double (*)(YGNodeConstRef, float, int, float, int, void*);
struct Scope;
static thread_local Scope* active = nullptr;
struct Scope {
  Callback callback;
  void* context;
  float width = NAN;
  bool failed = false;
  Scope* previous;
  Scope(Callback cb, void* ctx) : callback(cb), context(ctx), previous(active) {
    active = this;
  }
  ~Scope() { active = previous; }
};
struct Aborted {};

static YGSize measured(YGNodeConstRef node, float w, YGMeasureMode wm,
                       float h, YGMeasureMode hm) {
  if (!active) throw Aborted{};
  active->width = NAN;
  active->failed = false;
  const float height = active->callback(node, w, static_cast<int>(wm), h,
                                        static_cast<int>(hm), active->context);
  // The TS trampoline catches and retains the original thrown value first.
  // Only then unwind Yoga's C++ stack, never through the scriptc callback.
  if (active->failed) throw Aborted{};
  return {active->width, height};
}

// The bridge's ABI, read by bun-engine.ts before it binds anything: a library
// built before a change to these entry points (or before this stamp) is
// refused there, not crashed into. Bump it with YORE_YOGA_BRIDGE_ABI in
// bun-engine.ts whenever an entry point here or in ffi.json changes.
extern "C" int yore_yoga_bridge_abi() { return 1; }

extern "C" void yore_yoga_set_measure(YGNodeRef node, bool enabled) {
  YGNodeSetMeasureFunc(node, enabled ? measured : nullptr);
}
extern "C" void yore_yoga_measure_width(float width) {
  if (active) active->width = width;
}
extern "C" void yore_yoga_measure_abort() {
  if (active) active->failed = true;
}
extern "C" int yore_yoga_calculate(YGNodeRef node, float w, float h, int direction,
                                  Callback callback, void* context) {
  Scope scope{callback, context};
  try {
    YGNodeCalculateLayout(node, w, h, static_cast<YGDirection>(direction));
    return 0;
  } catch (const Aborted&) {
    return 1;
  } catch (...) {
    return 2;
  }
}
