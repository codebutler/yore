#include "helper-process.h"

#include "protocol.h"

#include <cerrno>
#include <chrono>
#include <cstring>
#include <signal.h>
#include <spawn.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include <sys/socket.h>
#include <sys/wait.h>

extern char **environ;

namespace yore::native::helper {

namespace {

using Clock = std::chrono::steady_clock;

pid_t SpawnChild(int childSocket, int parentSocket, const std::string &bunPath,
                 const std::string &scriptPath, const std::string &addonPath,
                 const std::string &evidencePath,
                 uint64_t terminalHoldMilliseconds, const char *launchMarker,
                 std::string *error) {
  posix_spawn_file_actions_t actions;
  int status = posix_spawn_file_actions_init(&actions);
  if (status != 0) {
    *error = std::strerror(status);
    return -1;
  }
  auto destroyActions = [&]() { posix_spawn_file_actions_destroy(&actions); };
  status = posix_spawn_file_actions_addclose(&actions, parentSocket);
  if (status == 0)
    status = posix_spawn_file_actions_adddup2(&actions, childSocket,
                                              phase1::kInheritedTransportFd);
  if (status == 0 && childSocket != phase1::kInheritedTransportFd)
    status = posix_spawn_file_actions_addclose(&actions, childSocket);
  if (status != 0) {
    *error = std::strerror(status);
    destroyActions();
    return -1;
  }

  posix_spawnattr_t attributes;
  status = posix_spawnattr_init(&attributes);
  if (status != 0) {
    *error = std::strerror(status);
    destroyActions();
    return -1;
  }
  status = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_CLOEXEC_DEFAULT);
  if (status != 0) {
    *error = std::strerror(status);
    posix_spawnattr_destroy(&attributes);
    destroyActions();
    return -1;
  }

  std::string terminalHold = std::to_string(terminalHoldMilliseconds);
  std::vector<char *> arguments = {
      const_cast<char *>(bunPath.c_str()),
      const_cast<char *>(scriptPath.c_str()),
      const_cast<char *>("--addon"),
      const_cast<char *>(addonPath.c_str()),
      const_cast<char *>("--evidence"),
      const_cast<char *>(evidencePath.c_str()),
      const_cast<char *>("--terminal-hold-ms"),
      terminalHold.data(),
      nullptr,
  };
  std::string markerPrefix = std::string(launchMarker) + "=";
  std::vector<std::string> environmentValues;
  for (char **entry = environ; *entry; entry++) {
    if (std::strncmp(*entry, "YORE_NATIVE_HELPER_PHASE1=", 26) != 0 &&
        std::strncmp(*entry, "YORE_NATIVE_HELPER_PHASE2_PATTERN=", 34) != 0 &&
        std::strncmp(*entry, "YORE_NATIVE_HELPER_PHASE2_INPUT=",
                     sizeof("YORE_NATIVE_HELPER_PHASE2_INPUT=") - 1) != 0 &&
        std::strncmp(*entry, "YORE_NATIVE_HELPER_PHASE2_DESKTOP_INPUT=",
                     sizeof("YORE_NATIVE_HELPER_PHASE2_DESKTOP_INPUT=") - 1) !=
            0 &&
        std::strncmp(*entry, markerPrefix.c_str(), markerPrefix.size()) != 0)
      environmentValues.emplace_back(*entry);
  }
  environmentValues.emplace_back(markerPrefix + "1");
  std::vector<char *> environment;
  environment.reserve(environmentValues.size() + 1);
  for (std::string &entry : environmentValues)
    environment.push_back(entry.data());
  environment.push_back(nullptr);
  pid_t childPid = -1;
  status = posix_spawn(&childPid, bunPath.c_str(), &actions, &attributes,
                       arguments.data(), environment.data());
  posix_spawnattr_destroy(&attributes);
  destroyActions();
  if (status != 0) {
    *error = std::strerror(status);
    return -1;
  }
  return childPid;
}

} // namespace

bool LaunchChild(const std::string &bunPath, const std::string &scriptPath,
                 const std::string &addonPath, const std::string &evidencePath,
                 uint64_t terminalHoldMilliseconds, const char *launchMarker,
                 ChildProcess *result, std::string *error) {
  if (!launchMarker || !result || !error)
    return false;
  int sockets[2] = {-1, -1};
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) != 0) {
    *error = std::strerror(errno);
    return false;
  }
  if (!phase1::RelocateDescriptorAtLeast(&sockets[0], 10, error) ||
      !phase1::RelocateDescriptorAtLeast(&sockets[1], 10, error) ||
      !phase1::SetNonBlockingSocket(sockets[0], error)) {
    if (sockets[0] >= 0)
      close(sockets[0]);
    if (sockets[1] >= 0)
      close(sockets[1]);
    return false;
  }
  pid_t childPid =
      SpawnChild(sockets[1], sockets[0], bunPath, scriptPath, addonPath,
                 evidencePath, terminalHoldMilliseconds, launchMarker, error);
  if (childPid < 0) {
    close(sockets[0]);
    close(sockets[1]);
    return false;
  }
  close(sockets[1]);
  result->socket = sockets[0];
  result->pid = childPid;
  return true;
}

void ReapOrTerminate(pid_t childPid, int *childStatus) {
  if (childPid <= 0)
    return;
  auto deadline = Clock::now() + std::chrono::milliseconds(750);
  while (Clock::now() < deadline) {
    pid_t waited = waitpid(childPid, childStatus, WNOHANG);
    if (waited == childPid || (waited < 0 && errno == ECHILD))
      return;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  kill(childPid, SIGTERM);
  deadline = Clock::now() + std::chrono::milliseconds(500);
  while (Clock::now() < deadline) {
    pid_t waited = waitpid(childPid, childStatus, WNOHANG);
    if (waited == childPid || (waited < 0 && errno == ECHILD))
      return;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  kill(childPid, SIGKILL);
  while (waitpid(childPid, childStatus, 0) < 0 && errno == EINTR) {
  }
}

} // namespace yore::native::helper
