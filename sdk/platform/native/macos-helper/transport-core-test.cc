#include "transport-core.h"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <span>
#include <vector>

namespace core = yore::native::transport;

namespace {

size_t assertions = 0;
bool realSmallSocketWouldBlock = false;

[[noreturn]] void Fail(const char *expression, int line) {
  std::fprintf(stderr, "transport-core assertion failed at line %d: %s\n", line,
               expression);
  std::exit(1);
}

#define EXPECT(value)                                                          \
  do {                                                                         \
    assertions++;                                                              \
    if (!(value))                                                              \
      Fail(#value, __LINE__);                                                  \
  } while (false)

core::Header Header(uint16_t kind, uint64_t sequence = 1) {
  return {2, kind, 0, 0, 0x1111, 0x2222, sequence};
}

std::vector<uint8_t> Encode(uint16_t kind, uint64_t sequence = 1) {
  const core::MessageRule *rule = core::Phase2Slice1Policy().FindRule(kind);
  EXPECT(rule != nullptr);
  std::vector<uint8_t> payload(rule->payloadBytes);
  for (size_t index = 0; index < payload.size(); index++)
    payload[index] = static_cast<uint8_t>((index + sequence) & 0xff);
  core::Error error = core::Error::IoError;
  std::vector<uint8_t> encoded = core::EncodeEnvelope(
      core::Phase2Slice1Policy(), Header(kind, sequence), payload, &error);
  EXPECT(error == core::Error::None);
  return encoded;
}

core::OwnedDescriptor MakeDescriptor() {
  int pipes[2];
  EXPECT(pipe(pipes) == 0);
  close(pipes[1]);
  return core::OwnedDescriptor(pipes[0]);
}

std::vector<core::OwnedDescriptor> MakeDescriptors(size_t count) {
  std::vector<core::OwnedDescriptor> result;
  result.reserve(count);
  for (size_t index = 0; index < count; index++)
    result.push_back(MakeDescriptor());
  return result;
}

size_t CountOpenDescriptors() {
  size_t count = 0;
  for (int descriptor = 0; descriptor < 1024; descriptor++)
    if (fcntl(descriptor, F_GETFD) >= 0 || errno != EBADF)
      count++;
  return count;
}

bool WriteAll(int descriptor, std::span<const uint8_t> bytes) {
  size_t offset = 0;
  while (offset < bytes.size()) {
    ssize_t sent =
        send(descriptor, bytes.data() + offset, bytes.size() - offset, 0);
    if (sent > 0) {
      offset += static_cast<size_t>(sent);
      continue;
    }
    if (sent < 0 && errno == EINTR)
      continue;
    return false;
  }
  return true;
}

bool SendRights(int descriptor, std::span<const uint8_t> bytes,
                std::span<const int> descriptors) {
  iovec vector{const_cast<uint8_t *>(bytes.data()), bytes.size()};
  std::vector<uint8_t> control(CMSG_SPACE(sizeof(int) * descriptors.size()));
  msghdr message{};
  message.msg_iov = &vector;
  message.msg_iovlen = 1;
  message.msg_control = control.data();
  message.msg_controllen = control.size();
  cmsghdr *header = CMSG_FIRSTHDR(&message);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN(sizeof(int) * descriptors.size());
  std::memcpy(CMSG_DATA(header), descriptors.data(),
              sizeof(int) * descriptors.size());
  ssize_t sent = sendmsg(descriptor, &message, 0);
  return sent == static_cast<ssize_t>(bytes.size());
}

void TestTransactionalEnqueue() {
  core::BoundedWriteQueue queue(core::Phase2Slice1Policy());
  for (uint64_t sequence = 1; sequence <= 2; sequence++) {
    core::OutboundEnvelope accepted{Encode(0x100, sequence),
                                    MakeDescriptors(3)};
    EXPECT(queue.TryEnqueue(&accepted) == core::Error::None);
    EXPECT(accepted.bytes.empty());
    EXPECT(accepted.descriptors.empty());
  }
  EXPECT(queue.queuedDescriptors() == 6);
  core::OutboundEnvelope rejected{Encode(0x100, 3), MakeDescriptors(3)};
  std::vector<uint8_t> rejectedBytes = rejected.bytes;
  std::array<int, 3> rejectedDescriptors{};
  for (size_t index = 0; index < rejected.descriptors.size(); index++)
    rejectedDescriptors[index] = rejected.descriptors[index].get();
  EXPECT(queue.TryEnqueue(&rejected) == core::Error::QueueLimit);
  EXPECT(rejected.bytes == rejectedBytes);
  EXPECT(rejected.descriptors.size() == 3);
  for (size_t index = 0; index < rejected.descriptors.size(); index++)
    EXPECT(rejected.descriptors[index].get() == rejectedDescriptors[index]);

  core::OutboundEnvelope noRights{Encode(0x103), MakeDescriptors(1)};
  EXPECT(queue.TryEnqueue(&noRights) == core::Error::UnexpectedDescriptors);
  EXPECT(!noRights.bytes.empty() && noRights.descriptors.size() == 1);
  core::OutboundEnvelope missing{Encode(0x100), {}};
  EXPECT(queue.TryEnqueue(&missing) == core::Error::MissingDescriptors);
  EXPECT(!missing.bytes.empty());
  core::OutboundEnvelope forgedTrailer{Encode(0x103), {}};
  forgedTrailer.bytes.push_back(0xf2);
  EXPECT(queue.TryEnqueue(&forgedTrailer) == core::Error::WrongPayloadSize);
  EXPECT(forgedTrailer.bytes.back() == 0xf2);
}

struct InjectedSendState {
  size_t byteCalls = 0;
  size_t messageCalls = 0;
  size_t observedDescriptors = 0;
  int terminalErrno = 0;
  bool returnZero = false;
  bool alwaysInterrupted = false;
};

ssize_t InjectedSendBytes(int, const void *, size_t byteCount, int,
                          void *context) {
  auto *state = static_cast<InjectedSendState *>(context);
  state->byteCalls++;
  if (state->alwaysInterrupted) {
    errno = EINTR;
    return -1;
  }
  if (state->returnZero)
    return 0;
  if (state->terminalErrno != 0) {
    errno = state->terminalErrno;
    return -1;
  }
  if (state->byteCalls == 1)
    return static_cast<ssize_t>(std::min<size_t>(7, byteCount));
  if (state->byteCalls == 2) {
    errno = EAGAIN;
    return -1;
  }
  return static_cast<ssize_t>(byteCount);
}

ssize_t InjectedSendMessage(int, const msghdr *message, int, void *context) {
  auto *state = static_cast<InjectedSendState *>(context);
  state->messageCalls++;
  cmsghdr *header = CMSG_FIRSTHDR(const_cast<msghdr *>(message));
  EXPECT(header != nullptr && header->cmsg_level == SOL_SOCKET &&
         header->cmsg_type == SCM_RIGHTS);
  state->observedDescriptors = (header->cmsg_len - CMSG_LEN(0)) / sizeof(int);
  if (state->messageCalls == 1) {
    errno = EAGAIN;
    return -1;
  }
  return 1;
}

void TestInjectedAncillaryBackpressure() {
  InjectedSendState state;
  core::SendOperations operations{InjectedSendBytes, InjectedSendMessage,
                                  &state};
  core::BoundedWriteQueue queue(core::Phase2Slice1Policy(), &operations);
  core::OutboundEnvelope offer{Encode(0x100), MakeDescriptors(3)};
  EXPECT(queue.TryEnqueue(&offer) == core::Error::None);
  EXPECT(queue.Flush(-1) == core::FlushResult::WouldBlock);
  EXPECT(state.byteCalls == 2 && state.messageCalls == 0);
  EXPECT(queue.queuedDescriptors() == 3);
  EXPECT(queue.Flush(-1) == core::FlushResult::WouldBlock);
  EXPECT(state.messageCalls == 1 && queue.queuedDescriptors() == 3);
  EXPECT(queue.Flush(-1) == core::FlushResult::Drained);
  EXPECT(state.messageCalls == 2 && state.observedDescriptors == 3);
  EXPECT(queue.queuedDescriptors() == 0 && queue.queuedBytes() == 0);

  InjectedSendState interruptedState;
  interruptedState.alwaysInterrupted = true;
  core::SendOperations interruptedOperations{
      InjectedSendBytes, InjectedSendMessage, &interruptedState};
  core::BoundedWriteQueue interruptedQueue(core::Phase2Slice1Policy(),
                                           &interruptedOperations);
  core::OutboundEnvelope interruptedCommit{Encode(0x103), {}};
  EXPECT(interruptedQueue.TryEnqueue(&interruptedCommit) == core::Error::None);
  EXPECT(interruptedQueue.Flush(-1) == core::FlushResult::WouldBlock);
  EXPECT(interruptedState.byteCalls == 128);
}

void ExpectTerminalAdmissionPreservesOwnership(bool returnZero,
                                               int terminalErrno,
                                               core::FlushResult expectedFlush,
                                               core::Error expectedAdmission,
                                               uint64_t sequence) {
  size_t descriptorsBefore = CountOpenDescriptors();
  {
    InjectedSendState state;
    state.returnZero = returnZero;
    state.terminalErrno = terminalErrno;
    core::SendOperations operations{InjectedSendBytes, InjectedSendMessage,
                                    &state};
    core::BoundedWriteQueue queue(core::Phase2Slice1Policy(), &operations);
    core::OutboundEnvelope accepted{Encode(0x100, sequence),
                                    MakeDescriptors(3)};
    EXPECT(queue.TryEnqueue(&accepted) == core::Error::None);
    EXPECT(accepted.bytes.empty() && accepted.descriptors.empty());
    EXPECT(queue.queuedDescriptors() == 3);
    EXPECT(queue.Flush(-1) == expectedFlush);

    size_t callsAtTerminal = state.byteCalls + state.messageCalls;
    core::OutboundEnvelope rejected{Encode(0x100, sequence + 1),
                                    MakeDescriptors(3)};
    std::vector<uint8_t> rejectedBytes = rejected.bytes;
    std::array<int, 3> rejectedDescriptors{};
    for (size_t index = 0; index < rejected.descriptors.size(); index++)
      rejectedDescriptors[index] = rejected.descriptors[index].get();

    EXPECT(queue.TryEnqueue(&rejected) == expectedAdmission);
    EXPECT(rejected.bytes == rejectedBytes);
    EXPECT(rejected.descriptors.size() == rejectedDescriptors.size());
    for (size_t index = 0; index < rejected.descriptors.size(); index++)
      EXPECT(rejected.descriptors[index].get() == rejectedDescriptors[index]);
    EXPECT(queue.queuedFrames() == 1 && queue.queuedDescriptors() == 3);

    state.returnZero = false;
    state.terminalErrno = 0;
    EXPECT(queue.Flush(-1) == expectedFlush);
    EXPECT(state.byteCalls + state.messageCalls == callsAtTerminal);
  }
  EXPECT(CountOpenDescriptors() == descriptorsBefore);
}

void TestTerminalAdmissionPreservesOwnership() {
  ExpectTerminalAdmissionPreservesOwnership(
      true, 0, core::FlushResult::PeerClosed, core::Error::PeerClosed, 40);
  ExpectTerminalAdmissionPreservesOwnership(
      false, EPIPE, core::FlushResult::PeerClosed, core::Error::PeerClosed, 50);
  ExpectTerminalAdmissionPreservesOwnership(
      false, EIO, core::FlushResult::Error, core::Error::IoError, 60);
}

void TestRealQueueAndReader() {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  int smallBuffer = 512;
  EXPECT(setsockopt(sockets[0], SOL_SOCKET, SO_SNDBUF, &smallBuffer,
                    sizeof(smallBuffer)) == 0);
  std::string setupError;
  EXPECT(core::SetNonBlockingSocket(sockets[0], &setupError));
  EXPECT(core::SetNonBlockingSocket(sockets[1], &setupError));

  core::BoundedWriteQueue queue(core::Phase2Slice1Policy());
  core::OutboundEnvelope offer{Encode(0x100), MakeDescriptors(3)};
  EXPECT(queue.TryEnqueue(&offer) == core::Error::None);
  core::ExactSocketReader reader(core::Phase2Slice1Policy());
  core::InboundEnvelope inbound;
  bool available = false;
  for (size_t attempt = 0; attempt < 1000 && !available; attempt++) {
    core::FlushResult flushed = queue.Flush(sockets[0]);
    if (flushed == core::FlushResult::WouldBlock)
      realSmallSocketWouldBlock = true;
    EXPECT(flushed == core::FlushResult::Drained ||
           flushed == core::FlushResult::WouldBlock);
    core::ReceiveResult received = reader.Receive(sockets[1]);
    EXPECT(received == core::ReceiveResult::Progress ||
           received == core::ReceiveResult::WouldBlock);
    EXPECT(reader.Next(&inbound, &available) == core::Error::None);
  }
  EXPECT(available);
  EXPECT(inbound.envelope.header.kind == 0x100);
  EXPECT(inbound.envelope.payload.size() == 80);
  EXPECT(inbound.descriptors.size() == 3);
  for (const core::OwnedDescriptor &descriptor : inbound.descriptors)
    EXPECT((fcntl(descriptor.get(), F_GETFD) & FD_CLOEXEC) != 0);
  EXPECT(queue.queuedFrames() == 0 && queue.queuedDescriptors() == 0);
  close(sockets[0]);
  close(sockets[1]);
}

void TestUnexpectedRightsInFragments() {
  auto run = [](bool inPayload) {
    int sockets[2];
    EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
    std::string error;
    EXPECT(core::SetNonBlockingSocket(sockets[1], &error));
    std::vector<uint8_t> encoded = Encode(0x100);
    size_t initial = inPayload ? core::kHeaderBytes + 7 : 5;
    EXPECT(WriteAll(sockets[0], std::span(encoded).first(initial)));
    core::ExactSocketReader reader(core::Phase2Slice1Policy());
    EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Progress);
    core::OwnedDescriptor source = MakeDescriptor();
    int sourceValue = source.get();
    size_t before = CountOpenDescriptors();
    std::span<const uint8_t> fragment(encoded.data() + initial, 3);
    EXPECT(SendRights(sockets[0], fragment,
                      std::span<const int>(&sourceValue, 1)));
    EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Error);
    EXPECT(reader.terminalError() == core::Error::UnexpectedDescriptors);
    EXPECT(CountOpenDescriptors() == before);
    EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Error);
    EXPECT(!reader.cleanEof());
    close(sockets[0]);
    close(sockets[1]);
  };
  run(false);
  run(true);
}

