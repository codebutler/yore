#pragma once

#include <cstdint>
#include <string>

#include <sys/types.h>

namespace yore::native::helper {

struct ChildProcess {
  int socket = -1;
  pid_t pid = -1;
};

bool LaunchChild(const std::string &bunPath, const std::string &scriptPath,
                 const std::string &addonPath, const std::string &evidencePath,
                 uint64_t terminalHoldMilliseconds, const char *launchMarker,
                 ChildProcess *result, std::string *error);
void ReapOrTerminate(pid_t childPid, int *childStatus);

} // namespace yore::native::helper
