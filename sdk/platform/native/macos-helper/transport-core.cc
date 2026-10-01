#include "transport-core.h"

#include "desktop-catalog-checkpoint.h"
#include "native-input-integration.h"

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <new>
#include <type_traits>
#include <unistd.h>

namespace yore::native::transport {

namespace {

constexpr size_t kMaximumSyscallsPerOperation = 128;
constexpr size_t kMaximumBytesPerOperation = 64 * 1024;
// Darwin accepts at most 254 descriptors in one SCM_RIGHTS message. The
// receiver reserves fixed storage for that whole accepted boundary so an
// oversized-but-deliverable message can always be adopted and closed.
constexpr size_t kMaximumReceivedDescriptors = 254;

constexpr std::array<MessageRule, 6> kPhase1Rules{{
    {1, 24, 0, 0},
    {2, 16, 0, 0},
    {3, 16, 0, 0},
    {4, 4, 0, 0},
    {5, 8, 0, 0},
    {6, 4, 0, 0},
}};

// Only payloads already defined and tested by the accepted slice-1 codecs are
// admitted here. Later transport slices extend this private table together
// with their codecs; there is no runtime registration path.
constexpr std::array<MessageRule, 5> kPhase2Slice1Rules{{
    {0x100, 80, 3, 0xf2}, // SurfaceOffer
    {0x103, 24, 0, 0},    // FrameCommit
    {0x104, 24, 0, 0},    // FrameRelease
    {0x106, 24, 0, 0},    // RetireReady
    {0x107, 24, 0, 0},    // SurfaceRetire
}};

// The pattern integration adds only the lifecycle values it exercises. The
// low message kinds preserve the reviewed launch/heartbeat/shutdown contract
// under protocol version 2; the high kinds are the complete two-generation
// pattern-pool exchange. There is no runtime registration path.
constexpr std::array<MessageRule, 19> kPhase2CatalogFixtureRules{{
    {1, 24, 0, 0},        // Hello
    {2, 16, 0, 0},        // HelloAck
    {3, 16, 0, 0},        // Heartbeat
    {4, 4, 0, 0},         // ShutdownRequest
    {5, 8, 0, 0},         // ShutdownAck
    {6, 4, 0, 0},         // ProtocolError
    {0x100, 88, 3, 0xf2}, // SurfaceOffer with geometry revision
    {0x101, 8, 0, 0},     // SurfaceAccept
    {0x102, 16, 0, 0},    // SurfaceReject
    {0x103, 24, 0, 0},    // FrameCommit
    {0x104, 24, 0, 0},    // FrameRelease
    {0x105, 16, 0, 0},    // RetireRequest
    {0x106, 24, 0, 0},    // RetireReady
    {0x107, 24, 0, 0},    // SurfaceRetire
    {0x108, 8, 0, 0},     // SurfaceReleased
    {0x109, 16, 0, 0},    // FixtureControl
    {input::integration::kInputBatchMessageKind,
     static_cast<uint32_t>(input::integration::kTransportBatchPayloadBytes), 0,
     0},
    {input::integration::kInputCommandMessageKind,
     input::kCoordinatorCommandBytes, 0, 0},
    {yore::native::phase2::helper::acceptance::
         kCatalogFixtureCheckpointMessageKind,
     yore::native::phase2::helper::acceptance::kCatalogFixtureCheckpointBytes,
     yore::native::phase2::helper::acceptance::
         kCatalogFixtureCheckpointDescriptorCount,
     0},
}};

ssize_t DefaultSendBytes(int descriptor, const void *bytes, size_t byteCount,
                         int flags, void *) {
  return send(descriptor, bytes, byteCount, flags);
}

ssize_t DefaultSendMessage(int descriptor, const msghdr *message, int flags,
                           void *) {
  return sendmsg(descriptor, message, flags);
}

ssize_t DefaultReceiveMessage(int descriptor, msghdr *message, int flags,
                              void *) {
  return recvmsg(descriptor, message, flags);
}

Error DecodeHeader(const Policy &policy, std::span<const uint8_t> bytes,
                   Header *header, const MessageRule **rule) {
  if (!header || !rule)
    return Error::IoError;
  if (bytes.size() < kHeaderBytes)
    return Error::NeedMoreData;
  if (LoadU32(bytes, 0) != kMagic)
    return Error::BadMagic;
  if (LoadU16(bytes, 4) != policy.version())
    return Error::BadVersion;
  uint16_t kind = LoadU16(bytes, 6);
  const MessageRule *found = policy.FindRule(kind);
  if (!found)
    return Error::UnknownKind;
  if (LoadU16(bytes, 8) != kHeaderBytes)
    return Error::BadHeaderSize;
  if (LoadU16(bytes, 10) != 0)
    return Error::BadFlags;
  uint32_t payloadBytes = LoadU32(bytes, 12);
  if (payloadBytes > policy.maximumPayloadBytes())
    return Error::PayloadTooLarge;
  if (payloadBytes != found->payloadBytes)
    return Error::WrongPayloadSize;
  Header decoded;
  decoded.version = policy.version();
  decoded.kind = kind;
  decoded.payloadBytes = payloadBytes;
  decoded.session = LoadU64(bytes, 16);
  decoded.generation = LoadU64(bytes, 24);
  decoded.sequence = LoadU64(bytes, 32);
  if (decoded.session == 0 || decoded.generation == 0 || decoded.sequence == 0)
    return Error::ZeroCorrelation;
  *header = decoded;
  *rule = found;
  return Error::None;
}

} // namespace

const char *ErrorName(Error error) {
  switch (error) {
  case Error::None:
    return "none";
  case Error::NeedMoreData:
    return "need-more-data";
  case Error::BadMagic:
    return "bad-magic";
  case Error::BadVersion:
    return "bad-version";
  case Error::BadHeaderSize:
    return "bad-header-size";
  case Error::BadFlags:
    return "bad-flags";
  case Error::UnknownKind:
    return "unknown-kind";
  case Error::PayloadTooLarge:
    return "payload-too-large";
  case Error::WrongPayloadSize:
    return "wrong-payload-size";
  case Error::ZeroCorrelation:
    return "zero-correlation";
  case Error::BufferLimit:
    return "buffer-limit";
  case Error::QueueLimit:
    return "queue-limit";
  case Error::StaleSession:
    return "stale-session";
  case Error::StaleGeneration:
    return "stale-generation";
  case Error::StaleSequence:
    return "stale-sequence";
  case Error::IoError:
    return "io-error";
  case Error::WouldBlock:
    return "would-block";
  case Error::PeerClosed:
    return "peer-closed";
  case Error::UnexpectedDescriptors:
    return "unexpected-descriptors";
  case Error::MissingDescriptors:
    return "missing-descriptors";
  case Error::MalformedAncillary:
    return "malformed-ancillary";
  case Error::DescriptorFlags:
    return "descriptor-flags";
  case Error::TruncatedFrame:
    return "truncated-frame";
  }
  return "unknown-error";
}

const MessageRule *Policy::FindRule(uint16_t kind) const {
  auto found = std::find_if(
      rules_.begin(), rules_.end(),
      [kind](const MessageRule &rule) { return rule.kind == kind; });
  return found == rules_.end() ? nullptr : &*found;
}

const Policy &Phase1Policy() {
  static const Policy policy(1, 256, 16 * 1024, 64, 16 * 1024, 0, kPhase1Rules);
  return policy;
}

const Policy &Phase2Slice1Policy() {
  static const Policy policy(2, 256, 16 * 1024, 64, 64 * 1024, 6,
                             kPhase2Slice1Rules);
  return policy;
}

const Policy &Phase2PatternPolicy() {
  static const Policy policy(
      2, static_cast<uint32_t>(input::integration::kTransportBatchPayloadBytes),
      16 * 1024, 64, 64 * 1024, 6,
      std::span<const MessageRule>(kPhase2CatalogFixtureRules).first(18));
  return policy;
}

const Policy &Phase2CatalogFixturePolicy() {
  static const Policy policy(
      2, static_cast<uint32_t>(input::integration::kTransportBatchPayloadBytes),
      16 * 1024, 64, 64 * 1024, 6, kPhase2CatalogFixtureRules);
  return policy;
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

std::vector<uint8_t> EncodeEnvelope(const Policy &policy, const Header &header,
                                    std::span<const uint8_t> payload,
                                    Error *error) {
  auto fail = [&](Error value) {
    if (error)
      *error = value;
    return std::vector<uint8_t>();
  };
  const MessageRule *rule = policy.FindRule(header.kind);
  if (!rule)
    return fail(Error::UnknownKind);
  if (header.version != policy.version())
    return fail(Error::BadVersion);
  if (header.flags != 0)
    return fail(Error::BadFlags);
  if (header.session == 0 || header.generation == 0 || header.sequence == 0)
    return fail(Error::ZeroCorrelation);
  if (payload.size() > policy.maximumPayloadBytes())
    return fail(Error::PayloadTooLarge);
  if (payload.size() != rule->payloadBytes)
    return fail(Error::WrongPayloadSize);
  try {
    std::vector<uint8_t> output(kHeaderBytes + payload.size());
    StoreU32(output, 0, kMagic);
    StoreU16(output, 4, header.version);
    StoreU16(output, 6, header.kind);
    StoreU16(output, 8, kHeaderBytes);
    StoreU16(output, 10, header.flags);
    StoreU32(output, 12, static_cast<uint32_t>(payload.size()));
    StoreU64(output, 16, header.session);
    StoreU64(output, 24, header.generation);
    StoreU64(output, 32, header.sequence);
    std::copy(payload.begin(), payload.end(), output.begin() + kHeaderBytes);
    if (error)
      *error = Error::None;
    return output;
  } catch (const std::bad_alloc &) {
    return fail(Error::BufferLimit);
  }
}

Error DecodeEnvelopePrefix(const Policy &policy, std::span<const uint8_t> bytes,
                           Envelope *envelope, size_t *consumed) {
  if (consumed)
    *consumed = 0;
  Header header;
  const MessageRule *rule = nullptr;
  Error error = DecodeHeader(policy, bytes, &header, &rule);
  if (error != Error::None)
    return error;
  if (bytes.size() < kHeaderBytes + header.payloadBytes)
    return Error::NeedMoreData;
  if (!envelope)
    return Error::IoError;
  try {
    Envelope decoded;
    decoded.header = header;
    decoded.payload.assign(bytes.begin() + kHeaderBytes,
                           bytes.begin() + kHeaderBytes + header.payloadBytes);
    *envelope = std::move(decoded);
  } catch (const std::bad_alloc &) {
    return Error::BufferLimit;
  }
  if (consumed)
    *consumed = kHeaderBytes + rule->payloadBytes;
  return Error::None;
}

Error StreamDecoder::Append(std::span<const uint8_t> bytes) {
  if (bytes.size() > policy_->maximumBufferedBytes() - buffer_.size())
    return Error::BufferLimit;
  try {
    buffer_.insert(buffer_.end(), bytes.begin(), bytes.end());
  } catch (const std::bad_alloc &) {
    return Error::BufferLimit;
  }
  return Error::None;
}

Error StreamDecoder::Next(Envelope *envelope, bool *available) {
  if (!envelope || !available)
    return Error::IoError;
  *available = false;
  size_t consumed = 0;
  Error error = DecodeEnvelopePrefix(*policy_, buffer_, envelope, &consumed);
  if (error == Error::NeedMoreData)
    return Error::None;
  if (error != Error::None)
    return error;
  buffer_.erase(buffer_.begin(), buffer_.begin() + consumed);
  *available = true;
  return Error::None;
}

OwnedDescriptor::~OwnedDescriptor() {
  if (value_ >= 0)
    close(value_);
}

OwnedDescriptor::OwnedDescriptor(OwnedDescriptor &&other) noexcept
    : value_(other.release()) {}

OwnedDescriptor &OwnedDescriptor::operator=(OwnedDescriptor &&other) noexcept {
  if (this == &other)
    return *this;
  if (value_ >= 0)
    close(value_);
  value_ = other.release();
  return *this;
}

int OwnedDescriptor::release() {
  int result = value_;
  value_ = -1;
  return result;
}

BoundedWriteQueue::BoundedWriteQueue(const Policy &policy,
                                     const SendOperations *operations)
    : policy_(&policy) {
  operations_.sendBytes = DefaultSendBytes;
  operations_.sendMessage = DefaultSendMessage;
  if (operations) {
    if (operations->sendBytes)
      operations_.sendBytes = operations->sendBytes;
    if (operations->sendMessage)
      operations_.sendMessage = operations->sendMessage;
    operations_.context = operations->context;
  }
}

Error BoundedWriteQueue::TryEnqueue(OutboundEnvelope *value) {
  if (poisoned_)
    return terminalAdmissionError_;
  if (!value)
    return Error::IoError;
  Header decodedHeader;
  const MessageRule *rule = nullptr;
  Error error = DecodeHeader(*policy_, value->bytes, &decodedHeader, &rule);
  if (error != Error::None)
    return error;
  size_t encodedBytes = kHeaderBytes + decodedHeader.payloadBytes;
  if (value->bytes.size() < encodedBytes)
    return Error::NeedMoreData;
  if (value->bytes.size() != encodedBytes)
    return Error::WrongPayloadSize;
  if (value->descriptors.size() != rule->descriptorCount)
    return rule->descriptorCount == 0 ? Error::UnexpectedDescriptors
                                      : Error::MissingDescriptors;
  if ((rule->descriptorCount == 0 && rule->descriptorMarker != 0) ||
      (rule->descriptorCount != 0 && rule->descriptorMarker == 0) ||
      rule->descriptorCount > kMaximumDescriptorsPerEnvelope)
    return Error::MalformedAncillary;
  for (const OwnedDescriptor &descriptor : value->descriptors)
    if (descriptor.get() < 0)
      return Error::MalformedAncillary;
  size_t trailerBytes = rule->descriptorCount == 0 ? 0 : 1;
  if (value->bytes.size() > std::numeric_limits<size_t>::max() - trailerBytes)
    return Error::QueueLimit;
  size_t wireBytes = value->bytes.size() + trailerBytes;
  if (frames_.size() >= policy_->maximumQueuedFrames() ||
      wireBytes > policy_->maximumQueuedBytes() - queuedBytes_ ||
      value->descriptors.size() >
          policy_->maximumQueuedDescriptors() - queuedDescriptors_)
    return Error::QueueLimit;

  std::vector<uint8_t> stagedBytes;
  try {
    stagedBytes = value->bytes;
    if (trailerBytes)
      stagedBytes.push_back(rule->descriptorMarker);
    frames_.emplace_back();
  } catch (const std::bad_alloc &) {
    return Error::QueueLimit;
  }
  static_assert(
      std::is_nothrow_move_assignable_v<std::vector<OwnedDescriptor>>);
  static_assert(std::is_nothrow_move_assignable_v<std::vector<uint8_t>>);
  PendingEnvelope &pending = frames_.back();
  pending.ancillaryOffset = value->bytes.size();
  pending.hasAncillary = trailerBytes != 0;
  pending.bytes = std::move(stagedBytes);
  pending.descriptors = std::move(value->descriptors);
  value->bytes.clear();
  queuedBytes_ += wireBytes;
  queuedDescriptors_ += pending.descriptors.size();
  return Error::None;
}

FlushResult BoundedWriteQueue::Flush(int descriptor) {
  if (poisoned_)
    return terminalResult_;
  size_t transferredBytes = 0;
  for (size_t attempt = 0;
       attempt < kMaximumSyscallsPerOperation && !frames_.empty() &&
       transferredBytes < kMaximumBytesPerOperation;
       attempt++) {
    PendingEnvelope &pending = frames_.front();
    ssize_t sent = -1;
    size_t requested = 0;
    bool sendingAncillary = pending.hasAncillary && !pending.ancillarySent &&
                            pending.offset == pending.ancillaryOffset;
    if (sendingAncillary) {
      if (pending.descriptors.empty() ||
          pending.descriptors.size() > kMaximumDescriptorsPerEnvelope) {
        poisoned_ = true;
        terminalResult_ = FlushResult::Error;
        terminalAdmissionError_ = Error::IoError;
        return terminalResult_;
      }
      uint8_t marker = pending.bytes[pending.offset];
      iovec vector{&marker, 1};
      alignas(cmsghdr)
          std::array<uint8_t,
                     CMSG_SPACE(sizeof(int) * kMaximumDescriptorsPerEnvelope)>
              control{};
      std::array<int, kMaximumDescriptorsPerEnvelope> descriptors{};
      for (size_t index = 0; index < pending.descriptors.size(); index++)
        descriptors[index] = pending.descriptors[index].get();
      msghdr message{};
      message.msg_iov = &vector;
      message.msg_iovlen = 1;
      message.msg_control = control.data();
      message.msg_controllen =
          CMSG_SPACE(sizeof(int) * pending.descriptors.size());
      cmsghdr *header = CMSG_FIRSTHDR(&message);
      header->cmsg_level = SOL_SOCKET;
      header->cmsg_type = SCM_RIGHTS;
      header->cmsg_len = CMSG_LEN(sizeof(int) * pending.descriptors.size());
      std::memcpy(CMSG_DATA(header), descriptors.data(),
                  sizeof(int) * pending.descriptors.size());
      requested = 1;
      sent =
          operations_.sendMessage(descriptor, &message, 0, operations_.context);
    } else {
      size_t boundary = pending.hasAncillary && !pending.ancillarySent
                            ? pending.ancillaryOffset
                            : pending.bytes.size();
      if (pending.offset >= boundary) {
        poisoned_ = true;
        terminalResult_ = FlushResult::Error;
        terminalAdmissionError_ = Error::IoError;
        return terminalResult_;
      }
      requested = std::min(boundary - pending.offset,
                           kMaximumBytesPerOperation - transferredBytes);
      sent = operations_.sendBytes(descriptor,
                                   pending.bytes.data() + pending.offset,
                                   requested, 0, operations_.context);
    }

    if (sent > 0) {
      if (static_cast<size_t>(sent) > requested) {
        poisoned_ = true;
        terminalResult_ = FlushResult::Error;
        terminalAdmissionError_ = Error::IoError;
        return terminalResult_;
      }
      pending.offset += static_cast<size_t>(sent);
      queuedBytes_ -= static_cast<size_t>(sent);
      transferredBytes += static_cast<size_t>(sent);
      if (sendingAncillary) {
        if (sent != 1) {
          poisoned_ = true;
          terminalResult_ = FlushResult::Error;
          terminalAdmissionError_ = Error::IoError;
          return terminalResult_;
        }
        pending.ancillarySent = true;
        queuedDescriptors_ -= pending.descriptors.size();
        pending.descriptors.clear();
      }
      if (pending.offset == pending.bytes.size())
        frames_.pop_front();
      continue;
    }
    if (sent == 0) {
      poisoned_ = true;
      terminalResult_ = FlushResult::PeerClosed;
      terminalAdmissionError_ = Error::PeerClosed;
      return terminalResult_;
    }
    if (errno == EINTR)
      continue;
    if (errno == EAGAIN || errno == EWOULDBLOCK)
      return FlushResult::WouldBlock;
    poisoned_ = true;
    terminalResult_ = errno == EPIPE || errno == ECONNRESET
                          ? FlushResult::PeerClosed
                          : FlushResult::Error;
    terminalAdmissionError_ = terminalResult_ == FlushResult::PeerClosed
                                  ? Error::PeerClosed
                                  : Error::IoError;
    return terminalResult_;
  }
  return frames_.empty() ? FlushResult::Drained : FlushResult::WouldBlock;
}

ExactSocketReader::ExactSocketReader(const Policy &policy,
                                     const ReceiveOperations *operations)
    : policy_(&policy) {
  operations_.receiveMessage = DefaultReceiveMessage;
  if (operations) {
    if (operations->receiveMessage)
      operations_.receiveMessage = operations->receiveMessage;
    operations_.context = operations->context;
  }
}

Error ExactSocketReader::Poison(Error error) {
  for (size_t index = 0; index < receivedDescriptorCount_; index++)
    receivedDescriptors_[index] = OwnedDescriptor();
  receivedDescriptorCount_ = 0;
  payload_.clear();
  stage_ = Stage::Poisoned;
  terminalError_ = error;
  return error;
}

Error ExactSocketReader::FinishHeader() {
  const MessageRule *rule = nullptr;
  Error error = DecodeHeader(*policy_, headerBytes_, &header_, &rule);
  if (error != Error::None)
    return Poison(error);
  rule_ = rule;
  try {
    payload_.assign(header_.payloadBytes, 0);
  } catch (const std::bad_alloc &) {
    return Poison(Error::BufferLimit);
  }
  payloadReceived_ = 0;
  stage_ = Stage::Payload;
  if (payload_.empty())
    return FinishPayload();
  return Error::None;
}

Error ExactSocketReader::FinishPayload() {
  if (!rule_)
    return Poison(Error::IoError);
  stage_ = rule_->descriptorCount == 0 ? Stage::Ready : Stage::Trailer;
  return Error::None;
}

Error ExactSocketReader::AdoptAncillary(const msghdr &message,
                                        bool allowDescriptors,
                                        size_t expectedDescriptors) {
  std::array<OwnedDescriptor, kMaximumReceivedDescriptors> received;
  size_t receivedCount = 0;
  Error result = Error::None;
  for (cmsghdr *header = CMSG_FIRSTHDR(const_cast<msghdr *>(&message)); header;
       header = CMSG_NXTHDR(const_cast<msghdr *>(&message), header)) {
    const auto *controlBegin =
        static_cast<const uint8_t *>(message.msg_control);
    const auto *controlEnd = controlBegin + message.msg_controllen;
    const auto *headerBytes = reinterpret_cast<const uint8_t *>(header);
    if (headerBytes < controlBegin || headerBytes > controlEnd ||
        static_cast<size_t>(controlEnd - headerBytes) < sizeof(cmsghdr) ||
        header->cmsg_len > static_cast<size_t>(controlEnd - headerBytes)) {
      result = Error::MalformedAncillary;
      break;
    }
    if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
        header->cmsg_len < CMSG_LEN(0)) {
      result = Error::MalformedAncillary;
      continue;
    }
    size_t bytes = header->cmsg_len - CMSG_LEN(0);
    if (bytes % sizeof(int) != 0)
      result = Error::MalformedAncillary;
    size_t count = bytes / sizeof(int);
    const int *values = reinterpret_cast<const int *>(CMSG_DATA(header));
    for (size_t index = 0; index < count; index++) {
      OwnedDescriptor descriptor(values[index]);
      int flags = fcntl(descriptor.get(), F_GETFD);
      if (flags < 0 ||
          fcntl(descriptor.get(), F_SETFD, flags | FD_CLOEXEC) != 0)
        result = Error::DescriptorFlags;
      if (receivedCount >= received.size()) {
        result = Error::MalformedAncillary;
        continue;
      }
      received[receivedCount++] = std::move(descriptor);
    }
  }
  if ((message.msg_flags & MSG_CTRUNC) != 0)
    result = Error::MalformedAncillary;
  if (result != Error::None)
    return result;
  if (!allowDescriptors && receivedCount != 0)
    return Error::UnexpectedDescriptors;
  if (allowDescriptors && receivedCount != expectedDescriptors)
    return receivedCount == 0 ? Error::MissingDescriptors
                              : Error::UnexpectedDescriptors;
  if (!allowDescriptors)
    return Error::None;
  for (size_t index = 0; index < receivedCount; index++)
    receivedDescriptors_[index] = std::move(received[index]);
  receivedDescriptorCount_ = receivedCount;
  return Error::None;
}

ReceiveResult ExactSocketReader::Receive(int descriptor) {
  if (stage_ == Stage::Poisoned)
    return ReceiveResult::Error;
  if (stage_ == Stage::CleanEof)
    return ReceiveResult::CleanEof;
  if (stage_ == Stage::Ready)
    return ReceiveResult::Progress;

  size_t transferredBytes = 0;
  for (size_t attempt = 0; attempt < kMaximumSyscallsPerOperation &&
                           transferredBytes < kMaximumBytesPerOperation;
       attempt++) {
    uint8_t trailer = 0;
    void *target = nullptr;
    size_t requested = 0;
    Stage receivingStage = stage_;
    if (stage_ == Stage::Header) {
      target = headerBytes_.data() + headerReceived_;
      requested = headerBytes_.size() - headerReceived_;
    } else if (stage_ == Stage::Payload) {
      target = payload_.data() + payloadReceived_;
      requested = payload_.size() - payloadReceived_;
    } else if (stage_ == Stage::Trailer) {
      target = &trailer;
      requested = 1;
    } else {
      return ReceiveResult::Error;
    }
    requested =
        std::min(requested, kMaximumBytesPerOperation - transferredBytes);
    iovec vector{target, requested};
    alignas(cmsghdr)
        std::array<uint8_t,
                   CMSG_SPACE(sizeof(int) * kMaximumReceivedDescriptors)>
            control{};
    msghdr message{};
    message.msg_iov = &vector;
    message.msg_iovlen = 1;
    message.msg_control = control.data();
    message.msg_controllen = control.size();
    ssize_t received = operations_.receiveMessage(descriptor, &message, 0,
                                                  operations_.context);
    if (received < 0) {
      if (errno == EINTR)
        continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK)
        return transferredBytes == 0 ? ReceiveResult::WouldBlock
                                     : ReceiveResult::Progress;
      Poison(Error::IoError);
      return ReceiveResult::Error;
    }
    if (received == 0) {
      if (stage_ == Stage::Header && headerReceived_ == 0) {
        stage_ = Stage::CleanEof;
        return ReceiveResult::CleanEof;
      }
      Poison(stage_ == Stage::Trailer ? Error::MissingDescriptors
                                      : Error::TruncatedFrame);
      return ReceiveResult::Error;
    }
    if (static_cast<size_t>(received) > requested) {
      Poison(Error::IoError);
      return ReceiveResult::Error;
    }
    bool trailerStage = receivingStage == Stage::Trailer;
    Error ancillary =
        AdoptAncillary(message, trailerStage,
                       trailerStage && rule_ ? rule_->descriptorCount : 0);
    if (ancillary != Error::None) {
      Poison(ancillary);
      return ReceiveResult::Error;
    }
    transferredBytes += static_cast<size_t>(received);
    if (receivingStage == Stage::Header) {
      headerReceived_ += static_cast<size_t>(received);
      if (headerReceived_ == headerBytes_.size() &&
          FinishHeader() != Error::None)
        return ReceiveResult::Error;
    } else if (receivingStage == Stage::Payload) {
      payloadReceived_ += static_cast<size_t>(received);
      if (payloadReceived_ == payload_.size() && FinishPayload() != Error::None)
        return ReceiveResult::Error;
    } else {
      if (!rule_ || trailer != rule_->descriptorMarker) {
        Poison(Error::MalformedAncillary);
        return ReceiveResult::Error;
      }
      stage_ = Stage::Ready;
    }
    if (stage_ == Stage::Ready)
      return ReceiveResult::Progress;
  }
  return transferredBytes == 0 ? ReceiveResult::WouldBlock
                               : ReceiveResult::Progress;
}