core::Error ReceiveToTerminal(std::span<const uint8_t> bytes) {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  EXPECT(WriteAll(sockets[0], bytes));
  EXPECT(shutdown(sockets[0], SHUT_WR) == 0);
  core::ExactSocketReader reader(core::Phase2Slice1Policy());
  core::ReceiveResult result = core::ReceiveResult::Progress;
  for (size_t attempt = 0;
       attempt < 20 && result != core::ReceiveResult::Error &&
       result != core::ReceiveResult::CleanEof;
       attempt++)
    result = reader.Receive(sockets[1]);
  core::Error error = reader.terminalError();
  close(sockets[0]);
  close(sockets[1]);
  return error;
}

void TestEofBoundaries() {
  std::vector<uint8_t> offer = Encode(0x100);
  EXPECT(ReceiveToTerminal(std::span(offer).first(7)) ==
         core::Error::TruncatedFrame);
  EXPECT(ReceiveToTerminal(std::span(offer).first(core::kHeaderBytes + 7)) ==
         core::Error::TruncatedFrame);
  EXPECT(ReceiveToTerminal(offer) == core::Error::MissingDescriptors);

  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  std::vector<uint8_t> commit = Encode(0x103);
  EXPECT(WriteAll(sockets[0], commit));
  EXPECT(shutdown(sockets[0], SHUT_WR) == 0);
  core::ExactSocketReader reader(core::Phase2Slice1Policy());
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Progress);
  core::InboundEnvelope inbound;
  bool available = false;
  EXPECT(reader.Next(&inbound, &available) == core::Error::None && available);
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::CleanEof);
  EXPECT(reader.terminalError() == core::Error::None);
  close(sockets[0]);
  close(sockets[1]);
}

