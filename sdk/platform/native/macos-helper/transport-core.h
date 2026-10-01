#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <span>
#include <string>
#include <vector>

#include <sys/socket.h>

namespace yore::native::transport {

constexpr uint32_t kMagic = 0x45524f59; // "YORE" in little-endian bytes.
constexpr uint16_t kHeaderBytes = 40;
constexpr size_t kMaximumDescriptorsPerEnvelope = 16;

enum class Error {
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
  WouldBlock,
  PeerClosed,
  UnexpectedDescriptors,
  MissingDescriptors,
  MalformedAncillary,
  DescriptorFlags,
  TruncatedFrame,
};

const char *ErrorName(Error error);

struct MessageRule {
  uint16_t kind = 0;
  uint32_t payloadBytes = 0;
  uint16_t descriptorCount = 0;
  uint8_t descriptorMarker = 0;
};

/** Immutable views over private, compile-time rule tables. There is no
 * registration operation and no application-command dispatch through this
 * type. */
class Policy {
public:
  uint16_t version() const { return version_; }
  uint32_t maximumPayloadBytes() const { return maximumPayloadBytes_; }
  size_t maximumBufferedBytes() const { return maximumBufferedBytes_; }
  size_t maximumQueuedFrames() const { return maximumQueuedFrames_; }
  size_t maximumQueuedBytes() const { return maximumQueuedBytes_; }
  size_t maximumQueuedDescriptors() const { return maximumQueuedDescriptors_; }
  const MessageRule *FindRule(uint16_t kind) const;

  Policy(const Policy &) = delete;
  Policy &operator=(const Policy &) = delete;

private:
  constexpr Policy(uint16_t version, uint32_t maximumPayloadBytes,
                   size_t maximumBufferedBytes, size_t maximumQueuedFrames,
                   size_t maximumQueuedBytes, size_t maximumQueuedDescriptors,
                   std::span<const MessageRule> rules)
      : version_(version), maximumPayloadBytes_(maximumPayloadBytes),
        maximumBufferedBytes_(maximumBufferedBytes),
        maximumQueuedFrames_(maximumQueuedFrames),
        maximumQueuedBytes_(maximumQueuedBytes),
        maximumQueuedDescriptors_(maximumQueuedDescriptors), rules_(rules) {}

  friend const Policy &Phase1Policy();
  friend const Policy &Phase2Slice1Policy();
  friend const Policy &Phase2PatternPolicy();
  friend const Policy &Phase2CatalogFixturePolicy();

  uint16_t version_;
  uint32_t maximumPayloadBytes_;
  size_t maximumBufferedBytes_;
  size_t maximumQueuedFrames_;
  size_t maximumQueuedBytes_;
  size_t maximumQueuedDescriptors_;
  std::span<const MessageRule> rules_;
};

const Policy &Phase1Policy();
const Policy &Phase2Slice1Policy();
const Policy &Phase2PatternPolicy();
/** The ordinary phase-2 policy plus the single descriptor-free catalog
 * acceptance checkpoint. Selected only by the explicit catalog fixture
 * launch marker; it is not a runtime registration surface. */
const Policy &Phase2CatalogFixturePolicy();

struct Header {
  uint16_t version = 0;
  uint16_t kind = 0;
  uint16_t flags = 0;
  uint32_t payloadBytes = 0;
  uint64_t session = 0;
  uint64_t generation = 0;
  uint64_t sequence = 0;
};

struct Envelope {
  Header header;
  std::vector<uint8_t> payload;
};

void StoreU16(std::span<uint8_t> output, size_t offset, uint16_t value);
void StoreU32(std::span<uint8_t> output, size_t offset, uint32_t value);
void StoreU64(std::span<uint8_t> output, size_t offset, uint64_t value);
uint16_t LoadU16(std::span<const uint8_t> input, size_t offset);
uint32_t LoadU32(std::span<const uint8_t> input, size_t offset);
uint64_t LoadU64(std::span<const uint8_t> input, size_t offset);

std::vector<uint8_t> EncodeEnvelope(const Policy &policy, const Header &header,
                                    std::span<const uint8_t> payload,
                                    Error *error);
Error DecodeEnvelopePrefix(const Policy &policy, std::span<const uint8_t> bytes,
                           Envelope *envelope, size_t *consumed);

class StreamDecoder {
public:
  explicit StreamDecoder(const Policy &policy) : policy_(&policy) {}
  Error Append(std::span<const uint8_t> bytes);
  Error Next(Envelope *envelope, bool *available);
  size_t bufferedBytes() const { return buffer_.size(); }

private:
  const Policy *policy_;
  std::vector<uint8_t> buffer_;
};

class OwnedDescriptor {
public:
  OwnedDescriptor() = default;
  explicit OwnedDescriptor(int value) : value_(value) {}
  ~OwnedDescriptor();
  OwnedDescriptor(const OwnedDescriptor &) = delete;
  OwnedDescriptor &operator=(const OwnedDescriptor &) = delete;
  OwnedDescriptor(OwnedDescriptor &&other) noexcept;
  OwnedDescriptor &operator=(OwnedDescriptor &&other) noexcept;