Error ExactSocketReader::Next(InboundEnvelope *value, bool *available) {
  if (!value || !available)
    return Error::IoError;
  *available = false;
  if (stage_ == Stage::Poisoned)
    return terminalError_;
  if (stage_ != Stage::Ready)
    return Error::None;
  InboundEnvelope result;
  result.envelope.header = header_;
  result.envelope.payload = std::move(payload_);
  try {
    result.descriptors.reserve(receivedDescriptorCount_);
  } catch (const std::bad_alloc &) {
    return Poison(Error::BufferLimit);
  }
  for (size_t index = 0; index < receivedDescriptorCount_; index++)
    result.descriptors.push_back(std::move(receivedDescriptors_[index]));
  *value = std::move(result);
  *available = true;
  ResetFrame();
  return Error::None;
}

void ExactSocketReader::ResetFrame() {
  stage_ = Stage::Header;
  headerBytes_.fill(0);
  headerReceived_ = 0;
  header_ = {};
  rule_ = nullptr;
  payload_.clear();
  payloadReceived_ = 0;
  receivedDescriptorCount_ = 0;
}

bool SetNonBlockingSocket(int descriptor, std::string *error) {
  int flags = fcntl(descriptor, F_GETFL);
  if (flags < 0 || fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) != 0) {
    if (error)
      *error = std::strerror(errno);
    return false;
  }
  int enabled = 1;
  if (setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &enabled,
                 sizeof(enabled)) != 0) {
    if (error)
      *error = std::strerror(errno);
    return false;
  }
  return true;
}

bool RelocateDescriptorAtLeast(int *descriptor, int minimum,
                               std::string *error) {
  if (!descriptor || *descriptor < 0) {
    if (error)
      *error = "invalid descriptor";
    return false;
  }
  int relocated = fcntl(*descriptor, F_DUPFD_CLOEXEC, minimum);
  if (relocated < 0) {
    if (error)
      *error = std::strerror(errno);
    return false;
  }
  close(*descriptor);
  *descriptor = relocated;
  return true;
}

} // namespace yore::native::transport
