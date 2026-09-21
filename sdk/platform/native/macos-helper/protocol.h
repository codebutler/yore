#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <span>
#include <string>
#include <vector>

namespace yore::native::phase1 {

constexpr uint32_t kMagic = 0x45524f59;  // "YORE" in little-endian bytes.
constexpr uint16_t kProtocolVersion = 1;
constexpr uint16_t kHeaderBytes = 40;
constexpr uint32_t kMaximumPayloadBytes = 256;
constexpr size_t kMaximumQueuedFrames = 64;
constexpr size_t kMaximumQueuedBytes = 16 * 1024;
constexpr size_t kMaximumBufferedReadBytes = 16 * 1024;
constexpr int kInheritedTransportFd = 3;

enum class MessageKind : uint16_t {
  Hello = 1,
  HelloAck = 2,
  Heartbeat = 3,
  ShutdownRequest = 4,
  ShutdownAck = 5,
  ProtocolError = 6,
};

struct Header {
  uint16_t version = kProtocolVersion;
  MessageKind kind = MessageKind::ProtocolError;
  uint16_t flags = 0;
  uint32_t payloadBytes = 0;
  uint64_t session = 0;
  uint64_t generation = 0;
  uint64_t sequence = 0;
};

struct Frame {
  Header header;
  std::vector<uint8_t> payload;
};

enum class ProtocolError {
  None,
  NeedMoreData,
  BadMagic,
  BadVersion,
  BadHeaderSize,
  BadFlags,
  UnknownKind,
  PayloadTooLarge,
  WrongPayloadSize,
  ZeroCorrelation,
  BufferLimit,
  QueueLimit,
  StaleSession,
  StaleGeneration,
  StaleSequence,
  IoError,
};

const char *ProtocolErrorName(ProtocolError error);
size_t PayloadSizeFor(MessageKind kind);

void StoreU16(std::span<uint8_t> output, size_t offset, uint16_t value);
void StoreU32(std::span<uint8_t> output, size_t offset, uint32_t value);
void StoreU64(std::span<uint8_t> output, size_t offset, uint64_t value);
uint16_t LoadU16(std::span<const uint8_t> input, size_t offset);
uint32_t LoadU32(std::span<const uint8_t> input, size_t offset);
uint64_t LoadU64(std::span<const uint8_t> input, size_t offset);

std::vector<uint8_t> EncodeFrame(const Header &header,
                                 std::span<const uint8_t> payload,
                                 ProtocolError *error);
ProtocolError DecodeFramePrefix(std::span<const uint8_t> bytes,
                                Frame *frame,
                                size_t *consumed);

class StreamDecoder {
 public:
  ProtocolError Append(std::span<const uint8_t> bytes);
  ProtocolError Next(Frame *frame, bool *available);
  size_t bufferedBytes() const { return buffer_.size(); }

 private:
  std::vector<uint8_t> buffer_;
};

enum class FlushResult { Drained, WouldBlock, PeerClosed, Error };

class BoundedWriteQueue {
 public:
  ProtocolError Enqueue(std::vector<uint8_t> frame);
  FlushResult Flush(int descriptor);
  size_t queuedFrames() const { return frames_.size(); }
  size_t queuedBytes() const { return queuedBytes_; }

 private:
  struct PendingFrame {
    std::vector<uint8_t> bytes;
    size_t offset = 0;
  };
  std::deque<PendingFrame> frames_;
  size_t queuedBytes_ = 0;
};

class PeerValidator {
 public:
  PeerValidator(uint64_t session, uint64_t generation)
      : session_(session), generation_(generation) {}

  ProtocolError Accept(const Header &header);
  uint64_t lastSequence() const { return lastSequence_; }

 private:
  uint64_t session_;
  uint64_t generation_;
  uint64_t lastSequence_ = 0;
};

bool SetNonBlockingSocket(int descriptor, std::string *error);
bool RelocateDescriptorAtLeast(int *descriptor, int minimum, std::string *error);

}  // namespace yore::native::phase1
