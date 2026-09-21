#pragma once

#include "protocol.h"

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <vector>

namespace yore::native::phase2 {

/** Slice 1 owns phase-2 payload and shared-slot codecs only. It reuses the
 * reviewed phase-1 endian primitives and deliberately does not clone the
 * stream header/decoder/supervisor. Integrating these payloads requires a
 * separately reviewed tiny generic-envelope extraction with unchanged v1
 * golden fixtures. */

constexpr uint16_t kProtocolVersion = 2;
constexpr size_t kSlotCount = 3;
constexpr uint32_t kSlotHeaderBytes = 64;
constexpr uint32_t kMaximumPixelDimension = 2048;
constexpr uint64_t kMaximumSlotMappingBytes = 16ull * 1024 * 1024;
constexpr uint64_t kMaximumMappedGenerationBytes =
    kSlotCount * kMaximumSlotMappingBytes;
constexpr uint64_t kMaximumMappedBytes = 2 * kMaximumMappedGenerationBytes;
constexpr uint8_t kDescriptorMarker = 0xf2;
constexpr size_t kPublicationOffset = 48;

enum class CodecError {
  None,
  WrongSize,
  InvalidValue,
  ArithmeticOverflow,
  CapacityExceeded,
  WouldBlock,
  EndOfFile,
  IoError,
  MalformedAncillary,
  WrongDescriptorCount,
  DescriptorFlags,
  DescriptorType,
  DescriptorSize,
  AtomicUnsupported,
};

const char *CodecErrorName(CodecError error);

enum class MessageKind : uint16_t {
  SurfaceOffer = 0x100,
  SurfaceAccept = 0x101,
  SurfaceReject = 0x102,
  FrameCommit = 0x103,
  FrameRelease = 0x104,
  RetireRequest = 0x105,
  RetireReady = 0x106,
  SurfaceRetire = 0x107,
  SurfaceReleased = 0x108,
};

enum class RetireReason : uint16_t {
  Replaced = 1,
  PendingCancelled = 2,
  Shutdown = 3
};
enum class ReleaseDisposition : uint16_t {
  Displayed = 1,
  Superseded = 2,
  Stale = 3
};

struct SlotLayout {
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t rowBytes = 0;
  uint32_t pageBytes = 0;
  uint64_t pixelOffset = 0;
  uint64_t pixelBytes = 0;
  uint64_t mappingBytes = 0;
};

CodecError ComputeSlotLayout(uint32_t width, uint32_t height,
                             uint32_t pageBytes, SlotLayout *layout);

struct SurfaceOffer {
  uint64_t surfaceGeneration = 0;
  uint64_t logicalWidthBits = 0;
  uint64_t logicalHeightBits = 0;
  uint64_t scaleBits = 0;
  SlotLayout layout;
  uint16_t descriptorCount = kSlotCount;
};

struct FrameCommit {
  uint64_t surfaceGeneration = 0;
  uint64_t frameSequence = 0;
  uint16_t slot = 0;
};

struct FrameRelease {
  uint64_t surfaceGeneration = 0;
  uint64_t frameSequence = 0;
  uint16_t slot = 0;
  ReleaseDisposition disposition = ReleaseDisposition::Stale;
};

struct RetireValue {
  uint64_t surfaceGeneration = 0;
  uint64_t lastAcceptedFrameSequence = 0;
  RetireReason reason = RetireReason::Replaced;
};

std::vector<uint8_t> EncodeSurfaceOffer(const SurfaceOffer &value,
                                        CodecError *error);
CodecError DecodeSurfaceOffer(std::span<const uint8_t> bytes,
                              SurfaceOffer *value);
std::vector<uint8_t> EncodeFrameCommit(const FrameCommit &value,
                                       CodecError *error);
CodecError DecodeFrameCommit(std::span<const uint8_t> bytes,
                             FrameCommit *value);
std::vector<uint8_t> EncodeFrameRelease(const FrameRelease &value,
                                        CodecError *error);
CodecError DecodeFrameRelease(std::span<const uint8_t> bytes,
                              FrameRelease *value);
std::vector<uint8_t> EncodeRetireValue(const RetireValue &value,
                                       CodecError *error);
CodecError DecodeRetireValue(std::span<const uint8_t> bytes,
                             RetireValue *value);

CodecError InitializeSlotHeader(std::span<uint8_t> header,
                                const SlotLayout &layout, uint64_t generation);
CodecError PublishSlot(std::span<uint8_t> header, const SlotLayout &layout,
                       uint64_t generation, uint64_t frameSequence);
CodecError AcquirePublishedSlot(std::span<const uint8_t> header,
                                const SlotLayout &layout, uint64_t generation,
                                uint64_t frameSequence);
CodecError ResetReleasedSlot(std::span<uint8_t> header, uint64_t frameSequence);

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

struct ReceivedSurfaceDescriptors {
  std::array<OwnedDescriptor, kSlotCount> descriptors;
};

/** Receive the one-byte descriptor marker after its SurfaceOffer payload has
 * been decoded exactly. Every received descriptor is CLOEXEC before any offer
 * validation, and RAII closes all descriptors on every failure path. */
CodecError ReceiveSurfaceDescriptors(int socket, const SurfaceOffer &offer,
                                     ReceivedSurfaceDescriptors *result,
                                     std::string *ioError = nullptr);

} // namespace yore::native::phase2