void TestInboundTrailerValidation() {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  std::string error;
  EXPECT(core::SetNonBlockingSocket(sockets[1], &error));
  std::vector<uint8_t> offer = Encode(0x100);
  EXPECT(WriteAll(sockets[0], offer));
  core::ExactSocketReader reader(core::Phase2Slice1Policy());
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Progress);
  std::vector<core::OwnedDescriptor> sources = MakeDescriptors(3);
  std::array<int, 3> values{};
  for (size_t index = 0; index < sources.size(); index++)
    values[index] = sources[index].get();
  uint8_t wrongMarker = 0xf1;
  size_t before = CountOpenDescriptors();
  EXPECT(SendRights(sockets[0], std::span<const uint8_t>(&wrongMarker, 1),
                    values));
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Error);
  EXPECT(reader.terminalError() == core::Error::MalformedAncillary);
  EXPECT(CountOpenDescriptors() == before);
  close(sockets[0]);
  close(sockets[1]);

  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  EXPECT(core::SetNonBlockingSocket(sockets[1], &error));
  std::vector<uint8_t> commit = Encode(0x103);
  EXPECT(WriteAll(sockets[0], commit));
  core::ExactSocketReader noRightsReader(core::Phase2Slice1Policy());
  EXPECT(noRightsReader.Receive(sockets[1]) == core::ReceiveResult::Progress);
  core::InboundEnvelope inbound;
  bool available = false;
  EXPECT(noRightsReader.Next(&inbound, &available) == core::Error::None &&
         available);
  core::OwnedDescriptor source = MakeDescriptor();
  int sourceValue = source.get();
  uint8_t forgedMarker = 0xf2;
  before = CountOpenDescriptors();
  EXPECT(SendRights(sockets[0], std::span<const uint8_t>(&forgedMarker, 1),
                    std::span<const int>(&sourceValue, 1)));
  EXPECT(noRightsReader.Receive(sockets[1]) == core::ReceiveResult::Error);
  EXPECT(noRightsReader.terminalError() == core::Error::UnexpectedDescriptors);
  EXPECT(CountOpenDescriptors() == before);
  close(sockets[0]);
  close(sockets[1]);
}

