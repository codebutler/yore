#import <AppKit/AppKit.h>

#include "protocol.h"

#include <poll.h>
#include <spawn.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include <array>
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <signal.h>
#include <string>
#include <thread>
#include <vector>

extern char **environ;

namespace phase1 = yore::native::phase1;

namespace {

using Clock = std::chrono::steady_clock;

struct Options {
  std::string childEvidence;
  uint64_t shutdownAfterHeartbeats = 12;
  uint64_t deadlineMilliseconds = 8000;
  uint64_t childTerminalHoldMilliseconds = 0;
};

struct SupervisorResult {
  std::string classification = "internal-error";
  std::string detail;
  pid_t childPid = -1;
  uint64_t supervisorTicks = 0;
  uint64_t heartbeats = 0;
  uint64_t lastHeartbeat = 0;
  uint64_t maximumHeartbeatGapMilliseconds = 0;
  uint64_t elapsedMilliseconds = 0;
  uint64_t helperProcessCpuMicroseconds = 0;
  uint64_t eofToChildExitMilliseconds = 0;
  bool eofBeforeChildExit = false;
  bool helloAck = false;
  bool shutdownRequested = false;
  bool shutdownAck = false;
  bool eof = false;
  int childStatus = -1;
};

bool ParseUnsigned(const char *text, uint64_t *value) {
  if (!text || *text == '\0' || *text == '-') return false;
  char *end = nullptr;
  errno = 0;
  unsigned long long parsed = std::strtoull(text, &end, 10);
  if (errno != 0 || !end || *end != '\0') return false;
  *value = static_cast<uint64_t>(parsed);
  return true;
}

bool ParseOptions(int argc, char **argv, Options *options, std::string *error) {
  for (int index = 1; index < argc; index++) {
    std::string argument = argv[index];
    if (argument == "--child-evidence" && index + 1 < argc) {
      options->childEvidence = argv[++index];
    } else if (argument == "--shutdown-after" && index + 1 < argc) {
      if (!ParseUnsigned(argv[++index], &options->shutdownAfterHeartbeats) ||
          options->shutdownAfterHeartbeats == 0 || options->shutdownAfterHeartbeats > 1000) {
        *error = "--shutdown-after must be an integer from 1 through 1000";
        return false;
      }
    } else if (argument == "--deadline-ms" && index + 1 < argc) {
      if (!ParseUnsigned(argv[++index], &options->deadlineMilliseconds) ||
          options->deadlineMilliseconds < 500 || options->deadlineMilliseconds > 30000) {
        *error = "--deadline-ms must be an integer from 500 through 30000";
        return false;
      }
    } else if (argument == "--child-terminal-hold-ms" && index + 1 < argc) {
      if (!ParseUnsigned(argv[++index], &options->childTerminalHoldMilliseconds) ||
          options->childTerminalHoldMilliseconds > 2000) {
        *error = "--child-terminal-hold-ms must be an integer from 0 through 2000";
        return false;
      }
    } else {
      *error = "unknown or incomplete option: " + argument;
      return false;
    }
  }
  if (options->childEvidence.empty()) {
    *error = "--child-evidence is required";
    return false;
  }
  return true;
}

uint64_t RandomNonzeroU64() {
  uint64_t value = 0;
  while (value == 0) arc4random_buf(&value, sizeof(value));
  return value;
}

std::array<uint8_t, 16> RandomNonce() {
  std::array<uint8_t, 16> value{};
  arc4random_buf(value.data(), value.size());
  return value;
}

std::string JsonEscape(const std::string &value) {
  std::string output;
  output.reserve(value.size() + 8);
  for (unsigned char byte : value) {
    switch (byte) {
      case '\\':
        output += "\\\\";
        break;
      case '"':
        output += "\\\"";
        break;
      case '\n':
        output += "\\n";
        break;
      case '\r':
        output += "\\r";
        break;
      case '\t':
        output += "\\t";
        break;
      default:
        if (byte < 0x20) {
          char escaped[7];
          std::snprintf(escaped, sizeof(escaped), "\\u%04x", byte);
          output += escaped;
        } else {
          output.push_back(static_cast<char>(byte));
        }
    }
  }
  return output;
}

void PrintReady(pid_t childPid, uint64_t session, uint64_t generation) {
  std::printf("PHASE1_READY {\"schema\":1,\"helperPid\":%d,\"childPid\":%d,"
              "\"session\":\"%llu\",\"generation\":\"%llu\"}\n",
              getpid(), childPid, static_cast<unsigned long long>(session),
              static_cast<unsigned long long>(generation));
  std::fflush(stdout);
}

void PrintResult(const SupervisorResult &result) {
  std::printf(
      "PHASE1_RESULT {\"schema\":1,\"classification\":\"%s\",\"detail\":\"%s\","
      "\"helperPid\":%d,\"childPid\":%d,\"supervisorTicks\":%llu,"
      "\"heartbeats\":%llu,\"lastHeartbeat\":%llu,"
      "\"maximumHeartbeatGapMilliseconds\":%llu,\"elapsedMilliseconds\":%llu,"
      "\"helperProcessCpuMicroseconds\":%llu,\"eofToChildExitMilliseconds\":%llu,"
      "\"eofBeforeChildExit\":%s,\"helloAck\":%s,"
      "\"shutdownRequested\":%s,\"shutdownAck\":%s,\"eof\":%s,"
      "\"childStatus\":%d}\n",
      JsonEscape(result.classification).c_str(), JsonEscape(result.detail).c_str(), getpid(),
      result.childPid, static_cast<unsigned long long>(result.supervisorTicks),
      static_cast<unsigned long long>(result.heartbeats),
      static_cast<unsigned long long>(result.lastHeartbeat),
      static_cast<unsigned long long>(result.maximumHeartbeatGapMilliseconds),
      static_cast<unsigned long long>(result.elapsedMilliseconds),
      static_cast<unsigned long long>(result.helperProcessCpuMicroseconds),
      static_cast<unsigned long long>(result.eofToChildExitMilliseconds),
      result.eofBeforeChildExit ? "true" : "false",
      result.helloAck ? "true" : "false", result.shutdownRequested ? "true" : "false",
      result.shutdownAck ? "true" : "false", result.eof ? "true" : "false",
      result.childStatus);
  std::fflush(stdout);
}

bool EnqueueFrame(phase1::BoundedWriteQueue *queue,
                  phase1::MessageKind kind,
                  uint64_t session,
                  uint64_t generation,
                  uint64_t sequence,
                  std::span<const uint8_t> payload,
                  std::string *error) {
  phase1::Header header;
  header.kind = kind;
  header.session = session;
  header.generation = generation;
  header.sequence = sequence;
  phase1::ProtocolError protocolError;
  std::vector<uint8_t> encoded = phase1::EncodeFrame(header, payload, &protocolError);
  if (protocolError == phase1::ProtocolError::None)
    protocolError = queue->Enqueue(std::move(encoded));
  if (protocolError == phase1::ProtocolError::None) return true;
  *error = phase1::ProtocolErrorName(protocolError);
  return false;
}

pid_t SpawnChild(int childSocket,
                 int parentSocket,
                 const std::string &bunPath,
                 const std::string &scriptPath,
                 const std::string &addonPath,
                 const std::string &evidencePath,
                 uint64_t terminalHoldMilliseconds,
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
  short flags = POSIX_SPAWN_CLOEXEC_DEFAULT;
  status = posix_spawnattr_setflags(&attributes, flags);
  if (status != 0) {
    *error = std::strerror(status);
    posix_spawnattr_destroy(&attributes);
    destroyActions();
    return -1;
  }

  std::string terminalHold = std::to_string(terminalHoldMilliseconds);
  std::vector<char *> arguments = {
      const_cast<char *>(bunPath.c_str()),       const_cast<char *>(scriptPath.c_str()),
      const_cast<char *>("--addon"),            const_cast<char *>(addonPath.c_str()),
      const_cast<char *>("--evidence"),         const_cast<char *>(evidencePath.c_str()),
      const_cast<char *>("--terminal-hold-ms"), terminalHold.data(),
      nullptr,
  };
  std::vector<std::string> environmentValues;
  for (char **entry = environ; *entry; entry++) {
    if (std::strncmp(*entry, "YORE_NATIVE_HELPER_PHASE1=", 26) != 0)
      environmentValues.emplace_back(*entry);
  }
  environmentValues.emplace_back("YORE_NATIVE_HELPER_PHASE1=1");
  std::vector<char *> environment;
  environment.reserve(environmentValues.size() + 1);
  for (std::string &entry : environmentValues) environment.push_back(entry.data());
  environment.push_back(nullptr);
  pid_t childPid = -1;
  status = posix_spawn(&childPid, bunPath.c_str(), &actions, &attributes, arguments.data(),
                       environment.data());
  posix_spawnattr_destroy(&attributes);
  destroyActions();
  if (status != 0) {
    *error = std::strerror(status);
    return -1;
  }
  return childPid;
}

void ReapOrTerminate(pid_t childPid, int *childStatus) {
  if (childPid <= 0) return;
  auto deadline = Clock::now() + std::chrono::milliseconds(750);
  while (Clock::now() < deadline) {
    pid_t waited = waitpid(childPid, childStatus, WNOHANG);
    if (waited == childPid || (waited < 0 && errno == ECHILD)) return;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  kill(childPid, SIGTERM);
  deadline = Clock::now() + std::chrono::milliseconds(500);
  while (Clock::now() < deadline) {
    pid_t waited = waitpid(childPid, childStatus, WNOHANG);
    if (waited == childPid || (waited < 0 && errno == ECHILD)) return;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  kill(childPid, SIGKILL);
  while (waitpid(childPid, childStatus, 0) < 0 && errno == EINTR) {
  }
}

SupervisorResult RunSupervisor(const Options &options,
                               const std::string &bunPath,
                               const std::string &scriptPath,
                               const std::string &addonPath) {
  const auto startedAt = Clock::now();
  rusage usageAtStart{};
  getrusage(RUSAGE_SELF, &usageAtStart);
  SupervisorResult result;
  int sockets[2] = {-1, -1};
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) != 0) {
    result.detail = std::strerror(errno);
    return result;
  }
  std::string setupError;
  if (!phase1::RelocateDescriptorAtLeast(&sockets[0], 10, &setupError) ||
      !phase1::RelocateDescriptorAtLeast(&sockets[1], 10, &setupError)) {
    if (sockets[0] >= 0) close(sockets[0]);
    if (sockets[1] >= 0) close(sockets[1]);
    result.detail = setupError;
    return result;
  }
  if (!phase1::SetNonBlockingSocket(sockets[0], &setupError)) {
    close(sockets[0]);
    close(sockets[1]);
    result.detail = setupError;
    return result;
  }

  std::string spawnError;
  pid_t childPid = SpawnChild(sockets[1], sockets[0], bunPath, scriptPath, addonPath,
                              options.childEvidence, options.childTerminalHoldMilliseconds,
                              &spawnError);
  if (childPid < 0) {
    close(sockets[0]);
    close(sockets[1]);
    result.detail = spawnError;
    return result;
  }
  result.childPid = childPid;
  close(sockets[1]);

  const uint64_t session = RandomNonzeroU64();
  const uint64_t generation = RandomNonzeroU64();
  const std::array<uint8_t, 16> nonce = RandomNonce();
  phase1::BoundedWriteQueue writes;
  phase1::StreamDecoder decoder;
  phase1::PeerValidator peer(session, generation);
  uint64_t nextSequence = 1;
  std::array<uint8_t, 24> hello{};
  std::copy(nonce.begin(), nonce.end(), hello.begin());
  phase1::StoreU32(hello, 16, static_cast<uint32_t>(getpid()));
  phase1::StoreU32(hello, 20, static_cast<uint32_t>(childPid));
  if (!EnqueueFrame(&writes, phase1::MessageKind::Hello, session, generation, nextSequence++,
                    hello, &result.detail)) {
    close(sockets[0]);
    ReapOrTerminate(childPid, &result.childStatus);
    return result;
  }
  PrintReady(childPid, session, generation);

  auto overallDeadline = Clock::now() + std::chrono::milliseconds(options.deadlineMilliseconds);
  auto lastHeartbeatAt = Clock::time_point{};
  bool finished = false;
  bool fatal = false;
  bool childReaped = false;
  auto eofAt = Clock::time_point{};
  auto fail = [&](const char *classification, const std::string &detail) {
    if (!fatal) {
      result.classification = classification;
      result.detail = detail;
    }
    fatal = true;
    finished = true;
  };
  while (!finished && Clock::now() < overallDeadline) {
    result.supervisorTicks++;
    if (result.eof) {
      if (!childReaped) {
        int status = -1;
        pid_t waited = waitpid(childPid, &status, WNOHANG);
        if (waited == childPid) {
          result.childStatus = status;
          childReaped = true;
          childPid = -1;
          result.eofToChildExitMilliseconds = static_cast<uint64_t>(
              std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - eofAt)
                  .count());
        } else if (waited < 0 && errno != EINTR) {
          fail("wait-error", std::strerror(errno));
          childReaped = true;
          childPid = -1;
        }
      }
      if (childReaped) {
        finished = true;
      } else {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
      continue;
    }
    phase1::FlushResult flushResult = writes.Flush(sockets[0]);
    if (flushResult == phase1::FlushResult::PeerClosed) {
      // A failed write does not discard bytes already available to read. The
      // read side below owns clean/truncated EOF classification.
    } else if (flushResult == phase1::FlushResult::Error) {
      fail("transport-error", "write failed");
      continue;
    }

    short requestedEvents = POLLIN;
    if (writes.queuedBytes() != 0) requestedEvents |= POLLOUT;
    pollfd descriptor = {sockets[0], requestedEvents, 0};
    int pollResult = -1;
    for (size_t interrupted = 0; interrupted < 16 && Clock::now() < overallDeadline;
         interrupted++) {
      pollResult = poll(&descriptor, 1, 10);
      if (pollResult >= 0 || errno != EINTR) break;
    }
    if (pollResult < 0) {
      fail("transport-error", std::strerror(errno));
      continue;
    }

    size_t decodeBudget = 64;
    auto decodeAvailable = [&]() {
      while (!fatal && decodeBudget > 0) {
        phase1::Frame frame;
        bool available = false;
        phase1::ProtocolError error = decoder.Next(&frame, &available);
        if (error != phase1::ProtocolError::None) {
          fail("protocol-error", phase1::ProtocolErrorName(error));
          return;
        }
        if (!available) return;
        decodeBudget--;
        error = peer.Accept(frame.header);
        if (error != phase1::ProtocolError::None) {
          fail("stale-peer-value", phase1::ProtocolErrorName(error));
          return;
        }
        if (!result.helloAck) {
          if (frame.header.kind != phase1::MessageKind::HelloAck ||
              frame.payload.size() != nonce.size() ||
              !std::equal(frame.payload.begin(), frame.payload.end(), nonce.begin())) {
            fail("protocol-error", "invalid hello acknowledgement");
            return;
          }
          result.helloAck = true;
          continue;
        }
        if (frame.header.kind == phase1::MessageKind::Heartbeat) {
          uint64_t counter = phase1::LoadU64(frame.payload, 0);
          if (counter <= result.lastHeartbeat) {
            fail("protocol-error", "non-increasing heartbeat counter");
            return;
          }
          auto now = Clock::now();
          if (lastHeartbeatAt != Clock::time_point{}) {
            uint64_t gap = static_cast<uint64_t>(
                std::chrono::duration_cast<std::chrono::milliseconds>(now - lastHeartbeatAt)
                    .count());
            result.maximumHeartbeatGapMilliseconds =
                std::max(result.maximumHeartbeatGapMilliseconds, gap);
          }
          lastHeartbeatAt = now;
          result.lastHeartbeat = counter;
          result.heartbeats++;
          if (!result.shutdownRequested &&
              result.heartbeats >= options.shutdownAfterHeartbeats) {
            std::array<uint8_t, 4> payload{};
            phase1::StoreU32(payload, 0, 1);
            if (!EnqueueFrame(&writes, phase1::MessageKind::ShutdownRequest, session, generation,
                              nextSequence++, payload, &result.detail)) {
              fail("backpressure-error", result.detail);
              return;
            }
            result.shutdownRequested = true;
          }
        } else if (frame.header.kind == phase1::MessageKind::ShutdownAck &&
                   result.shutdownRequested && !result.shutdownAck) {
          uint64_t acknowledged = phase1::LoadU64(frame.payload, 0);
          if (acknowledged != result.lastHeartbeat) {
            fail("protocol-error", "shutdown acknowledgement heartbeat mismatch");
            return;
          }
          result.shutdownAck = true;
        } else if (frame.header.kind == phase1::MessageKind::ProtocolError) {
          fail("child-protocol-error", std::to_string(phase1::LoadU32(frame.payload, 0)));
        } else {
          fail("protocol-error", "unexpected child message kind");
        }
      }
    };

    decodeAvailable();
    if (fatal) continue;

    bool observedEofThisTick = false;
    std::array<uint8_t, 2048> bytes{};
    for (size_t reads = 0; reads < 32 && decodeBudget > 0; reads++) {
      size_t remaining = phase1::kMaximumBufferedReadBytes - decoder.bufferedBytes();
      if (remaining == 0) {
        fail("protocol-error", "read buffer limit reached");
        break;
      }
      size_t capacity = std::min(bytes.size(), remaining);
      ssize_t count = read(sockets[0], bytes.data(), capacity);
      if (count > 0) {
        phase1::ProtocolError error =
            decoder.Append(std::span(bytes.data(), static_cast<size_t>(count)));
        if (error != phase1::ProtocolError::None) {
          fail("protocol-error", phase1::ProtocolErrorName(error));
          break;
        }
        decodeAvailable();
        if (fatal) break;
        continue;
      }
      if (count == 0) {
        observedEofThisTick = true;
        break;
      }
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      if (errno == ECONNRESET) {
        observedEofThisTick = true;
        break;
      }
      fail("transport-error", std::strerror(errno));
      break;
    }
    if (fatal) continue;
    decodeAvailable();
    if (fatal) continue;
    if (observedEofThisTick) {
      if (decoder.bufferedBytes() != 0) {
        fail("protocol-error", "truncated frame at EOF");
        continue;
      }
      result.eof = true;
      eofAt = Clock::now();
      result.eofBeforeChildExit = !childReaped;
    }

    if ((descriptor.revents & (POLLERR | POLLNVAL)) != 0 && !result.eof) {
      fail("transport-error", "poll reported a transport error");
      continue;
    }

    if (!childReaped) {
      int status = -1;
      pid_t waited = waitpid(childPid, &status, WNOHANG);
      if (waited == childPid) {
        result.childStatus = status;
        childReaped = true;
        childPid = -1;
      } else if (waited < 0 && errno != EINTR) {
        fail("wait-error", std::strerror(errno));
        childReaped = true;
        childPid = -1;
      }
    }
    if (result.eof && childReaped) {
      finished = true;
    } else if (result.eof && !result.shutdownAck) {
      result.classification = "child-crash-or-eof";
      result.detail = "child transport closed before graceful shutdown acknowledgement";
    }
  }

  if (!finished && Clock::now() >= overallDeadline) {
    fail("deadline", "supervisor deadline expired");
  }
  close(sockets[0]);
  ReapOrTerminate(childPid, &result.childStatus);
  if (childPid > 0) childReaped = true;

  result.elapsedMilliseconds = static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - startedAt).count());
  rusage usageAtEnd{};
  getrusage(RUSAGE_SELF, &usageAtEnd);
  auto microseconds = [](const timeval &value) {
    return static_cast<uint64_t>(value.tv_sec) * 1'000'000 +
           static_cast<uint64_t>(value.tv_usec);
  };
  result.helperProcessCpuMicroseconds =
      microseconds(usageAtEnd.ru_utime) + microseconds(usageAtEnd.ru_stime) -
      microseconds(usageAtStart.ru_utime) - microseconds(usageAtStart.ru_stime);
  bool exitedNormally = WIFEXITED(result.childStatus) && WEXITSTATUS(result.childStatus) == 0;
  if (!fatal && result.helloAck && result.shutdownRequested && result.shutdownAck && result.eof &&
      childReaped && exitedNormally) {
    result.classification = "graceful-shutdown";
    result.detail.clear();
  } else if (!fatal && result.classification == "internal-error") {
    result.classification = "child-crash-or-eof";
    result.detail = "child exited before the complete graceful terminal state";
  }
  return result;
}

}  // namespace

