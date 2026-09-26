#include "protocol.h"

#include <fcntl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#include <array>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <poll.h>
#include <spawn.h>

using namespace yore::native::phase1;

extern char **environ;

namespace {

size_t assertions = 0;

void Expect(bool condition, const char *message) {
  assertions++;
  if (condition) return;
  std::cerr << "protocol test failed: " << message << "\n";
  std::exit(1);
}

Header HeartbeatHeader(uint64_t sequence = 1) {
  Header header;
  header.kind = MessageKind::Heartbeat;
  header.session = 0x0102030405060708ULL;
  header.generation = 0x1112131415161718ULL;
  header.sequence = sequence;
  return header;
}

std::vector<uint8_t> HeartbeatPayload() {
  std::vector<uint8_t> payload(16);
  StoreU64(payload, 0, 0x2122232425262728ULL);
  StoreU64(payload, 8, 0x3132333435363738ULL);
  return payload;
}

void TestExactEncoding() {
  ProtocolError error = ProtocolError::IoError;
  std::vector<uint8_t> encoded = EncodeFrame(HeartbeatHeader(), HeartbeatPayload(), &error);
  Expect(error == ProtocolError::None, "heartbeat encodes");
  Expect(encoded.size() == 56, "heartbeat frame has exact length");
  std::array<uint8_t, 40> expected = {
      0x59, 0x4f, 0x52, 0x45, 0x01, 0x00, 0x03, 0x00, 0x28, 0x00,
      0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x08, 0x07, 0x06, 0x05,
      0x04, 0x03, 0x02, 0x01, 0x18, 0x17, 0x16, 0x15, 0x14, 0x13,
      0x12, 0x11, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  };
  Expect(std::equal(expected.begin(), expected.end(), encoded.begin()),
         "header uses exact little-endian bytes, not struct ABI");
  Expect(encoded[40] == 0x28 && encoded[47] == 0x21, "payload is little-endian");

  Frame decoded;
  size_t consumed = 0;
  Expect(DecodeFramePrefix(encoded, &decoded, &consumed) == ProtocolError::None,
         "exact frame decodes");
  Expect(consumed == encoded.size(), "decoder reports exact consumption");
  Expect(decoded.header.session == HeartbeatHeader().session, "session round trips");
  Expect(LoadU64(decoded.payload, 8) == 0x3132333435363738ULL,
         "payload value round trips");
}

void TestMalformedFrames() {
  ProtocolError ignored;
  std::vector<uint8_t> valid = EncodeFrame(HeartbeatHeader(), HeartbeatPayload(), &ignored);
  Frame frame;
  size_t consumed = 0;
  Expect(DecodeFramePrefix(std::span(valid).first(39), &frame, &consumed) ==
             ProtocolError::NeedMoreData,
         "truncated header waits");
  Expect(DecodeFramePrefix(std::span(valid).first(55), &frame, &consumed) ==
             ProtocolError::NeedMoreData,
         "truncated payload waits");

  auto mutate = [&](size_t offset, uint8_t value, ProtocolError expected) {
    std::vector<uint8_t> bytes = valid;
    bytes[offset] = value;
    Expect(DecodeFramePrefix(bytes, &frame, &consumed) == expected,
           ProtocolErrorName(expected));
  };
  mutate(0, 0, ProtocolError::BadMagic);
  mutate(4, 2, ProtocolError::BadVersion);
  mutate(6, 99, ProtocolError::UnknownKind);
  mutate(8, 39, ProtocolError::BadHeaderSize);
  mutate(10, 1, ProtocolError::BadFlags);
  mutate(12, 0xff, ProtocolError::WrongPayloadSize);
  std::vector<uint8_t> zeroSession = valid;
  std::fill(zeroSession.begin() + 16, zeroSession.begin() + 24, 0);
  Expect(DecodeFramePrefix(zeroSession, &frame, &consumed) == ProtocolError::ZeroCorrelation,
         "zero session rejected");

  Header wrongSize = HeartbeatHeader();
  std::vector<uint8_t> shortPayload(8);
  Expect(EncodeFrame(wrongSize, shortPayload, &ignored).empty() &&
             ignored == ProtocolError::WrongPayloadSize,
         "encoder rejects wrong fixed payload size");

  std::vector<uint8_t> excessivePayloadHeader = valid;
  StoreU32(excessivePayloadHeader, 12, kMaximumPayloadBytes + 1);
  Expect(DecodeFramePrefix(excessivePayloadHeader, &frame, &consumed) ==
             ProtocolError::PayloadTooLarge,
         "decoder rejects payload beyond the wire limit");
}

void TestStreamingAndBounds() {
  ProtocolError error;
  std::vector<uint8_t> first = EncodeFrame(HeartbeatHeader(1), HeartbeatPayload(), &error);
  std::vector<uint8_t> second = EncodeFrame(HeartbeatHeader(2), HeartbeatPayload(), &error);
  StreamDecoder decoder;
  Expect(decoder.Append(std::span(first).first(7)) == ProtocolError::None,
         "fragment one accepted");
  Frame frame;
  bool available = true;
  Expect(decoder.Next(&frame, &available) == ProtocolError::None && !available,
         "fragment does not produce frame");
  std::vector<uint8_t> remainder(first.begin() + 7, first.end());
  remainder.insert(remainder.end(), second.begin(), second.end());
  Expect(decoder.Append(remainder) == ProtocolError::None, "remainder accepted");
  Expect(decoder.Next(&frame, &available) == ProtocolError::None && available &&
             frame.header.sequence == 1,
         "first streamed frame decoded");
  Expect(decoder.Next(&frame, &available) == ProtocolError::None && available &&
             frame.header.sequence == 2,
         "second streamed frame decoded");
  Expect(decoder.Next(&frame, &available) == ProtocolError::None && !available,
         "stream fully drained");

  std::vector<uint8_t> excessive(kMaximumBufferedReadBytes + 1);
  Expect(decoder.Append(excessive) == ProtocolError::BufferLimit,
         "read buffer cap is enforced");

  BoundedWriteQueue queue;
  for (size_t index = 0; index < kMaximumQueuedFrames; index++)
    Expect(queue.Enqueue(first) == ProtocolError::None, "bounded frame enqueued");
  Expect(queue.Enqueue(first) == ProtocolError::QueueLimit, "frame-count cap is enforced");

  int sockets[2];
  Expect(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0, "socketpair created");
  BoundedWriteQueue one;
  Expect(one.Enqueue(first) == ProtocolError::None, "flush frame enqueued");
  Expect(one.Flush(sockets[0]) == FlushResult::Drained, "queue flushes without blocking");
  std::vector<uint8_t> received(first.size());
  Expect(read(sockets[1], received.data(), received.size()) ==
             static_cast<ssize_t>(received.size()),
         "peer receives exact frame");
  Expect(received == first, "flush preserves bytes");
  close(sockets[0]);
  close(sockets[1]);
}

void TestStaleCorrelation() {
  Header header = HeartbeatHeader(1);
  PeerValidator validator(header.session, header.generation);
  Expect(validator.Accept(header) == ProtocolError::None, "first sequence accepted");
  Expect(validator.Accept(header) == ProtocolError::StaleSequence,
         "duplicate sequence rejected");
  header.sequence = 2;
  header.session++;
  Expect(validator.Accept(header) == ProtocolError::StaleSession, "stale session rejected");
  header.session--;
  header.generation++;
  Expect(validator.Accept(header) == ProtocolError::StaleGeneration,
         "stale generation rejected");
  header.generation--;
  Expect(validator.Accept(header) == ProtocolError::None, "next valid sequence accepted");
}

void TestTerminalDrainAndTrailingFailure() {
  Header ackHeader = HeartbeatHeader(9);
  ackHeader.kind = MessageKind::ShutdownAck;
  std::array<uint8_t, 8> ackPayload{};
  StoreU64(ackPayload, 0, 7);
  ProtocolError error;
  std::vector<uint8_t> ack = EncodeFrame(ackHeader, ackPayload, &error);
  Expect(error == ProtocolError::None, "shutdown acknowledgement encodes");

  StreamDecoder cleanEof;
  Expect(cleanEof.Append(ack) == ProtocolError::None, "terminal frame buffered");
  Frame frame;
  bool available = false;
  Expect(cleanEof.Next(&frame, &available) == ProtocolError::None && available &&
             frame.header.kind == MessageKind::ShutdownAck,
         "terminal acknowledgement drains before EOF classification");
  Expect(cleanEof.bufferedBytes() == 0, "ack plus EOF has no truncated tail");

  StreamDecoder invalidTail;
  std::vector<uint8_t> combined = ack;
  combined.insert(combined.end(), kHeaderBytes, 0);
  Expect(invalidTail.Append(combined) == ProtocolError::None, "ack and invalid tail buffered");
  Expect(invalidTail.Next(&frame, &available) == ProtocolError::None && available,
         "ack before invalid tail is observable");
  Expect(invalidTail.Next(&frame, &available) == ProtocolError::BadMagic,
         "invalid trailing message remains fatal after ack");

  StreamDecoder truncatedTail;
  combined = ack;
  combined.insert(combined.end(), 7, 0x59);
  Expect(truncatedTail.Append(combined) == ProtocolError::None, "ack and truncated tail buffered");
  Expect(truncatedTail.Next(&frame, &available) == ProtocolError::None && available,
         "ack before truncated tail drains");
  Expect(truncatedTail.Next(&frame, &available) == ProtocolError::None && !available &&
             truncatedTail.bufferedBytes() == 7,
         "EOF owner can reject the preserved truncated tail");

  StreamDecoder overBudgetTail;
  std::vector<uint8_t> burst;
  for (uint64_t sequence = 1; sequence <= 65; sequence++) {
    std::vector<uint8_t> heartbeat =
        EncodeFrame(HeartbeatHeader(sequence), HeartbeatPayload(), &error);
    burst.insert(burst.end(), heartbeat.begin(), heartbeat.end());
  }
  burst.insert(burst.end(), kHeaderBytes, 0);
  Expect(overBudgetTail.Append(burst) == ProtocolError::None,
         "final burst beyond one decode budget is buffered within the exact cap");
  for (size_t decoded = 0; decoded < 64; decoded++)
    Expect(overBudgetTail.Next(&frame, &available) == ProtocolError::None && available,
           "first tick drains only its bounded valid-frame budget");
  Expect(overBudgetTail.bufferedBytes() > kHeaderBytes,
         "bounded first tick preserves the final valid frame and malformed tail");
  Expect(overBudgetTail.Next(&frame, &available) == ProtocolError::None && available &&
             frame.header.sequence == 65,
         "next tick drains the remaining valid frame");
  Expect(overBudgetTail.Next(&frame, &available) == ProtocolError::BadMagic,
         "malformed tail after an over-budget final burst remains fatal");
}

void TestQuietPollAndLowDescriptorSpawn() {
  int quiet[2];
  Expect(socketpair(AF_UNIX, SOCK_STREAM, 0, quiet) == 0, "quiet socketpair created");
  pollfd inputOnly = {quiet[0], POLLIN, 0};
  auto started = std::chrono::steady_clock::now();
  Expect(poll(&inputOnly, 1, 25) == 0, "quiet input-only poll waits instead of busy-spinning");
  auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::steady_clock::now() - started);
  Expect(elapsed.count() >= 15, "quiet poll consumed a bounded idle wait");
  close(quiet[0]);
  close(quiet[1]);

