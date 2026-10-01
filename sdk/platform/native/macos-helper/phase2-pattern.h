#pragma once

#include "phase2-codec.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <vector>

namespace yore::native::phase2 {

struct PatternPoolTestAccess;

/** Private MAP_SHARED pool used only by the phase-2 pattern probe. The helper
 * creates and owns each backing object; the Bun addon adopts transferred
 * descriptors without exposing descriptors or addresses to JavaScript. */
class PatternPool {
public:
  PatternPool() = default;
  ~PatternPool();
  PatternPool(const PatternPool &) = delete;
  PatternPool &operator=(const PatternPool &) = delete;
  PatternPool(PatternPool &&other) noexcept;
  PatternPool &operator=(PatternPool &&other) noexcept;

  static CodecError CreateHelperOwned(const SurfaceOffer &offer,
                                      PatternPool *result,
                                      std::string *ioError = nullptr);
  static CodecError
  AdoptTransferred(const SurfaceOffer &offer,
                   std::vector<transport::OwnedDescriptor> *descriptors,
                   PatternPool *result, std::string *ioError = nullptr);

  CodecError
  DuplicateDescriptors(std::vector<transport::OwnedDescriptor> *result,
                       std::string *ioError = nullptr) const;
  CodecError MarkTransferred(std::string *ioError = nullptr);
  CodecError CopyBgraAndPublish(uint16_t slot, uint64_t frameSequence,
                                std::span<const uint8_t> source,
                                uint32_t width, uint32_t height,
                                uint32_t rowBytes, uint64_t *checksum);
  CodecError VerifyPublishedFrame(uint16_t slot, uint64_t frameSequence,
                                  uint64_t *checksum) const;
  /** Deterministic pattern generation remains a test adapter over the same
   * pool publication primitive. Runtime producers use CopyBgraAndPublish. */
  CodecError CopyPatternAndPublish(uint16_t slot, uint64_t frameSequence,
                                   uint64_t *checksum);
  CodecError VerifyPublishedPattern(uint16_t slot, uint64_t frameSequence,
                                    uint64_t *actualChecksum,
                                    uint64_t *expectedChecksum) const;
  CodecError ResetReleased(uint16_t slot, uint64_t frameSequence);
  std::span<const uint8_t> PixelBytesForPresentation(uint16_t slot) const;
  void Reset();

  const SurfaceOffer &offer() const { return offer_; }
  uint64_t mappedBytes() const {
    return offer_.layout.mappingBytes * kSlotCount;
  }
  bool valid() const { return mappings_[0] != nullptr; }

private:
  friend struct PatternPoolTestAccess;

  static CodecError
  MapDescriptors(const SurfaceOffer &offer,
                 std::array<transport::OwnedDescriptor, kSlotCount> descriptors,
                 PatternPool *result, std::string *ioError);
  std::span<uint8_t> Header(uint16_t slot);
  std::span<const uint8_t> Header(uint16_t slot) const;
  std::span<uint8_t> Pixels(uint16_t slot);
  std::span<const uint8_t> Pixels(uint16_t slot) const;

  SurfaceOffer offer_;
  std::array<transport::OwnedDescriptor, kSlotCount> descriptors_;
  std::array<uint8_t *, kSlotCount> mappings_{};
  std::array<std::array<char, 48>, kSlotCount> paths_{};
  std::array<bool, kSlotCount> pathOwned_{};
};

uint64_t PatternChecksum(uint64_t generation, uint64_t frameSequence,
                         const SlotLayout &layout);

} // namespace yore::native::phase2