void TestRealExtraRightsClose() {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  std::string error;
  EXPECT(core::SetNonBlockingSocket(sockets[1], &error));
  std::vector<uint8_t> offer = Encode(0x100);
  EXPECT(WriteAll(sockets[0], offer));
  core::ExactSocketReader reader(core::Phase2Slice1Policy());
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Progress);

  core::OwnedDescriptor source = MakeDescriptor();
  std::vector<int> descriptors(64, source.get());
  uint8_t marker = 0xf2;
  size_t before = CountOpenDescriptors();
  EXPECT(SendRights(sockets[0], std::span<const uint8_t>(&marker, 1),
                    descriptors));
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Error);
  EXPECT(reader.terminalError() == core::Error::UnexpectedDescriptors);
  EXPECT(CountOpenDescriptors() == before);
  close(sockets[0]);
  close(sockets[1]);
}

struct TruncationInjection {
  bool forced = false;
};

struct InterruptedReceiveInjection {
  size_t calls = 0;
};

ssize_t AlwaysInterruptReceive(int, msghdr *, int, void *context) {
  auto *injection = static_cast<InterruptedReceiveInjection *>(context);
  injection->calls++;
  errno = EINTR;
  return -1;
}

ssize_t ReceiveAndForceTruncation(int descriptor, msghdr *message, int flags,
                                  void *context) {
  ssize_t received = recvmsg(descriptor, message, flags);
  auto *injection = static_cast<TruncationInjection *>(context);
  if (received > 0 && CMSG_FIRSTHDR(message)) {
    message->msg_flags |= MSG_CTRUNC;
    injection->forced = true;
  }
  return received;
}

