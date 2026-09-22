#pragma once

#include <cstdint>
#include <string>

namespace yore::native::phase2::helper {

struct PatternOptions {
  std::string childEvidence;
  uint64_t deadlineMilliseconds = 8000;
  uint64_t childTerminalHoldMilliseconds = 0;
};

struct PatternResult {
  std::string classification = "internal-error";
  std::string detail;
  int childPid = -1;
  int childStatus = -1;
  uint64_t verifiedFrames = 0;
  uint64_t checksumMismatches = 0;
  uint64_t frameReleases = 0;
  uint64_t surfaceOffers = 0;
  uint64_t surfaceRetirements = 0;
  uint64_t heartbeats = 0;
  uint64_t lastHeartbeat = 0;
  uint64_t peakMappedBytes = 0;
  uint64_t elapsedMilliseconds = 0;
  bool helloAck = false;
  bool shutdownRequested = false;
  bool shutdownAck = false;
  bool cleanEof = false;
};

PatternResult RunPatternSupervisor(const PatternOptions &options,
                                   const std::string &bunPath,
                                   const std::string &scriptPath,
                                   const std::string &addonPath);
void PrintPatternResult(const PatternResult &result);

} // namespace yore::native::phase2::helper
