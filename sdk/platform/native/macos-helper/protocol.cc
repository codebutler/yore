#include "protocol.h"

#include <limits>

namespace yore::native::phase1 {

namespace core = yore::native::transport;

namespace {

ProtocolError FromCore(core::Error error) {
  switch (error) {
  case core::Error::None:
    return ProtocolError::None;
  case core::Error::NeedMoreData:
    return ProtocolError::NeedMoreData;
  case core::Error::BadMagic:
    return ProtocolError::BadMagic;
  case core::Error::BadVersion:
    return ProtocolError::BadVersion;
  case core::Error::BadHeaderSize:
    return ProtocolError::BadHeaderSize;
  case core::Error::BadFlags:
    return ProtocolError::BadFlags;
  case core::Error::UnknownKind:
    return ProtocolError::UnknownKind;
  case core::Error::PayloadTooLarge:
    return ProtocolError::PayloadTooLarge;
  case core::Error::WrongPayloadSize:
    return ProtocolError::WrongPayloadSize;
  case core::Error::ZeroCorrelation:
    return ProtocolError::ZeroCorrelation;
  case core::Error::BufferLimit:
    return ProtocolError::BufferLimit;
  case core::Error::QueueLimit:
    return ProtocolError::QueueLimit;
  case core::Error::StaleSession:
    return ProtocolError::StaleSession;
  case core::Error::StaleGeneration:
    return ProtocolError::StaleGeneration;
  case core::Error::StaleSequence:
    return ProtocolError::StaleSequence;
  case core::Error::IoError:
  case core::Error::WouldBlock:
  case core::Error::PeerClosed:
  case core::Error::UnexpectedDescriptors:
  case core::Error::MissingDescriptors:
  case core::Error::MalformedAncillary:
  case core::Error::DescriptorFlags:
  case core::Error::TruncatedFrame:
    return ProtocolError::IoError;
  }
  return ProtocolError::IoError;
}

core::Header ToCore(const Header &header) {
  return {header.version, static_cast<uint16_t>(header.kind),
          header.flags,   header.payloadBytes,
          header.session, header.generation,
          header.sequence};
}

Header FromCore(const core::Header &header) {
  return {header.version, static_cast<MessageKind>(header.kind),
          header.flags,   header.payloadBytes,
          header.session, header.generation,
          header.sequence};
}

} // namespace

static_assert(kMagic == core::kMagic);
static_assert(kHeaderBytes == core::kHeaderBytes);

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
  const core::MessageRule *rule =
      core::Phase1Policy().FindRule(static_cast<uint16_t>(kind));
  return rule ? rule->payloadBytes : std::numeric_limits<size_t>::max();
}

void StoreU16(std::span<uint8_t> output, size_t offset, uint16_t value) {
  core::StoreU16(output, offset, value);
}

void StoreU32(std::span<uint8_t> output, size_t offset, uint32_t value) {
  core::StoreU32(output, offset, value);
}

void StoreU64(std::span<uint8_t> output, size_t offset, uint64_t value) {
  core::StoreU64(output, offset, value);
}

uint16_t LoadU16(std::span<const uint8_t> input, size_t offset) {
  return core::LoadU16(input, offset);
}

uint32_t LoadU32(std::span<const uint8_t> input, size_t offset) {
  return core::LoadU32(input, offset);
}

uint64_t LoadU64(std::span<const uint8_t> input, size_t offset) {
  return core::LoadU64(input, offset);
}

std::vector<uint8_t> EncodeFrame(const Header &header,
                                 std::span<const uint8_t> payload,
                                 ProtocolError *error) {
  core::Error coreError = core::Error::None;
  std::vector<uint8_t> encoded = core::EncodeEnvelope(
      core::Phase1Policy(), ToCore(header), payload, &coreError);
  if (error)
    *error = FromCore(coreError);
  return encoded;
}

ProtocolError DecodeFramePrefix(std::span<const uint8_t> bytes, Frame *frame,
                                size_t *consumed) {
  core::Envelope envelope;
  core::Error error = core::DecodeEnvelopePrefix(core::Phase1Policy(), bytes,
                                                 &envelope, consumed);
  if (error != core::Error::None)
    return FromCore(error);
  if (!frame)
    return ProtocolError::IoError;
  frame->header = FromCore(envelope.header);
  frame->payload = std::move(envelope.payload);
  return ProtocolError::None;
}

StreamDecoder::StreamDecoder() : decoder_(core::Phase1Policy()) {}

ProtocolError StreamDecoder::Append(std::span<const uint8_t> bytes) {
  return FromCore(decoder_.Append(bytes));
}

ProtocolError StreamDecoder::Next(Frame *frame, bool *available) {
  if (!frame || !available)
    return ProtocolError::IoError;
  core::Envelope envelope;
  core::Error error = decoder_.Next(&envelope, available);
  if (error != core::Error::None)
    return FromCore(error);
  if (*available) {
    frame->header = FromCore(envelope.header);
    frame->payload = std::move(envelope.payload);
  }
  return ProtocolError::None;
}

BoundedWriteQueue::BoundedWriteQueue() : queue_(core::Phase1Policy()) {}

ProtocolError BoundedWriteQueue::Enqueue(std::vector<uint8_t> frame) {
  core::OutboundEnvelope envelope;
  envelope.bytes = std::move(frame);
  return FromCore(queue_.TryEnqueue(&envelope));
}

FlushResult BoundedWriteQueue::Flush(int descriptor) {
  switch (queue_.Flush(descriptor)) {
  case core::FlushResult::Drained:
    return FlushResult::Drained;
  case core::FlushResult::WouldBlock:
    return FlushResult::WouldBlock;
  case core::FlushResult::PeerClosed:
    return FlushResult::PeerClosed;
  case core::FlushResult::Error:
    return FlushResult::Error;
  }
  return FlushResult::Error;
}

ProtocolError PeerValidator::Accept(const Header &header) {
  if (header.session != session_)
    return ProtocolError::StaleSession;
  if (header.generation != generation_)
    return ProtocolError::StaleGeneration;
  if (header.sequence <= lastSequence_)
    return ProtocolError::StaleSequence;
  lastSequence_ = header.sequence;
  return ProtocolError::None;
}

bool SetNonBlockingSocket(int descriptor, std::string *error) {
  return core::SetNonBlockingSocket(descriptor, error);
}

bool RelocateDescriptorAtLeast(int *descriptor, int minimum,
                               std::string *error) {
  return core::RelocateDescriptorAtLeast(descriptor, minimum, error);
}

} // namespace yore::native::phase1
