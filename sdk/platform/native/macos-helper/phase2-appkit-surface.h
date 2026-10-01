#pragma once

#include "phase2-presentation.h"

#include <memory>
#include <string>

namespace yore::native::phase2::helper {

class PatternAppKitSurface {
public:
  struct Impl;

  ~PatternAppKitSurface();
  PatternAppKitSurface(const PatternAppKitSurface &) = delete;
  PatternAppKitSurface &operator=(const PatternAppKitSurface &) = delete;

  static std::unique_ptr<PatternAppKitSurface>
  Create(std::shared_ptr<PatternPresentationBridge> bridge,
         std::string *error);
  void DrainCommands();
  void ConsumeDisplayTick();
  void Teardown();

private:
  PatternAppKitSurface();
  std::unique_ptr<Impl> impl_;
};

} // namespace yore::native::phase2::helper