  int savedStdin = dup(STDIN_FILENO);
  close(STDIN_FILENO);
  int sockets[2];
  Expect(socketpair(AF_UNIX, SOCK_STREAM, 0, sockets) == 0, "low descriptor socketpair created");
  Expect(sockets[0] == STDIN_FILENO, "collision fixture acquired descriptor zero");
  std::string relocationError;
  Expect(RelocateDescriptorAtLeast(&sockets[0], 10, &relocationError) &&
             RelocateDescriptorAtLeast(&sockets[1], 10, &relocationError),
         "both transport ends relocate above spawn target descriptors");
  Expect(sockets[0] >= 10 && sockets[1] >= 10 && sockets[0] != sockets[1],
         "relocated descriptors are distinct and collision-free");

  posix_spawn_file_actions_t actions;
  Expect(posix_spawn_file_actions_init(&actions) == 0, "spawn actions initialize");
  Expect(posix_spawn_file_actions_addclose(&actions, sockets[0]) == 0,
         "child closes relocated parent endpoint first");
  Expect(posix_spawn_file_actions_adddup2(&actions, sockets[1], kInheritedTransportFd) == 0,
         "child duplicates relocated endpoint to fixed private descriptor");
  Expect(posix_spawn_file_actions_addclose(&actions, sockets[1]) == 0,
         "child closes relocated source after duplication");
  char shell[] = "/bin/sh";
  char option[] = "-c";
  char command[] = "test -S /dev/fd/3";
  char *arguments[] = {shell, option, command, nullptr};
  pid_t child = -1;
  Expect(posix_spawn(&child, shell, &actions, nullptr, arguments, environ) == 0,
         "low-descriptor child spawned");
  posix_spawn_file_actions_destroy(&actions);
  int status = -1;
  Expect(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0,
         "spawned child retained the intended socket at descriptor three");
  close(sockets[0]);
  close(sockets[1]);
  if (savedStdin >= 0) {
    Expect(dup2(savedStdin, STDIN_FILENO) == STDIN_FILENO, "stdin restored after collision test");
    close(savedStdin);
  }