void TestInjectedTruncationClosesVisibleRights() {
  int sockets[2];
  EXPECT(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0);
  std::string error;
  EXPECT(core::SetNonBlockingSocket(sockets[1], &error));
  std::vector<uint8_t> offer = Encode(0x100);
  EXPECT(WriteAll(sockets[0], offer));
  core::OwnedDescriptor source = MakeDescriptor();
  int sourceValue = source.get();
  uint8_t marker = 0xf2;
  size_t before = CountOpenDescriptors();
  EXPECT(SendRights(sockets[0], std::span<const uint8_t>(&marker, 1),
                    std::span<const int>(&sourceValue, 1)));
  TruncationInjection injection;
  core::ReceiveOperations operations{ReceiveAndForceTruncation, &injection};
  core::ExactSocketReader reader(core::Phase2Slice1Policy(), &operations);
  EXPECT(reader.Receive(sockets[1]) == core::ReceiveResult::Error);
  EXPECT(injection.forced);
  EXPECT(reader.terminalError() == core::Error::MalformedAncillary);
  EXPECT(CountOpenDescriptors() == before);
  close(sockets[0]);
  close(sockets[1]);
}

void TestInjectedReceiveEintrBound() {
  InterruptedReceiveInjection injection;
  core::ReceiveOperations operations{AlwaysInterruptReceive, &injection};
  core::ExactSocketReader reader(core::Phase2Slice1Policy(), &operations);
  EXPECT(reader.Receive(-1) == core::ReceiveResult::WouldBlock);
  EXPECT(injection.calls == 128);
  EXPECT(reader.terminalError() == core::Error::None);
}

} // namespace

int main() {
  TestTransactionalEnqueue();
  TestInjectedAncillaryBackpressure();
  TestTerminalAdmissionPreservesOwnership();
  TestRealQueueAndReader();
  TestUnexpectedRightsInFragments();
  TestEofBoundaries();
  TestInboundTrailerValidation();
  TestRealExtraRightsClose();
  TestInjectedTruncationClosesVisibleRights();
  TestInjectedReceiveEintrBound();
  std::printf("{\"schema\":1,\"assertions\":%zu,\"status\":\"pass\","
              "\"realSmallSocketWouldBlock\":%s,"
              "\"evidence\":[\"real-scm-rights-roundtrip\","
              "\"real-unexpected-and-extra-rights-close\","
              "\"real-descriptor-trailer-validation\","
              "\"real-clean-and-truncated-eof\","
              "\"injected-ancillary-eagain-and-partial-prefix\","
              "\"terminal-admission-preserves-descriptor-ownership\","
              "\"injected-bounded-eintr\","
              "\"injected-msg-ctrunc-visible-rights-close\"]}\n",
              assertions, realSmallSocketWouldBlock ? "true" : "false");
  return 0;
}
