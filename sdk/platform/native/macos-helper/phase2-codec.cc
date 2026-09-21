#include "phase2-codec.h"

#include <bit>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>

namespace yore::native::phase2 {

namespace p1 = yore::native::phase1;

namespace {

constexpr uint32_t kSlotMagic = 0x58495059; // "YPIX" in little-endian bytes.
constexpr uint16_t kSlotHeaderVersion = 1;
constexpr size_t kSurfaceOfferBytes = 80;
constexpr size_t kFrameCommitBytes = 24;
constexpr size_t kFrameReleaseBytes = 24;
constexpr size_t kRetireValueBytes = 24;
// Darwin 27 rejects 255 SCM_RIGHTS descriptors in one sendmsg with EINVAL;
// slice 1 exercises the accepted 254-descriptor boundary on a real socket.
constexpr size_t kMaximumReceivedDescriptors = 254;

bool IsPowerOfTwo(uint32_t value) {
  return value && (value & (value - 1)) == 0;
}

bool CheckedRoundUp(uint64_t value, uint64_t alignment, uint64_t *result) {
  if (value > std::numeric_limits<uint64_t>::max() - (alignment - 1))
    return false;
  *result = (value + alignment - 1) & ~(alignment - 1);
  return true;
}

bool ValidDisposition(ReleaseDisposition value) {
  return value == ReleaseDisposition::Displayed ||
         value == ReleaseDisposition::Superseded ||
         value == ReleaseDisposition::Stale;
}

bool ValidRetireReason(RetireReason value) {
  return value == RetireReason::Replaced ||
         value == RetireReason::PendingCancelled ||
         value == RetireReason::Shutdown;
}

template <typename T>
std::vector<uint8_t> Fail(CodecError value, CodecError *error) {
  if (error)
    *error = value;
  return {};
}

CodecError ValidateLayout(const SlotLayout &layout) {
  SlotLayout expected;
  CodecError error = ComputeSlotLayout(layout.width, layout.height,
                                       layout.pageBytes, &expected);
  if (error != CodecError::None)
    return error;
  if (layout.rowBytes != expected.rowBytes ||
      layout.pixelOffset != expected.pixelOffset ||
      layout.pixelBytes != expected.pixelBytes ||
      layout.mappingBytes != expected.mappingBytes)
    return CodecError::InvalidValue;
  return CodecError::None;
}

CodecError CheckAtomicWord(std::span<uint8_t> header) {
  if (header.size() < kSlotHeaderBytes)
    return CodecError::WrongSize;
  uintptr_t address =
      reinterpret_cast<uintptr_t>(header.data() + kPublicationOffset);
  if (address % alignof(uint64_t) != 0 ||
      !std::atomic<uint64_t>::is_always_lock_free)
    return CodecError::AtomicUnsupported;
  std::atomic_ref<uint64_t> word(
      *reinterpret_cast<uint64_t *>(header.data() + kPublicationOffset));
  if (!word.is_lock_free())
    return CodecError::AtomicUnsupported;
  return CodecError::None;
}

CodecError CheckAtomicWord(std::span<const uint8_t> header) {
  if (header.size() < kSlotHeaderBytes)
    return CodecError::WrongSize;
  uintptr_t address =
      reinterpret_cast<uintptr_t>(header.data() + kPublicationOffset);
  if (address % alignof(uint64_t) != 0 ||
      !std::atomic<uint64_t>::is_always_lock_free)
    return CodecError::AtomicUnsupported;
  std::atomic_ref<uint64_t> word(*const_cast<uint64_t *>(
      reinterpret_cast<const uint64_t *>(header.data() + kPublicationOffset)));
  return word.is_lock_free() ? CodecError::None : CodecError::AtomicUnsupported;
}

} // namespace

const char *CodecErrorName(CodecError error) {
  switch (error) {
  case CodecError::None:
    return "none";
  case CodecError::WrongSize:
    return "wrong-size";
  case CodecError::InvalidValue:
    return "invalid-value";
  case CodecError::ArithmeticOverflow:
    return "arithmetic-overflow";
  case CodecError::CapacityExceeded:
    return "capacity-exceeded";
  case CodecError::WouldBlock:
    return "would-block";
  case CodecError::EndOfFile:
    return "end-of-file";
  case CodecError::IoError:
    return "io-error";
  case CodecError::MalformedAncillary:
    return "malformed-ancillary";
  case CodecError::WrongDescriptorCount:
    return "wrong-descriptor-count";
  case CodecError::DescriptorFlags:
    return "descriptor-flags";
  case CodecError::DescriptorType:
    return "descriptor-type";
  case CodecError::DescriptorSize:
    return "descriptor-size";
  case CodecError::AtomicUnsupported:
    return "atomic-unsupported";
  }
  return "unknown";
}

CodecError ComputeSlotLayout(uint32_t width, uint32_t height,
                             uint32_t pageBytes, SlotLayout *layout) {
  if (!layout || width == 0 || height == 0 || width > kMaximumPixelDimension ||
      height > kMaximumPixelDimension || !IsPowerOfTwo(pageBytes) ||
      pageBytes < kSlotHeaderBytes || pageBytes > 64 * 1024)
    return CodecError::InvalidValue;
  uint64_t rawRow = static_cast<uint64_t>(width) * 4;
  uint64_t rowBytes = 0;
  if (!CheckedRoundUp(rawRow, 64, &rowBytes) || rowBytes > UINT32_MAX)
    return CodecError::ArithmeticOverflow;
  if (height > std::numeric_limits<uint64_t>::max() / rowBytes)
    return CodecError::ArithmeticOverflow;
  uint64_t pixelBytes = rowBytes * height;
  uint64_t pixelOffset = 0;
  if (!CheckedRoundUp(kSlotHeaderBytes, pageBytes, &pixelOffset) ||
      pixelBytes > std::numeric_limits<uint64_t>::max() - pixelOffset)
    return CodecError::ArithmeticOverflow;
  uint64_t mappingBytes = 0;
  if (!CheckedRoundUp(pixelOffset + pixelBytes, pageBytes, &mappingBytes))
    return CodecError::ArithmeticOverflow;
  if (mappingBytes > kMaximumSlotMappingBytes)
    return CodecError::CapacityExceeded;
  *layout = {width,       height,      static_cast<uint32_t>(rowBytes),
             pageBytes,   pixelOffset, pixelBytes,
             mappingBytes};
  return CodecError::None;
}

std::vector<uint8_t> EncodeSurfaceOffer(const SurfaceOffer &value,
                                        CodecError *error) {
  CodecError valid = ValidateLayout(value.layout);
  if (valid != CodecError::None)
    return Fail<SurfaceOffer>(valid, error);
  double logicalWidth = std::bit_cast<double>(value.logicalWidthBits);
  double logicalHeight = std::bit_cast<double>(value.logicalHeightBits);
  double scale = std::bit_cast<double>(value.scaleBits);
  if (value.surfaceGeneration == 0 || !std::isfinite(logicalWidth) ||
      logicalWidth <= 0 || !std::isfinite(logicalHeight) ||
      logicalHeight <= 0 || !std::isfinite(scale) || scale <= 0 || scale > 4 ||
      value.descriptorCount != kSlotCount)
    return Fail<SurfaceOffer>(CodecError::InvalidValue, error);
  std::vector<uint8_t> bytes(kSurfaceOfferBytes);
  p1::StoreU64(bytes, 0, value.surfaceGeneration);
  p1::StoreU64(bytes, 8, value.logicalWidthBits);
  p1::StoreU64(bytes, 16, value.logicalHeightBits);
  p1::StoreU64(bytes, 24, value.scaleBits);
  p1::StoreU32(bytes, 32, value.layout.width);
  p1::StoreU32(bytes, 36, value.layout.height);
  p1::StoreU32(bytes, 40, value.layout.rowBytes);
  p1::StoreU32(bytes, 44, value.layout.pageBytes);
  p1::StoreU64(bytes, 48, value.layout.pixelOffset);
  p1::StoreU64(bytes, 56, value.layout.pixelBytes);
  p1::StoreU64(bytes, 64, value.layout.mappingBytes);
  p1::StoreU16(bytes, 72, value.descriptorCount);
  if (error)
    *error = CodecError::None;
  return bytes;
}

CodecError DecodeSurfaceOffer(std::span<const uint8_t> bytes,
                              SurfaceOffer *value) {
  if (!value || bytes.size() != kSurfaceOfferBytes)
    return CodecError::WrongSize;
  for (size_t index = 74; index < bytes.size(); index++)
    if (bytes[index] != 0)
      return CodecError::InvalidValue;
  SurfaceOffer decoded;
  decoded.surfaceGeneration = p1::LoadU64(bytes, 0);
  decoded.logicalWidthBits = p1::LoadU64(bytes, 8);
  decoded.logicalHeightBits = p1::LoadU64(bytes, 16);
  decoded.scaleBits = p1::LoadU64(bytes, 24);
  decoded.layout.width = p1::LoadU32(bytes, 32);
  decoded.layout.height = p1::LoadU32(bytes, 36);
  decoded.layout.rowBytes = p1::LoadU32(bytes, 40);
  decoded.layout.pageBytes = p1::LoadU32(bytes, 44);
  decoded.layout.pixelOffset = p1::LoadU64(bytes, 48);
  decoded.layout.pixelBytes = p1::LoadU64(bytes, 56);
  decoded.layout.mappingBytes = p1::LoadU64(bytes, 64);
  decoded.descriptorCount = p1::LoadU16(bytes, 72);
  double logicalWidth = std::bit_cast<double>(decoded.logicalWidthBits);
  double logicalHeight = std::bit_cast<double>(decoded.logicalHeightBits);
  double scale = std::bit_cast<double>(decoded.scaleBits);
  if (decoded.surfaceGeneration == 0 || !std::isfinite(logicalWidth) ||
      logicalWidth <= 0 || !std::isfinite(logicalHeight) ||
      logicalHeight <= 0 || !std::isfinite(scale) || scale <= 0 || scale > 4 ||
      decoded.descriptorCount != kSlotCount)
    return CodecError::InvalidValue;
  CodecError valid = ValidateLayout(decoded.layout);
  if (valid != CodecError::None)
    return valid;
  *value = decoded;
  return CodecError::None;
}

std::vector<uint8_t> EncodeFrameCommit(const FrameCommit &value,
                                       CodecError *error) {
  if (value.surfaceGeneration == 0 || value.frameSequence == 0 ||
      value.slot >= kSlotCount)
    return Fail<FrameCommit>(CodecError::InvalidValue, error);
  std::vector<uint8_t> bytes(kFrameCommitBytes);
  p1::StoreU64(bytes, 0, value.surfaceGeneration);
  p1::StoreU64(bytes, 8, value.frameSequence);
  p1::StoreU16(bytes, 16, value.slot);
  if (error)
    *error = CodecError::None;
  return bytes;
}

CodecError DecodeFrameCommit(std::span<const uint8_t> bytes,
                             FrameCommit *value) {
  if (!value || bytes.size() != kFrameCommitBytes)
    return CodecError::WrongSize;
  for (size_t index = 18; index < bytes.size(); index++)
    if (bytes[index] != 0)
      return CodecError::InvalidValue;
  FrameCommit decoded{p1::LoadU64(bytes, 0), p1::LoadU64(bytes, 8),
                      p1::LoadU16(bytes, 16)};
  if (decoded.surfaceGeneration == 0 || decoded.frameSequence == 0 ||
      decoded.slot >= kSlotCount)
    return CodecError::InvalidValue;
  *value = decoded;
  return CodecError::None;
}

std::vector<uint8_t> EncodeFrameRelease(const FrameRelease &value,
                                        CodecError *error) {
  if (value.surfaceGeneration == 0 || value.frameSequence == 0 ||
      value.slot >= kSlotCount || !ValidDisposition(value.disposition))
    return Fail<FrameRelease>(CodecError::InvalidValue, error);
  std::vector<uint8_t> bytes(kFrameReleaseBytes);
  p1::StoreU64(bytes, 0, value.surfaceGeneration);
  p1::StoreU64(bytes, 8, value.frameSequence);
  p1::StoreU16(bytes, 16, value.slot);
  p1::StoreU16(bytes, 18, static_cast<uint16_t>(value.disposition));
  if (error)
    *error = CodecError::None;
  return bytes;
}

CodecError DecodeFrameRelease(std::span<const uint8_t> bytes,
                              FrameRelease *value) {
  if (!value || bytes.size() != kFrameReleaseBytes)
    return CodecError::WrongSize;
  for (size_t index = 20; index < bytes.size(); index++)
    if (bytes[index] != 0)
      return CodecError::InvalidValue;
  FrameRelease decoded{p1::LoadU64(bytes, 0), p1::LoadU64(bytes, 8),
                       p1::LoadU16(bytes, 16),
                       static_cast<ReleaseDisposition>(p1::LoadU16(bytes, 18))};
  if (decoded.surfaceGeneration == 0 || decoded.frameSequence == 0 ||
      decoded.slot >= kSlotCount || !ValidDisposition(decoded.disposition))
    return CodecError::InvalidValue;
  *value = decoded;
  return CodecError::None;
}

std::vector<uint8_t> EncodeRetireValue(const RetireValue &value,
                                       CodecError *error) {
  if (value.surfaceGeneration == 0 || !ValidRetireReason(value.reason))
    return Fail<RetireValue>(CodecError::InvalidValue, error);
  std::vector<uint8_t> bytes(kRetireValueBytes);
  p1::StoreU64(bytes, 0, value.surfaceGeneration);
  p1::StoreU64(bytes, 8, value.lastAcceptedFrameSequence);
  p1::StoreU16(bytes, 16, static_cast<uint16_t>(value.reason));
  if (error)
    *error = CodecError::None;
  return bytes;
}

CodecError DecodeRetireValue(std::span<const uint8_t> bytes,
                             RetireValue *value) {
  if (!value || bytes.size() != kRetireValueBytes)
    return CodecError::WrongSize;
  for (size_t index = 18; index < bytes.size(); index++)
    if (bytes[index] != 0)
      return CodecError::InvalidValue;
  RetireValue decoded{p1::LoadU64(bytes, 0), p1::LoadU64(bytes, 8),
                      static_cast<RetireReason>(p1::LoadU16(bytes, 16))};
  if (decoded.surfaceGeneration == 0 || !ValidRetireReason(decoded.reason))
    return CodecError::InvalidValue;
  *value = decoded;
  return CodecError::None;
}

CodecError InitializeSlotHeader(std::span<uint8_t> header,
                                const SlotLayout &layout, uint64_t generation) {
  if (generation == 0)
    return CodecError::InvalidValue;
  CodecError valid = ValidateLayout(layout);
  if (valid != CodecError::None)
    return valid;
  CodecError atomic = CheckAtomicWord(header);
  if (atomic != CodecError::None)
    return atomic;
  std::fill(header.begin(), header.begin() + kSlotHeaderBytes, 0);
  p1::StoreU32(header, 0, kSlotMagic);
  p1::StoreU16(header, 4, kSlotHeaderVersion);
  p1::StoreU16(header, 6, kSlotHeaderBytes);
  p1::StoreU64(header, 8, generation);
  p1::StoreU32(header, 16, layout.width);
  p1::StoreU32(header, 20, layout.height);
  p1::StoreU32(header, 24, layout.rowBytes);
  p1::StoreU64(header, 32, layout.pixelOffset);
  p1::StoreU64(header, 40, layout.pixelBytes);
  std::atomic_ref<uint64_t> word(
      *reinterpret_cast<uint64_t *>(header.data() + kPublicationOffset));
  word.store(0, std::memory_order_relaxed);
  return CodecError::None;
}

CodecError PublishSlot(std::span<uint8_t> header, const SlotLayout &layout,
                       uint64_t generation, uint64_t frameSequence) {
  if (frameSequence == 0)
    return CodecError::InvalidValue;
  CodecError valid = AcquirePublishedSlot(header, layout, generation, 0);
  if (valid != CodecError::None)
    return valid;
  std::atomic_ref<uint64_t> word(
      *reinterpret_cast<uint64_t *>(header.data() + kPublicationOffset));
  if (word.load(std::memory_order_acquire) != 0)
    return CodecError::InvalidValue;
  word.store(frameSequence, std::memory_order_release);
  return CodecError::None;
}

CodecError AcquirePublishedSlot(std::span<const uint8_t> header,
                                const SlotLayout &layout, uint64_t generation,
                                uint64_t frameSequence) {
  CodecError valid = ValidateLayout(layout);
  if (valid != CodecError::None)
    return valid;
  CodecError atomic = CheckAtomicWord(header);
  if (atomic != CodecError::None)
    return atomic;
  if (p1::LoadU32(header, 0) != kSlotMagic ||
      p1::LoadU16(header, 4) != kSlotHeaderVersion ||
      p1::LoadU16(header, 6) != kSlotHeaderBytes ||
      p1::LoadU64(header, 8) != generation ||
      p1::LoadU32(header, 16) != layout.width ||
      p1::LoadU32(header, 20) != layout.height ||
      p1::LoadU32(header, 24) != layout.rowBytes ||
      p1::LoadU64(header, 32) != layout.pixelOffset ||
      p1::LoadU64(header, 40) != layout.pixelBytes)
    return CodecError::InvalidValue;
  std::atomic_ref<uint64_t> word(*const_cast<uint64_t *>(
      reinterpret_cast<const uint64_t *>(header.data() + kPublicationOffset)));
  uint64_t published = word.load(std::memory_order_acquire);
  if (published != frameSequence)
    return CodecError::InvalidValue;
  return CodecError::None;
}

CodecError ResetReleasedSlot(std::span<uint8_t> header,
                             uint64_t frameSequence) {
  if (frameSequence == 0)
    return CodecError::InvalidValue;
  CodecError atomic = CheckAtomicWord(header);
  if (atomic != CodecError::None)
    return atomic;
  std::atomic_ref<uint64_t> word(
      *reinterpret_cast<uint64_t *>(header.data() + kPublicationOffset));
  if (word.load(std::memory_order_acquire) != frameSequence)
    return CodecError::InvalidValue;
  word.store(0, std::memory_order_release);
  return CodecError::None;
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

CodecError ReceiveSurfaceDescriptors(int socket, const SurfaceOffer &offer,
                                     ReceivedSurfaceDescriptors *result,
                                     std::string *ioError) {
  if (!result)
    return CodecError::InvalidValue;
  CodecError valid = ValidateLayout(offer.layout);
  if (valid != CodecError::None || offer.descriptorCount != kSlotCount)
    return valid == CodecError::None ? CodecError::WrongDescriptorCount : valid;

  // Fixed storage means no allocation can fail after recvmsg installs
  // descriptors into this process.
  std::array<OwnedDescriptor, kMaximumReceivedDescriptors> descriptors;
  size_t descriptorCount = 0;

  uint8_t marker = 0;
  iovec vector{&marker, sizeof(marker)};
  alignas(cmsghdr)
      std::array<uint8_t, CMSG_SPACE(sizeof(int) * kMaximumReceivedDescriptors)>
          control{};
  msghdr message{};
  message.msg_iov = &vector;
  message.msg_iovlen = 1;
  message.msg_control = control.data();
  message.msg_controllen = control.size();
  ssize_t received = recvmsg(socket, &message, 0);
  if (received == 0)
    return CodecError::EndOfFile;
  if (received < 0) {
    if (errno == EAGAIN || errno == EWOULDBLOCK)
      return CodecError::WouldBlock;
    if (ioError)
      *ioError = std::strerror(errno);
    return CodecError::IoError;
  }

  CodecError ancillaryError = CodecError::None;
  for (cmsghdr *header = CMSG_FIRSTHDR(&message); header;
       header = CMSG_NXTHDR(&message, header)) {
    if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
        header->cmsg_len < CMSG_LEN(0)) {
      ancillaryError = CodecError::MalformedAncillary;
      continue;
    }
    size_t bytes = header->cmsg_len - CMSG_LEN(0);
    if (bytes % sizeof(int) != 0) {
      ancillaryError = CodecError::MalformedAncillary;
      continue;
    }
    size_t count = bytes / sizeof(int);
    const int *values = reinterpret_cast<const int *>(CMSG_DATA(header));
    for (size_t index = 0; index < count; index++) {
      OwnedDescriptor owned(values[index]);
      int flags = fcntl(owned.get(), F_GETFD);
      if (flags < 0 || fcntl(owned.get(), F_SETFD, flags | FD_CLOEXEC) != 0)
        ancillaryError = CodecError::DescriptorFlags;
      if (descriptorCount == descriptors.size()) {
        ancillaryError = CodecError::WrongDescriptorCount;
        continue;
      }
      descriptors[descriptorCount++] = std::move(owned);
    }
  }
  if ((message.msg_flags & MSG_CTRUNC) != 0)
    ancillaryError = CodecError::MalformedAncillary;
  if (ancillaryError != CodecError::None)
    return ancillaryError;
  if (received != 1 || marker != kDescriptorMarker)
    return CodecError::MalformedAncillary;
  if (descriptorCount != kSlotCount)
    return CodecError::WrongDescriptorCount;
  for (size_t index = 0; index < descriptorCount; index++) {
    const OwnedDescriptor &descriptor = descriptors[index];
    struct stat status{};
    if (fstat(descriptor.get(), &status) != 0) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    if (!S_ISREG(status.st_mode))
      return CodecError::DescriptorType;
    if (status.st_size < 0 ||
        static_cast<uint64_t>(status.st_size) != offer.layout.mappingBytes)
      return CodecError::DescriptorSize;
  }
  for (size_t index = 0; index < kSlotCount; index++)
    result->descriptors[index] = std::move(descriptors[index]);
  return CodecError::None;
}

} // namespace yore::native::phase2