  int get() const { return value_; }
  int release();

private:
  int value_ = -1;
};

/** On a terminal transport state, QueueLimit, or validation failure,
 * TryEnqueue leaves both vectors owned by the caller. On success it consumes
 * them together as one bounded wire transaction. Descriptor trailer position
 * and marker are derived solely from the encoded header and immutable message
 * rule. */
struct OutboundEnvelope {
  std::vector<uint8_t> bytes;
  std::vector<OwnedDescriptor> descriptors;
};

enum class FlushResult { Drained, WouldBlock, PeerClosed, Error };

struct SendOperations {
  using SendBytes = ssize_t (*)(int descriptor, const void *bytes,
                                size_t byteCount, int flags, void *context);
  using SendMessage = ssize_t (*)(int descriptor, const msghdr *message,
                                  int flags, void *context);
  SendBytes sendBytes = nullptr;
  SendMessage sendMessage = nullptr;
  void *context = nullptr;
};

class BoundedWriteQueue {
public:
  explicit BoundedWriteQueue(const Policy &policy,
                             const SendOperations *operations = nullptr);
  Error TryEnqueue(OutboundEnvelope *value);
  FlushResult Flush(int descriptor);
  size_t queuedFrames() const { return frames_.size(); }
  size_t queuedBytes() const { return queuedBytes_; }
  size_t queuedDescriptors() const { return queuedDescriptors_; }

private:
  struct PendingEnvelope {
    std::vector<uint8_t> bytes;
    std::vector<OwnedDescriptor> descriptors;
    size_t offset = 0;
    size_t ancillaryOffset = 0;
    bool hasAncillary = false;
    bool ancillarySent = false;
  };

  const Policy *policy_;
  SendOperations operations_;
  std::deque<PendingEnvelope> frames_;
  size_t queuedBytes_ = 0;
  size_t queuedDescriptors_ = 0;
  bool poisoned_ = false;
  FlushResult terminalResult_ = FlushResult::Error;
  Error terminalAdmissionError_ = Error::IoError;
};

struct InboundEnvelope {
  Envelope envelope;
  std::vector<OwnedDescriptor> descriptors;
};

enum class ReceiveResult { Progress, WouldBlock, CleanEof, Error };

struct ReceiveOperations {
  using ReceiveMessage = ssize_t (*)(int descriptor, msghdr *message, int flags,
                                     void *context);
  ReceiveMessage receiveMessage = nullptr;
  void *context = nullptr;
};

/** Reads exactly one envelope boundary at a time using recvmsg for every
 * fragment. This makes the descriptor trailer byte unambiguous on SOCK_STREAM
 * and prevents an ordinary read from silently discarding rights. */
class ExactSocketReader {
public:
  explicit ExactSocketReader(const Policy &policy,
                             const ReceiveOperations *operations = nullptr);
  ReceiveResult Receive(int descriptor);
  Error Next(InboundEnvelope *value, bool *available);
  Error terminalError() const { return terminalError_; }
  bool cleanEof() const { return stage_ == Stage::CleanEof; }

private:
  enum class Stage { Header, Payload, Trailer, Ready, CleanEof, Poisoned };

  Error Poison(Error error);
  Error FinishHeader();
  Error FinishPayload();
  Error AdoptAncillary(const msghdr &message, bool allowDescriptors,
                       size_t expectedDescriptors);
  void ResetFrame();

  const Policy *policy_;
  ReceiveOperations operations_;
  Stage stage_ = Stage::Header;
  Error terminalError_ = Error::None;
  std::array<uint8_t, kHeaderBytes> headerBytes_{};
  size_t headerReceived_ = 0;
  Header header_;
  const MessageRule *rule_ = nullptr;
  std::vector<uint8_t> payload_;
  size_t payloadReceived_ = 0;
  std::array<OwnedDescriptor, kMaximumDescriptorsPerEnvelope>
      receivedDescriptors_;
  size_t receivedDescriptorCount_ = 0;
};

bool SetNonBlockingSocket(int descriptor, std::string *error);
bool RelocateDescriptorAtLeast(int *descriptor, int minimum,
                               std::string *error);

} // namespace yore::native::transport
