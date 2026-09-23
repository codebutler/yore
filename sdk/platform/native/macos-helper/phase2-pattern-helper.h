#pragma once

#include "phase2-surface-session.h"

#include <string>

namespace yore::native::phase2::helper {

struct PatternOptions : BgraSurfaceSessionOptions {
  bool disableResizeTargetRetry = false;
};
using PatternResult = BgraSurfaceSessionResult;

PatternResult RunPatternSupervisor(const PatternOptions &options,
                                   const std::string &bunPath,
                                   const std::string &scriptPath,
                                   const std::string &addonPath);
void PrintPatternResult(const PatternResult &result);

} // namespace yore::native::phase2::helper
