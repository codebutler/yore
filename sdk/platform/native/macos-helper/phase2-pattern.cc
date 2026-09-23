#include "phase2-pattern.h"

#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <limits>
#include <new>

namespace yore::native::phase2 {

namespace {

constexpr uint64_t kFnvOffset = 1469598103934665603ull;
constexpr uint64_t kFnvPrime = 1099511628211ull;

uint8_t PatternByte(uint64_t generation, uint64_t frameSequence,
                    const SlotLayout &layout, uint64_t offset) {
  uint64_t row = offset / layout.rowBytes;
  uint64_t columnByte = offset % layout.rowBytes;
  if (columnByte >= static_cast<uint64_t>(layout.width) * 4)
    return 0;
  uint64_t pixel = columnByte / 4;
  uint64_t channel = columnByte % 4;
  if (channel == 3)
    return 0xff;
  uint64_t mixed = generation * 17 + frameSequence * 29 + row * 7 + pixel * 11 +
                   channel * 53;
  return static_cast<uint8_t>(mixed & 0xff);
}

uint64_t ChecksumBytes(std::span<const uint8_t> bytes) {
  uint64_t value = kFnvOffset;
  for (uint8_t byte : bytes) {
    value ^= byte;
    value *= kFnvPrime;
  }
  return value;
}

CodecError ValidateDescriptor(int descriptor, uint64_t mappingBytes,
                              std::string *ioError) {
  struct stat status{};
  if (fstat(descriptor, &status) != 0) {
    if (ioError)
      *ioError = std::strerror(errno);
    return CodecError::IoError;
  }
  if (!S_ISREG(status.st_mode))
    return CodecError::DescriptorType;
  if (status.st_size < 0 ||
      static_cast<uint64_t>(status.st_size) != mappingBytes)
    return CodecError::DescriptorSize;
  return CodecError::None;
}

} // namespace

PatternPool::~PatternPool() { Reset(); }

PatternPool::PatternPool(PatternPool &&other) noexcept {
  *this = std::move(other);
}

PatternPool &PatternPool::operator=(PatternPool &&other) noexcept {
  if (this == &other)
    return *this;
  Reset();
  offer_ = other.offer_;
  descriptors_ = std::move(other.descriptors_);
  mappings_ = other.mappings_;
  paths_ = other.paths_;
  pathOwned_ = other.pathOwned_;
  other.offer_ = {};
  other.mappings_.fill(nullptr);
  other.pathOwned_.fill(false);
  return *this;
}

CodecError PatternPool::CreateHelperOwned(const SurfaceOffer &offer,
                                          PatternPool *result,
                                          std::string *ioError) {
  if (!result || result->valid())
    return CodecError::InvalidValue;
  CodecError validOffer = ValidateSurfaceOffer(offer);
  if (validOffer != CodecError::None)
    return validOffer;

  PatternPool staged;
  staged.offer_ = offer;
  for (size_t index = 0; index < kSlotCount; index++) {
    std::array<char, 48> path{};
    std::strcpy(path.data(), "/private/tmp/yore-native-pixel-XXXXXX");
    int descriptor = mkstemp(path.data());
    if (descriptor < 0) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    staged.descriptors_[index] = transport::OwnedDescriptor(descriptor);
    std::strcpy(staged.paths_[index].data(), path.data());
    staged.pathOwned_[index] = true;
    int descriptorFlags = fcntl(descriptor, F_GETFD);
    if (descriptorFlags < 0 ||
        fcntl(descriptor, F_SETFD, descriptorFlags | FD_CLOEXEC) != 0) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    // Remove the name before any sizing, mapping, or header work. mkstemp and
    // unlink cannot be one atomic operation on this platform, so crash probes
    // measure that narrow syscall interval rather than claiming it is absent.
    if (unlink(staged.paths_[index].data()) != 0) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    staged.pathOwned_[index] = false;
    staged.paths_[index][0] = '\0';
    if (fchmod(descriptor, S_IRUSR | S_IWUSR) != 0 ||
        offer.layout.mappingBytes >
            static_cast<uint64_t>(std::numeric_limits<off_t>::max()) ||
        ftruncate(descriptor, static_cast<off_t>(offer.layout.mappingBytes)) !=
            0) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    void *mapping = mmap(nullptr, offer.layout.mappingBytes,
                         PROT_READ | PROT_WRITE, MAP_SHARED, descriptor, 0);
    if (mapping == MAP_FAILED) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    staged.mappings_[index] = static_cast<uint8_t *>(mapping);
    CodecError initialized =
        InitializeSlotHeader(staged.Header(static_cast<uint16_t>(index)),
                             offer.layout, offer.surfaceGeneration);
    if (initialized != CodecError::None)
      return initialized;
  }
  *result = std::move(staged);
  return CodecError::None;
}

CodecError PatternPool::AdoptTransferred(
    const SurfaceOffer &offer,
    std::vector<transport::OwnedDescriptor> *descriptors, PatternPool *result,
    std::string *ioError) {
  if (!descriptors || descriptors->size() != kSlotCount || !result ||
      result->valid())
    return CodecError::WrongDescriptorCount;
  std::array<transport::OwnedDescriptor, kSlotCount> adopted;
  for (size_t index = 0; index < kSlotCount; index++)
    adopted[index] = std::move((*descriptors)[index]);
  descriptors->clear();
  return MapDescriptors(offer, std::move(adopted), result, ioError);
}

CodecError PatternPool::MapDescriptors(
    const SurfaceOffer &offer,
    std::array<transport::OwnedDescriptor, kSlotCount> descriptors,
    PatternPool *result, std::string *ioError) {
  CodecError validOffer = ValidateSurfaceOffer(offer);
  if (validOffer != CodecError::None)
    return validOffer;
  PatternPool staged;
  staged.offer_ = offer;
  staged.descriptors_ = std::move(descriptors);
  for (size_t index = 0; index < kSlotCount; index++) {
    CodecError valid = ValidateDescriptor(staged.descriptors_[index].get(),
                                          offer.layout.mappingBytes, ioError);
    if (valid != CodecError::None)
      return valid;
    void *mapping =
        mmap(nullptr, offer.layout.mappingBytes, PROT_READ | PROT_WRITE,
             MAP_SHARED, staged.descriptors_[index].get(), 0);
    if (mapping == MAP_FAILED) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    staged.mappings_[index] = static_cast<uint8_t *>(mapping);
    CodecError acquired =
        AcquirePublishedSlot(staged.Header(static_cast<uint16_t>(index)),
                             offer.layout, offer.surfaceGeneration, 0);
    if (acquired != CodecError::None)
      return acquired;
  }
  for (transport::OwnedDescriptor &descriptor : staged.descriptors_)
    descriptor = transport::OwnedDescriptor();
  *result = std::move(staged);
  return CodecError::None;
}

CodecError PatternPool::DuplicateDescriptors(
    std::vector<transport::OwnedDescriptor> *result,
    std::string *ioError) const {
  if (!result || !result->empty() || !valid())
    return CodecError::InvalidValue;
  try {
    result->reserve(kSlotCount);
  } catch (const std::bad_alloc &) {
    return CodecError::CapacityExceeded;
  }
  for (const transport::OwnedDescriptor &descriptor : descriptors_) {
    int duplicate = fcntl(descriptor.get(), F_DUPFD_CLOEXEC, 3);
    if (duplicate < 0) {
      if (ioError)
        *ioError = std::strerror(errno);
      result->clear();
      return CodecError::IoError;
    }
    result->emplace_back(duplicate);
  }
  return CodecError::None;
}

CodecError PatternPool::MarkTransferred(std::string *ioError) {
  for (size_t index = 0; index < kSlotCount; index++) {
    if (!pathOwned_[index])
      continue;
    if (unlink(paths_[index].data()) != 0 && errno != ENOENT) {
      if (ioError)
        *ioError = std::strerror(errno);
      return CodecError::IoError;
    }
    pathOwned_[index] = false;
    paths_[index][0] = '\0';
  }
  for (transport::OwnedDescriptor &descriptor : descriptors_)
    descriptor = transport::OwnedDescriptor();
  return CodecError::None;
}

CodecError PatternPool::CopyPatternAndPublish(uint16_t slot,
                                              uint64_t frameSequence,
                                              uint64_t *checksum) {
  if (slot >= kSlotCount || frameSequence == 0 || !valid())
    return CodecError::InvalidValue;
  std::span<uint8_t> pixels = Pixels(slot);
  for (uint64_t offset = 0; offset < pixels.size(); offset++)
    pixels[static_cast<size_t>(offset)] = PatternByte(
        offer_.surfaceGeneration, frameSequence, offer_.layout, offset);
  if (checksum)
    *checksum = ChecksumBytes(pixels);
  return PublishSlot(Header(slot), offer_.layout, offer_.surfaceGeneration,
                     frameSequence);
}

CodecError PatternPool::CopyBgraAndPublish(
    uint16_t slot, uint64_t frameSequence, std::span<const uint8_t> source,
    uint32_t width, uint32_t height, uint32_t rowBytes, uint64_t *checksum) {
  if (slot >= kSlotCount || frameSequence == 0 || !valid() ||
      width != offer_.layout.width || height != offer_.layout.height ||
      rowBytes != offer_.layout.rowBytes ||
      source.size() != offer_.layout.pixelBytes)
    return CodecError::InvalidValue;
  std::span<uint8_t> destination = Pixels(slot);
  const size_t activeRowBytes = static_cast<size_t>(width) * 4;
  for (uint32_t y = 0; y < height; y++) {
    const size_t rowOffset = static_cast<size_t>(y) * rowBytes;
    const uint8_t *sourceRow = source.data() + rowOffset;
    uint8_t *destinationRow = destination.data() + rowOffset;
    for (size_t alpha = 3; alpha < activeRowBytes; alpha += 4)
      if (sourceRow[alpha] != 0xff)
        return CodecError::InvalidValue;
    std::memcpy(destinationRow, sourceRow, activeRowBytes);
    std::memset(destinationRow + activeRowBytes, 0,
                static_cast<size_t>(rowBytes) - activeRowBytes);
  }
  if (checksum)
    *checksum = ChecksumBytes(destination);
  return PublishSlot(Header(slot), offer_.layout, offer_.surfaceGeneration,
                     frameSequence);
}

CodecError PatternPool::VerifyPublishedFrame(uint16_t slot,
                                             uint64_t frameSequence,
                                             uint64_t *checksum) const {
  if (slot >= kSlotCount || frameSequence == 0 || !valid())
    return CodecError::InvalidValue;
  CodecError acquired = AcquirePublishedSlot(
      Header(slot), offer_.layout, offer_.surfaceGeneration, frameSequence);
  if (acquired != CodecError::None)
    return acquired;
  if (checksum)
    *checksum = ChecksumBytes(Pixels(slot));
  return CodecError::None;
}

CodecError
PatternPool::VerifyPublishedPattern(uint16_t slot, uint64_t frameSequence,
                                    uint64_t *actualChecksum,
                                    uint64_t *expectedChecksum) const {
  uint64_t actual = 0;
  CodecError acquired = VerifyPublishedFrame(slot, frameSequence, &actual);
  if (acquired != CodecError::None)
    return acquired;
  uint64_t expected =
      PatternChecksum(offer_.surfaceGeneration, frameSequence, offer_.layout);
  if (actualChecksum)
    *actualChecksum = actual;
  if (expectedChecksum)
    *expectedChecksum = expected;
  return actual == expected ? CodecError::None : CodecError::InvalidValue;
}

CodecError PatternPool::ResetReleased(uint16_t slot, uint64_t frameSequence) {
  if (slot >= kSlotCount || !valid())
    return CodecError::InvalidValue;
  return ResetReleasedSlot(Header(slot), frameSequence);
}

std::span<const uint8_t>
PatternPool::PixelBytesForPresentation(uint16_t slot) const {
  if (slot >= kSlotCount || !valid())
    return {};
  return Pixels(slot);
}

void PatternPool::Reset() {
  for (size_t index = 0; index < kSlotCount; index++) {
    if (mappings_[index])
      munmap(mappings_[index], offer_.layout.mappingBytes);
    mappings_[index] = nullptr;
    descriptors_[index] = transport::OwnedDescriptor();
    if (pathOwned_[index])
      unlink(paths_[index].data());
    pathOwned_[index] = false;
    paths_[index][0] = '\0';
  }
  offer_ = {};
}

std::span<uint8_t> PatternPool::Header(uint16_t slot) {
  return {mappings_[slot], static_cast<size_t>(kSlotHeaderBytes)};
}

std::span<const uint8_t> PatternPool::Header(uint16_t slot) const {
  return {mappings_[slot], static_cast<size_t>(kSlotHeaderBytes)};
}

std::span<uint8_t> PatternPool::Pixels(uint16_t slot) {
  return {mappings_[slot] + offer_.layout.pixelOffset,
          static_cast<size_t>(offer_.layout.pixelBytes)};
}

std::span<const uint8_t> PatternPool::Pixels(uint16_t slot) const {
  return {mappings_[slot] + offer_.layout.pixelOffset,
          static_cast<size_t>(offer_.layout.pixelBytes)};
}

uint64_t PatternChecksum(uint64_t generation, uint64_t frameSequence,
                         const SlotLayout &layout) {
  uint64_t value = kFnvOffset;
  for (uint64_t offset = 0; offset < layout.pixelBytes; offset++) {
    value ^= PatternByte(generation, frameSequence, layout, offset);
    value *= kFnvPrime;
  }
  return value;
}

} // namespace yore::native::phase2