int main(int argc, char **argv) {
  @autoreleasepool {
    if (![NSThread isMainThread]) {
      std::fprintf(stderr, "AppKit helper must start on the process main thread\n");
      return 64;
    }
    Options options;
    std::string optionError;
    if (!ParseOptions(argc, argv, &options, &optionError)) {
      std::fprintf(stderr, "%s\n", optionError.c_str());
      return 64;
    }

    NSBundle *bundle = [NSBundle mainBundle];
    NSString *resources = bundle.resourcePath;
    if (!resources) {
      std::fprintf(stderr, "Bundle resources are unavailable\n");
      return 65;
    }
    std::string resourcePath = resources.fileSystemRepresentation;
    std::string bunPath = resourcePath + "/runtime/bun";
    std::string scriptPath = resourcePath + "/runtime/helper-phase1-child.mjs";
    std::string addonPath = resourcePath + "/native/macos-helper-transport.node";

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

    std::atomic<bool> complete = false;
    SupervisorResult result;
    std::thread supervisor([&]() {
      result = RunSupervisor(options, bunPath, scriptPath, addonPath);
      complete.store(true, std::memory_order_release);
    });
    while (!complete.load(std::memory_order_acquire)) {
      @autoreleasepool {
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode
                                 beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
      }
    }
    supervisor.join();
    PrintResult(result);
    return result.classification == "graceful-shutdown" ? 0 : 2;
  }
}
