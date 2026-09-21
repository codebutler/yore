#include "protocol.h"

#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <limits>

namespace yore::native::phase1 {

namespace {

bool KnownKind(MessageKind kind) {
  switch (kind) {
    case MessageKind::Hello:
    case MessageKind::HelloAck:
    case MessageKind::Heartbeat:
    case MessageKind::ShutdownRequest:
    case MessageKind::ShutdownAck:
    case MessageKind::ProtocolError:
      return true;
  }
  return false;
}

}  // namespace

const char *ProtocolErrorName(ProtocolError error) {
  switch (error) {
    case ProtocolError::None:
      return "none";
    case ProtocolError::NeedMoreData:
      return "need-more-data";
    case ProtocolError::BadMagic:
      return "bad-magic";
    case ProtocolError::BadVersion:
      return "bad-version";
    case ProtocolError::BadHeaderSize:
      return "bad-header-size";
    case ProtocolError::BadFlags:
      return "bad-flags";
    case ProtocolError::UnknownKind:
      return "unknown-kind";
    case ProtocolError::PayloadTooLarge:
      return "payload-too-large";
    case ProtocolError::WrongPayloadSize:
      return "wrong-payload-size";
    case ProtocolError::ZeroCorrelation:
      return "zero-correlation";
    case ProtocolError::BufferLimit:
      return "buffer-limit";
    case ProtocolError::QueueLimit:
      return "queue-limit";
    case ProtocolError::StaleSession:
      return "stale-session";
    case ProtocolError::StaleGeneration:
      return "stale-generation";
    case ProtocolError::StaleSequence:
      return "stale-sequence";
    case ProtocolError::IoError:
      return "io-error";
  }
  return "unknown-error";
}

size_t PayloadSizeFor(MessageKind kind) {
  switch (kind) {
    case MessageKind::Hello:
      return 24;
    case MessageKind::HelloAck:
      return 16;
    case MessageKind::Heartbeat:
      return 16;
    case MessageKind::ShutdownRequest:
      return 4;
    case MessageKind::ShutdownAck:
      return 8;
    case MessageKind::ProtocolError:
      return 4;
  }
  return std::numeric_limits<size_t>::max();
}

void StoreU16(std::span<uint8_t> output, size_t offset, uint16_t value) {
  output[offset] = static_cast<uint8_t>(value);
  output[offset + 1] = static_cast<uint8_t>(value >> 8);
}

void StoreU32(std::span<uint8_t> output, size_t offset, uint32_t value) {
  for (size_t index = 0; index < 4; index++)
    output[offset + index] = static_cast<uint8_t>(value >> (index * 8));
}

void StoreU64(std::span<uint8_t> output, size_t offset, uint64_t value) {
  for (size_t index = 0; index < 8; index++)
    output[offset + index] = static_cast<uint8_t>(value >> (index * 8));
}

uint16_t LoadU16(std::span<const uint8_t> input, size_t offset) {
  return static_cast<uint16_t>(input[offset]) |
         static_cast<uint16_t>(input[offset + 1]) << 8;
}

uint32_t LoadU32(std::span<const uint8_t> input, size_t offset) {
  uint32_t value = 0;
  for (size_t index = 0; index < 4; index++)
    value |= static_cast<uint32_t>(input[offset + index]) << (index * 8);
  return value;
}

uint64_t LoadU64(std::span<const uint8_t> input, size_t offset) {
  uint64_t value = 0;
  for (size_t index = 0; index < 8; index++)
    value |= static_cast<uint64_t>(input[offset + index]) << (index * 8);
  return value;
}

std::vector<uint8_t> EncodeFrame(const Header &header,
                                 std::span<const uint8_t> payload,
                                 ProtocolError *error) {
  auto fail = [&](ProtocolError value) {
    if (error) *error = value;
    return std::vector<uint8_t>();
  };
  if (!KnownKind(header.kind)) return fail(ProtocolError::UnknownKind);
  if (header.version != kProtocolVersion) return fail(ProtocolError::BadVersion);
  if (header.flags != 0) return fail(ProtocolError::BadFlags);
  if (header.session == 0 || header.generation == 0 || header.sequence == 0)
    return fail(ProtocolError::ZeroCorrelation);
  if (payload.size() > kMaximumPayloadBytes) return fail(ProtocolError::PayloadTooLarge);
  if (payload.size() != PayloadSizeFor(header.kind))
    return fail(ProtocolError::WrongPayloadSize);

  std::vector<uint8_t> output(kHeaderBytes + payload.size());
  StoreU32(output, 0, kMagic);
  StoreU16(output, 4, header.version);
  StoreU16(output, 6, static_cast<uint16_t>(header.kind));
  StoreU16(output, 8, kHeaderBytes);
  StoreU16(output, 10, header.flags);
  StoreU32(output, 12, static_cast<uint32_t>(payload.size()));
  StoreU64(output, 16, header.session);
  StoreU64(output, 24, header.generation);
  StoreU64(output, 32, header.sequence);
  std::copy(payload.begin(), payload.end(), output.begin() + kHeaderBytes);
  if (error) *error = ProtocolError::None;
  return output;
}

ProtocolError DecodeFramePrefix(std::span<const uint8_t> bytes,
                                Frame *frame,
                                size_t *consumed) {
  if (consumed) *consumed = 0;
  if (bytes.size() < kHeaderBytes) return ProtocolError::NeedMoreData;
  if (LoadU32(bytes, 0) != kMagic) return ProtocolError::BadMagic;
  if (LoadU16(bytes, 4) != kProtocolVersion) return ProtocolError::BadVersion;
  MessageKind kind = static_cast<MessageKind>(LoadU16(bytes, 6));
  if (!KnownKind(kind)) return ProtocolError::UnknownKind;
  if (LoadU16(bytes, 8) != kHeaderBytes) return ProtocolError::BadHeaderSize;
  if (LoadU16(bytes, 10) != 0) return ProtocolError::BadFlags;
  uint32_t payloadBytes = LoadU32(bytes, 12);
  if (payloadBytes > kMaximumPayloadBytes) return ProtocolError::PayloadTooLarge;
  if (payloadBytes != PayloadSizeFor(kind)) return ProtocolError::WrongPayloadSize;
  if (bytes.size() < kHeaderBytes + payloadBytes) return ProtocolError::NeedMoreData;

  Header header;
  header.kind = kind;
  header.payloadBytes = payloadBytes;
  header.session = LoadU64(bytes, 16);
  header.generation = LoadU64(bytes, 24);
  header.sequence = LoadU64(bytes, 32);
  if (header.session == 0 || header.generation == 0 || header.sequence == 0)
    return ProtocolError::ZeroCorrelation;
  frame->header = header;
  frame->payload.assign(bytes.begin() + kHeaderBytes,
                        bytes.begin() + kHeaderBytes + payloadBytes);
  if (consumed) *consumed = kHeaderBytes + payloadBytes;
  return ProtocolError::None;
}

ProtocolError StreamDecoder::Append(std::span<const uint8_t> bytes) {
  if (bytes.size() > kMaximumBufferedReadBytes - buffer_.size())
    return ProtocolError::BufferLimit;
  buffer_.insert(buffer_.end(), bytes.begin(), bytes.end());
  return ProtocolError::None;
}

ProtocolError StreamDecoder::Next(Frame *frame, bool *available) {
  *available = false;
  size_t consumed = 0;
  ProtocolError result = DecodeFramePrefix(buffer_, frame, &consumed);
  if (result == ProtocolError::NeedMoreData) return ProtocolError::None;
  if (result != ProtocolError::None) return result;
  buffer_.erase(buffer_.begin(), buffer_.begin() + consumed);
  *available = true;
  return ProtocolError::None;
}

ProtocolError BoundedWriteQueue::Enqueue(std::vector<uint8_t> frame) {
  if (frame.empty() || frame.size() > kHeaderBytes + kMaximumPayloadBytes)
    return ProtocolError::PayloadTooLarge;
  if (frames_.size() == kMaximumQueuedFrames ||
      frame.size() > kMaximumQueuedBytes - queuedBytes_)
    return ProtocolError::QueueLimit;
  queuedBytes_ += frame.size();
  frames_.push_back({std::move(frame), 0});
  return ProtocolError::None;
}

FlushResult BoundedWriteQueue::Flush(int descriptor) {
  constexpr size_t kMaximumSyscallsPerFlush = 128;
  for (size_t attempt = 0; attempt < kMaximumSyscallsPerFlush && !frames_.empty(); attempt++) {
    PendingFrame &frame = frames_.front();
    ssize_t written = write(descriptor, frame.bytes.data() + frame.offset,
                            frame.bytes.size() - frame.offset);
    if (written > 0) {
      frame.offset += static_cast<size_t>(written);
      queuedBytes_ -= static_cast<size_t>(written);
      if (frame.offset == frame.bytes.size()) frames_.pop_front();
      continue;
    }
    if (written == 0) return FlushResult::PeerClosed;
    if (errno == EAGAIN || errno == EWOULDBLOCK) return FlushResult::WouldBlock;
    if (errno == EINTR) continue;
    if (errno == EPIPE || errno == ECONNRESET) return FlushResult::PeerClosed;
    return FlushResult::Error;
  }
  return frames_.empty() ? FlushResult::Drained : FlushResult::WouldBlock;
}

ProtocolError PeerValidator::Accept(const Header &header) {
  if (header.session != session_) return ProtocolError::StaleSession;
  if (header.generation != generation_) return ProtocolError::StaleGeneration;
  if (header.sequence <= lastSequence_) return ProtocolError::StaleSequence;
  lastSequence_ = header.sequence;
  return ProtocolError::None;
}

bool SetNonBlockingSocket(int descriptor, std::string *error) {
  int flags = fcntl(descriptor, F_GETFL);
  if (flags < 0 || fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) != 0) {
    if (error) *error = std::strerror(errno);
    return false;
  }
  int enabled = 1;
  if (setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &enabled, sizeof(enabled)) != 0) {
    if (error) *error = std::strerror(errno);
    return false;
  }
  return true;
}

bool RelocateDescriptorAtLeast(int *descriptor, int minimum, std::string *error) {
  int relocated = fcntl(*descriptor, F_DUPFD_CLOEXEC, minimum);
  if (relocated < 0) {
    if (error) *error = std::strerror(errno);
    return false;
  }
  close(*descriptor);
  *descriptor = relocated;
  return true;
}

}  // namespace yore::native::phase1