  int inheritance[2];
  Expect(socketpair(AF_UNIX, SOCK_STREAM, 0, inheritance) == 0,
         "inheritance socketpair created");
  int descriptorFlags = fcntl(inheritance[0], F_GETFD);
  Expect(descriptorFlags >= 0 &&
             fcntl(inheritance[0], F_SETFD, descriptorFlags | FD_CLOEXEC) == 0,
         "private endpoint marked close-on-exec");
  char sleepPath[] = "/bin/sleep";
  char duration[] = "0.1";
  char *sleepArguments[] = {sleepPath, duration, nullptr};
  pid_t sleeper = -1;
  Expect(posix_spawn(&sleeper, sleepPath, nullptr, nullptr, sleepArguments, environ) == 0,
         "exec inheritance probe spawned");
  close(inheritance[0]);
  char byte;
  Expect(read(inheritance[1], &byte, 1) == 0,
         "exec child did not inherit the close-on-exec private endpoint");
  int sleeperStatus = -1;
  Expect(waitpid(sleeper, &sleeperStatus, WNOHANG) == 0,
         "endpoint reached EOF while exec child was still alive");
  Expect(waitpid(sleeper, &sleeperStatus, 0) == sleeper && WIFEXITED(sleeperStatus),
         "inheritance probe child reaped deterministically");
  close(inheritance[1]);
}

}  // namespace

int main() {
  TestExactEncoding();
  TestMalformedFrames();
  TestStreamingAndBounds();
  TestStaleCorrelation();
  TestTerminalDrainAndTrailingFailure();
  TestQuietPollAndLowDescriptorSpawn();
  std::cout << "{\"schema\":1,\"assertions\":" << assertions
            << ",\"status\":\"pass\"}\n";
  return 0;
}
